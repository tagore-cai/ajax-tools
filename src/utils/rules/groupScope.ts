/**
 * 组匹配：判断一个分组是否适用于当前页面。
 *
 * 只保留 **URL 维度**（host / path / query / hash / 协议）。
 * 页面上下文里没有 method / 请求头 / 请求体 / 状态码 —— 曾经把这些字段也开放给组规则，
 * 但求值时传的是写死的 `{ method: 'GET', protocol: 'http' }`，
 * 用户选了这些字段永远不可能命中，是误导性的死选项。
 *
 * 语义：
 * - 页面 URL 未知（独立页 / PiP / 无 content）时视为全部命中，避免把整份规则隐藏；
 * - 组页面正则与组级条件必须同时满足（正则与条件列表是「与」的关系）；
 * - 空规则 = 全站适用。
 */
import type { AjaxDataListObject, FilterField, RuleFilter } from '../../types';
import { matchPageUrl } from './match';
import { matchFilters, PAGE_FILTER_FIELDS as PAGE_FIELDS } from './filter';

/** 组匹配允许的字段（与 filter.ts 的 PAGE_FILTER_FIELDS 同源，避免两处漂移） */
export const PAGE_FILTER_FIELDS = PAGE_FIELDS;

/**
 * 把组条件里不属于页面维度的字段剔除。
 * 老数据可能存了 method/header/body/status —— 这些字段在页面级无法求值，
 * 若原样参与匹配会恒不命中、把整组藏起来，所以读取时直接忽略。
 */
export function sanitizePageFilters(filters: RuleFilter[] | undefined): RuleFilter[] {
  return (filters ?? []).filter((row) => PAGE_FILTER_FIELDS.includes(row.field as FilterField));
}

export function groupMatchesPage(group: AjaxDataListObject | undefined, pageUrl: string): boolean {
  if (!group) return true;
  if (!pageUrl) return true;
  if (group.pageUrlFilter && !matchPageUrl(group.pageUrlFilter, pageUrl)) return false;
  const pageFilters = sanitizePageFilters(group.filter);
  if (pageFilters.length) {
    // 页面级只提供 URL —— 其余字段由 valueOfFilter 从 url 自行解析
    return matchFilters(pageFilters, { url: pageUrl }, group.filterMode);
  }
  return true;
}

export function unmatchedGroupCount(groups: AjaxDataListObject[], pageUrl: string): number {
  if (!pageUrl) return 0;
  return groups.filter((group) => !groupMatchesPage(group, pageUrl)).length;
}
