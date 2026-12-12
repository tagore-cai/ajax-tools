/**
 * 规则选择：一次请求归哪条父规则管，以及三个执行点各自用哪个方案。
 *
 * 语义（v1.1 定稿）：
 *   1. **全局可见顺序 first-match**：分组从上到下、组内规则从上到下，第一条参与选择的父规则胜出。
 *      不再按 URL 匹配方式的精确度加权——用户在侧栏里排的顺序就是优先级。
 *   2. 父规则在发请求前就定下来，只用发送前可知的请求字段；status 不属于父规则。
 *   3. 三个执行点各自在**同一条**父规则里 first-match，某个执行点没命中不回退到别的父规则：
 *        - 请求改写方案（只选不执行，等静态 Mock 判定完再决定是否应用）
 *        - 静态 Mock 方案（发请求前；命中即短路，不发网络）
 *        - JS 真实响应转换方案（真实响应返回后；条件可含真实 status）
 *
 * 这里是纯函数：页面引擎（pageScript）、样本推演（simulate）与测试共用，避免三处各写一套。
 */
import type {
  AjaxDataListObject,
  DefaultInterfaceObject,
  FilterMode,
  RequestScheme,
  ResponseVariant,
  RuleFilter,
} from './types';
import { matchPageUrl, matchRuleUrl } from './match';
import { matchFilters, type FilterSubject } from './filter';
import { groupMatchesPage } from './groupScope';
import { executionModeOf, variantKindOf } from './kind';
import {
  isCurrentRule,
  isRequestSchemeConfigured,
  isResponseSchemeConfigured,
  requestSchemesOf,
  responseSchemesOf,
  ruleHasActiveScheme,
} from './lanes';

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
  /** 条件求值上下文（原始请求快照） */
  subject: FilterSubject;
  /** 传输层：fetch / xhr / eventsource / websocket。流类 Mock 只对兼容的传输层生效 */
  transport?: string;
}

/** 父规则只认请求侧条件：status 行在父级没有意义（发请求前拿不到），读取时忽略 */
export function parentFilters(rule: Pick<DefaultInterfaceObject, 'filters'>): RuleFilter[] {
  return (rule.filters ?? []).filter((row) => row.field !== 'status');
}

/** 父规则的请求侧条件是否满足；空条件视为满足 */
export function parentFiltersPass(
  rule: { filters?: RuleFilter[]; filterMode?: FilterMode },
  subject: FilterSubject,
): boolean {
  return matchFilters(parentFilters(rule), subject, rule.filterMode);
}

/** URL + method + 页面范围是否匹配（不看开关、条件、有没有方案）。候选预检与父规则选择共用 */
export function ruleMatchesRequest(
  candidate: Pick<RuleCandidate, 'rule' | 'group'>,
  context: Pick<RuleMatchContext, 'pageUrl' | 'requestUrl' | 'method'>,
): boolean {
  const { rule, group } = candidate;
  if (!isCurrentRule(rule)) return false;
  if (!groupMatchesPage(group, context.pageUrl)) return false;
  if (!matchPageUrl(rule.pageUrlFilter, context.pageUrl)) return false;
  if (!matchRuleUrl(rule, context.requestUrl)) return false;
  return !rule.matchMethod || rule.matchMethod === context.method;
}

/** 父规则这次是否参与选择 */
export function parentMatches(candidate: RuleCandidate, context: RuleMatchContext): boolean {
  const { rule } = candidate;
  if (rule.open === false) return false;
  if (!ruleMatchesRequest(candidate, context)) return false;
  if (!parentFiltersPass(rule, context.subject)) return false;
  // 两个分区都关、或方案全停的规则视同空规则：不参与选择，也不遮挡后面的规则
  return ruleHasActiveScheme(rule);
}

/** 全局顺序 first-match：返回第一条参与选择的父规则 */
export function selectParent<T extends RuleCandidate>(candidates: T[], context: RuleMatchContext): T | undefined {
  return candidates.find((candidate) => parentMatches(candidate, context));
}

/** 方案条件里除 status 以外的行（请求改写方案与静态 Mock 只能用这些） */
function requestRows(conditions: RuleFilter[] | undefined): RuleFilter[] {
  return (conditions ?? []).filter((row) => row.field !== 'status');
}

/** 请求改写方案：请求分区里第一个启用、已配置、条件命中的方案 */
export function pickRequestScheme(
  rule: Partial<DefaultInterfaceObject> | undefined | null,
  subject: FilterSubject,
): RequestScheme | undefined {
  const lane = rule?.lanes?.request;
  if (!lane?.enabled) return undefined;
  return requestSchemesOf(rule).find(
    (scheme) =>
      scheme.enabled !== false &&
      isRequestSchemeConfigured(scheme) &&
      matchFilters(requestRows(scheme.conditions), subject, scheme.conditionMode ?? 'all'),
  );
}

/** 流类 Mock 只对兼容的传输层生效：WS Mock 不能用于 fetch，SSE Mock 不能用于 WebSocket */
export function mockCompatibleWithTransport(
  variant: Partial<ResponseVariant> | undefined,
  transport: string | undefined,
): boolean {
  const kind = variantKindOf(variant);
  if (kind === 'ws') return transport === 'websocket';
  if (kind === 'sse') return transport !== 'websocket';
  return true;
}

/**
 * 「只改状态码与响应头、响应体透传」的方案：正文不动，必须拿到真实响应，所以不属于静态 Mock。
 * 内容形态是 JavaScript 时它就是一条转换方案；旧数据里的 passthrough 仅作兼容读取，
 * 不改变当前编辑器按内容形态决定执行阶段的规则。
 */

/** 静态 Mock 方案：响应分区里第一个启用、已配置、内容形态为静态、条件命中的方案 */
export function pickStaticMock(
  rule: Partial<DefaultInterfaceObject> | undefined | null,
  subject: FilterSubject,
  transport?: string,
): ResponseVariant | undefined {
  const lane = rule?.lanes?.response;
  if (!lane?.enabled) return undefined;
  return responseSchemesOf(rule).find(
    (variant) =>
      variant.open !== false &&
      executionModeOf(variant) === 'mock' &&
      isResponseSchemeConfigured(variant) &&
      mockCompatibleWithTransport(variant, transport) &&
      matchFilters(requestRows(variant.conditions), subject, variant.conditionMode ?? 'all'),
  );
}

/** JS 真实响应转换方案：响应分区里第一个启用、已配置、内容形态为 JavaScript（或声明响应体透传）、请求条件与真实 status 都命中的方案 */
export function pickTransform(
  rule: Partial<DefaultInterfaceObject> | undefined | null,
  subject: FilterSubject,
  status: number | undefined,
): ResponseVariant | undefined {
  const lane = rule?.lanes?.response;
  if (!lane?.enabled) return undefined;
  return responseSchemesOf(rule).find(
    (variant) =>
      variant.open !== false &&
      executionModeOf(variant) === 'transform' &&
      isResponseSchemeConfigured(variant) &&
      matchFilters(variant.conditions, { ...subject, status }, variant.conditionMode ?? 'all'),
  );
}
