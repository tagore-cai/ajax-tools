/**
 * 规则选择：一次请求命中多条规则时，该用哪一条。
 *
 * 语义（2026-12 定稿，参考 nginx location 的「精确命中优先」）：
 *   1. **URL 匹配方式的精确度**优先：`eq`（完整相等）> `regex` > `normal/contains` > `neq` > `ncontains`；
 *   2. 精确度相同才回到**列表顺序**，取第一个（与原 `find` 行为一致）。
 *
 * 为什么只在 URL 这一个维度上做：nginx 的「最长前缀优先」成立，是因为所有 location
 * 都是同一个维度（URI 前缀），长度是那个维度上的单调量，天然可排全序。
 * 规则的其余条件（query / header / body / method / status）是**异构维度**，
 * 「谁更具体」没有可比答案；而 `conditionMode = any` 下条件越多反而越宽，
 * 拿数量当特异性代理方向是反的。所以这里不打分，顺序仍是唯一诚实的裁决。
 *
 * `neq` / `ncontains` 排最后：它们匹配的是「除这一点之外的一切」，是最宽的网。
 */
import type { AjaxDataListObject, DefaultInterfaceObject, FilterMode, ResponseVariant } from '../../types';
import { matchRuleUrl } from './match';
import { matchPageUrl } from './match';
import { matchFilters, splitFilters, type FilterSubject } from './filter';
import { groupMatchesPage } from './groupScope';
import { ruleKindOf, variantKindOf } from './kind';
import { hasVariantContent } from './variant';
import { pickVariant } from './variantPick';

/** 参与选择的一条规则及其所属分组 */
export interface RuleCandidate {
  rule: DefaultInterfaceObject;
  group: AjaxDataListObject;
}

/** 一次选择所需的上下文 */
export interface RuleMatchContext {
  /** 当前页面 URL（组 / 条目页面范围都对着它求值） */
  pageUrl: string;
  /** 被拦截的请求 URL */
  requestUrl: string;
  /** 请求方法（大写） */
  method: string;
  /** 条件求值上下文 */
  subject: FilterSubject;
}

/** URL 匹配方式的精确度排名，越大越精确。未知值按 contains 处理（与 matchRuleUrl 的 default 分支同源） */
const SPECIFICITY_RANK: Record<string, number> = {
  eq: 5,
  regex: 4,
  normal: 3,
  contains: 3,
  neq: 1,
  ncontains: 0,
};

/**
 * 请求侧条件是否已满足（status 条件不参与，它在响应阶段判）。
 * 空条件视为满足。
 */
export function requestFiltersPass(
  rule: { filters?: RuleCandidate['rule']['filters']; filterMode?: FilterMode },
  subject: FilterSubject,
): boolean {
  const { request } = splitFilters(rule.filters);
  if (!request.length) return true;
  return matchFilters(request, subject, rule.filterMode);
}

/**
 * 规则这次**实际**会返回什么。
 *
 * 有 responses 就只看 responses：`applyVariant` 会用选中变体的字段覆盖规则级扁平字段，
 * 所以那时 rule.responseText 只是老数据的读取入口，早已不代表真相。
 * 没有 responses（老数据）才回退到扁平字段，等价于 normalizeRule 造的兜底变体。
 */
function effectiveRows(rule: RuleCandidate['rule']): ResponseVariant[] {
  if (rule.responses?.length) return rule.responses;
  return [{
    id: '',
    open: rule.open !== false,
    conditions: [],
    responseText: rule.responseText ?? '',
    bodyMode: rule.bodyMode,
    language: rule.language ?? 'json',
    ...(rule.streamKind ? { streamKind: rule.streamKind } : {}),
    ...(rule.binaryKey ? { binaryKey: rule.binaryKey } : {}),
    statusCode: rule.replacementStatusCode,
  } satisfies ResponseVariant];
}

function canAffectResponse(rule: RuleCandidate['rule']): boolean {
  // 双通道：响应通道关闭的规则，响应阶段无事可做，不该推迟判定
  if (!responseChannelActive(rule)) return false;
  // 流规则（sse/ws）只能靠请求阶段声明 mock 生效：真实连接一旦发出，
  // 响应阶段没有链路可以把它变成事件流，推迟等于静默失效。
  // 二进制规则同理：真实响应已经在手里，同步拼不回一个 Blob（XHR 侧 responseType=arraybuffer
  // 甚至读不出原文）。要按状态码分流这类规则，请用变体条件而不是规则级 status。
  if (ruleKindOf(rule) !== 'http') return false;
  // 只配了请求改写的规则推迟也没有意义：响应阶段无事可做，
  // 反而会在选择时抢掉本该生效的另一条规则。
  return effectiveRows(rule).some((variant) => variant.open !== false
    && variantKindOf(variant) === 'http'
    && (hasVariantContent(variant) || !!variant.responseHeaders?.trim()));
}

/**
 * 规则是否会改动请求本身（替换 URL / 替换方法 / 覆写请求头 / 覆写请求体）。
 * 这几项只在发请求前生效，错过就没有第二次机会，所以推迟判定必须先确认它们都是空的。
 */
function affectsRequest(rule: RuleCandidate['rule']): boolean {
  // 双通道：请求通道开着且有开启的请求变体即视为会改请求；
  // 老数据没有这些字段，回退到扁平字段判断。
  if (Array.isArray(rule.requestVariants) && rule.requestVariants.length) {
    return rule.requestModifyOn === true && rule.requestVariants.some((variant) => variant.open !== false);
  }
  return !!(rule.replacementUrl || rule.replacementMethod || rule.headers || rule.requestPayloadText);
}

/** 响应通道是否会在响应阶段做事（双通道关则永不做） */
function responseChannelActive(rule: RuleCandidate['rule']): boolean {
  return rule.responseModifyOn !== false;
}

/**
 * 这条规则是否需要「把判定推迟到响应阶段」。
 *
 * 同时成立才推迟：`filterMode = any` + 有 status 条件 + 请求侧一条没过
 * + 响应阶段**有**事可做 + 请求阶段**没**事可做。
 *
 * 为什么以前是错的：请求侧与 status 被拆成两次独立求值，`any` 的语义就断了 ——
 * 「query.id=7 或 status=404」在请求 `?id=9` 时先被请求侧判否，规则整条不生效，
 * 响应阶段根本没机会看到那个 404。UI 里 any 和 status 都能选，等于配了个死条件。
 *
 * 为什么要求「请求阶段没事可做」：推迟意味着真实请求原样发出，而请求阶段的改写
 * 只有一次机会。允许这类规则推迟，等于让用户看到「配了替换 URL 却毫无作用」，
 * 而且真实请求可能已经打到线上产生了副作用。这种组合直接不推迟（行为与修复前一致），
 * 宁可少修一种情况，也不能把一种原本能用的配置改成静默失效。
 */
export function defersToStatus(rule: RuleCandidate['rule'], subject: FilterSubject): boolean {
  if (rule.filterMode !== 'any') return false;
  if (!splitFilters(rule.filters).response.length) return false;
  if (!canAffectResponse(rule)) return false;
  if (affectsRequest(rule)) return false;
  return !requestFiltersPass(rule, subject);
}

/**
 * 响应阶段的完整条件判定：请求侧条件 + status 条件一起算。
 *
 * status 只能在拿到响应后判，所以一条规则的条件天然分两半。这里按 filterMode
 * 把它们**重新合回一个布尔**，而不是各判各的 —— 各判各的正是 `any` 语义断裂的根源。
 *
 * - all：两组都必须整体满足（等价于逐条 AND）
 * - any：任一组整体命中即可（等价于逐条 OR，status 行能单独把规则救回来）
 */
export function filtersPassAtResponse(
  rule: { filters?: RuleCandidate['rule']['filters']; filterMode?: FilterMode },
  requestSubject: FilterSubject,
  responseSubject: FilterSubject,
): boolean {
  const { request: requestRows, response: statusRows } = splitFilters(rule.filters);
  const mode = rule.filterMode;
  if (!statusRows.length) return matchFilters(requestRows, requestSubject, mode);
  if (!requestRows.length) return matchFilters(statusRows, responseSubject, mode);
  if (mode === 'any') {
    return matchFilters(requestRows, requestSubject, 'any')
      || matchFilters(statusRows, responseSubject, 'any');
  }
  return matchFilters(requestRows, requestSubject, 'all')
    && matchFilters(statusRows, responseSubject, 'all');
}

/** 一次规则级判定的结果 */
export interface RuleMatchVerdict {
  /** 这条规则本次是否参与生效 */
  matched: boolean;
  /** matched 为 true 时的附加标记：请求侧没过，整条规则的定夺推迟到响应阶段 */
  deferred: boolean;
}

/**
 * 规则级判定的唯一实现。
 *
 * 把 deferred 和 matched 一起返回（而不是让调用方再问一次 defersToStatus），
 * 是为了让「选择」和「执行」看到的是同一个结论：两处各算一遍迟早算出不同的结果，
 * 表现为请求阶段老老实实改写、响应阶段却判规则没命中（或反过来）。
 */
export function evaluateRuleMatch(candidate: RuleCandidate, context: RuleMatchContext): RuleMatchVerdict {
  const { rule, group } = candidate;
  if (rule.open === false) return { matched: false, deferred: false };
  if (!groupMatchesPage(group, context.pageUrl)) return { matched: false, deferred: false };
  if (!matchPageUrl(rule.pageUrlFilter, context.pageUrl)) return { matched: false, deferred: false };
  if (!matchRuleUrl(rule, context.requestUrl)) return { matched: false, deferred: false };
  if (rule.responses?.length && !pickVariant(rule.responses, context.subject)) return { matched: false, deferred: false };
  // 请求侧没过，但 any 模式下 status 还可能翻盘 → 先放行到响应阶段再判
  const passed = requestFiltersPass(rule, context.subject);
  const deferred = passed ? false : defersToStatus(rule, context.subject);
  if (!passed && !deferred) return { matched: false, deferred: false };
  // 流规则（sse/ws）没有 method 语义，不参与 matchMethod 过滤（二进制规则仍按 method 过滤）。
  const kind = ruleKindOf(rule);
  if (kind === 'sse' || kind === 'ws') return { matched: true, deferred };
  return { matched: !rule.matchMethod || rule.matchMethod === context.method, deferred };
}

export function ruleMatchesContext(candidate: RuleCandidate, context: RuleMatchContext): boolean {
  return evaluateRuleMatch(candidate, context).matched;
}

/**
 * 响应阶段的命中判定：此刻状态码已知，条件能**完整**求值，所以不必再考虑推迟。
 *
 * 与请求阶段的差异只有两处：
 * - 条件用 `filtersPassAtResponse`（请求侧 + status 合并成一个布尔）；
 * - 流规则（sse/ws）直接判否。它们的生效方式是「请求阶段声明 mock、不发真实连接」，
 *   能走到响应阶段就说明真实请求已经发出去了，此时再把 SSE 帧文本塞进普通响应
 *   只会让页面拿到格式错乱的数据 —— 不如不动。
 *
 * 用途：一条推迟判定的规则最终没命中（状态码不符）时，用它找回「本来就该生效」的那条，
 * 而不是让那次请求谁都不管。
 */
export function ruleMatchesAtResponse(
  candidate: RuleCandidate,
  context: RuleMatchContext,
  responseSubject: FilterSubject,
): boolean {
  const { rule, group } = candidate;
  if (rule.open === false) return false;
  if (!groupMatchesPage(group, context.pageUrl)) return false;
  if (!matchPageUrl(rule.pageUrlFilter, context.pageUrl)) return false;
  if (!matchRuleUrl(rule, context.requestUrl)) return false;
  if (rule.responses?.length && !pickVariant(rule.responses, context.subject)) return false;
  if (!filtersPassAtResponse(rule, context.subject, responseSubject)) return false;
  const kind = ruleKindOf(rule);
  if (kind === 'sse' || kind === 'ws') return false;
  return !rule.matchMethod || rule.matchMethod === context.method;
}

/** 响应阶段的规则选择：请求阶段定不了夺的，按完整条件重新选一次（纯精确度，无推迟权重） */
export function selectRuleAtResponse<T extends RuleCandidate>(
  candidates: T[],
  context: RuleMatchContext,
  responseSubject: FilterSubject,
): T | undefined {
  let best: T | undefined;
  let bestRank = -1;
  for (const candidate of candidates) {
    if (!ruleMatchesAtResponse(candidate, context, responseSubject)) continue;
    const rank = ruleSpecificity(candidate.rule);
    if (rank > bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best;
}

/** 命中规则的精确度排名 */
export function ruleSpecificity(rule: { matchType?: string }): number {
  return SPECIFICITY_RANK[rule.matchType ?? 'normal'] ?? SPECIFICITY_RANK.normal!;
}

/** 选中的规则及其判定标记 */
export interface SelectedRule<T> {
  candidate: T;
  /** 请求侧条件没过、要靠 status 在响应阶段翻盘（调用方须跳过请求阶段改写） */
  deferred: boolean;
}

/**
 * 从候选里选出该用哪条规则：精确度优先，平手时「已确认命中」排在「推迟判定」前面，
 * 再平手取列表里靠前的。
 * 返回 undefined 表示没有任何规则命中。
 */
export function selectRuleVerdict<T extends RuleCandidate>(candidates: T[], context: RuleMatchContext): SelectedRule<T> | undefined {
  let best: T | undefined;
  let bestDeferred = false;
  let bestScore = -1;
  for (const candidate of candidates) {
    const verdict = evaluateRuleMatch(candidate, context);
    if (!verdict.matched) continue;
    // 推迟判定的规则只是「可能」命中（还要看状态码）。精确度相同时让它靠后：
    // 两条同 URL 的规则，一条配了 any+status、一条是普通 mock，抢在前面会导致
    // status 不匹配时谁都没生效（本该由后者 mock 的那次请求直接放行真实响应）。
    // 用 `精确度 * 2 + 确定性` 计分，保证精确度仍然是主导维度 ——
    // 本文件的原则是「只在 URL 精确度这一个维度上排序」，不该把推迟变成第二个打分维度。
    const score = ruleSpecificity(candidate.rule) * 2 + (verdict.deferred ? 0 : 1);
    // 严格大于：同分保留先出现的，等价于旧的 `find` 语义
    if (score > bestScore) {
      best = candidate;
      bestDeferred = verdict.deferred;
      bestScore = score;
    }
  }
  return best ? { candidate: best, deferred: bestDeferred } : undefined;
}

/** 只要命中规则本身（不关心是否推迟）时的便捷写法 */
export function selectRule<T extends RuleCandidate>(candidates: T[], context: RuleMatchContext): T | undefined {
  return selectRuleVerdict(candidates, context)?.candidate;
}
