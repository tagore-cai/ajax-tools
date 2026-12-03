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
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../types';
import { matchRuleUrl } from './match';
import { matchPageUrl } from './match';
import { matchFilters, splitFilters, type FilterSubject } from './filter';
import { groupMatchesPage } from './groupScope';
import { ruleKindOf } from './kind';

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

/** 该规则这次是否命中（不含变体选择，纯规则级判定） */
export function ruleMatchesContext(candidate: RuleCandidate, context: RuleMatchContext): boolean {
  const { rule, group } = candidate;
  if (rule.open === false) return false;
  if (!groupMatchesPage(group, context.pageUrl)) return false;
  if (!matchPageUrl(rule.pageUrlFilter, context.pageUrl)) return false;
  if (!matchRuleUrl(rule, context.requestUrl)) return false;
  const requestFilters = splitFilters(rule.filters).request;
  if (requestFilters.length && !matchFilters(requestFilters, context.subject, rule.filterMode)) return false;
  // 流规则（sse/ws）没有 method 语义，不参与 matchMethod 过滤（二进制规则仍按 method 过滤）。
  const kind = ruleKindOf(rule);
  if (kind === 'sse' || kind === 'ws') return true;
  return !rule.matchMethod || rule.matchMethod === context.method;
}

/** 命中规则的精确度排名 */
export function ruleSpecificity(rule: { matchType?: string }): number {
  return SPECIFICITY_RANK[rule.matchType ?? 'normal'] ?? SPECIFICITY_RANK.normal!;
}

/**
 * 从候选里选出该用哪条规则：精确度优先，平手取列表里靠前的。
 * 返回 undefined 表示没有任何规则命中。
 */
export function selectRule<T extends RuleCandidate>(candidates: T[], context: RuleMatchContext): T | undefined {
  let best: T | undefined;
  let bestRank = -1;
  for (const candidate of candidates) {
    if (!ruleMatchesContext(candidate, context)) continue;
    const rank = ruleSpecificity(candidate.rule);
    // 严格大于：同精确度保留先出现的，等价于旧的 `find` 语义
    if (rank > bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best;
}
