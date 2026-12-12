/**
 * 规则搜索（纯展示过滤，不改变数据顺序与下标）。
 * 动作都在方案里，所以方案的名称 / 正文 / 动作也参与搜索。
 */
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../types';
import { requestSchemesOf } from '@ajax-tools/rule-engine';

function normalizeKeyword(keyword: string | undefined): string {
  return String(keyword ?? '')
    .trim()
    .toLowerCase();
}

export function matchesRuleSearch(item: DefaultInterfaceObject, keyword: string | undefined): boolean {
  const needle = normalizeKeyword(keyword);
  if (!needle) return true;
  const variantText = (item.responses ?? []).flatMap((variant) => [variant.name ?? '', variant.responseText]);
  const schemeText = requestSchemesOf(item).flatMap((scheme) => [
    scheme.name ?? '',
    JSON.stringify(scheme.actions ?? {}),
  ]);
  return [item.request, item.requestDes, item.alias, item.matchMethod, ...variantText, ...schemeText].some((value) =>
    String(value ?? '')
      .toLowerCase()
      .includes(needle),
  );
}

export function countRules(groups: AjaxDataListObject[]): number {
  return groups.reduce((sum, group) => sum + (group.interfaceList?.length ?? 0), 0);
}

export function countMatchedRules(groups: AjaxDataListObject[], keyword: string | undefined): number {
  return groups.reduce(
    (sum, group) => sum + (group.interfaceList ?? []).filter((rule) => matchesRuleSearch(rule, keyword)).length,
    0,
  );
}

export function groupHasMatches(group: AjaxDataListObject, keyword: string | undefined): boolean {
  if (!normalizeKeyword(keyword)) return true;
  return (group.interfaceList ?? []).some((rule) => matchesRuleSearch(rule, keyword));
}

export function enabledRuleCount(group: AjaxDataListObject): number {
  return (group.interfaceList ?? []).filter((rule) => rule.open).length;
}

/** 搜索时组头显示的是「命中数 / 总数」，而不是总数 */
export function matchedRuleCountOf(group: AjaxDataListObject, keyword: string | undefined): number {
  return (group.interfaceList ?? []).filter((rule) => matchesRuleSearch(rule, keyword)).length;
}

/** 搜索时强制展开命中的规则，避免“搜到了但藏在折叠项里” */
export function expandedRuleKeys(group: AjaxDataListObject, keyword: string | undefined): string[] {
  if (!normalizeKeyword(keyword)) return group.collapseActiveKeys;
  return (group.interfaceList ?? []).filter((rule) => matchesRuleSearch(rule, keyword)).map((rule) => rule.key);
}
