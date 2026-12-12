import type { AjaxDataListObject, DefaultInterfaceObject } from '../../types';
import { cloneRules } from '../storage/ruleMutations';
import { dropLegacyRules, isCurrentRule } from '@ajax-tools/rule-engine';
import { conditionSignature } from './responsePlan';
import { sameRuleExecution } from './ruleCopyPlan';

/**
 * 导入去重。旧结构的规则（没有 lanes）在这里直接丢弃：不解释、不迁移。
 * 返回 dropped = 被忽略的旧规则条数，供界面提示。
 */
export function uniqueImportedRules(
  existing: DefaultInterfaceObject[],
  incoming: DefaultInterfaceObject[],
): { rules: DefaultInterfaceObject[]; dropped: number } {
  const accepted: DefaultInterfaceObject[] = [];
  let dropped = 0;
  for (const rule of incoming) {
    if (!isCurrentRule(rule)) {
      dropped += 1;
      continue;
    }
    if ([...existing, ...accepted].some((candidate) => sameRuleExecution(candidate, rule))) continue;
    accepted.push(cloneRules(rule));
  }
  return { rules: accepted, dropped };
}

function groupScope(group: AjaxDataListObject): string {
  return `${group.pageUrlFilter?.trim() ?? ''}:${conditionSignature(group.filter ?? [], group.filterMode)}`;
}

export function planRuleImport(
  current: AjaxDataListObject[],
  imported: AjaxDataListObject[],
): { list: AjaxDataListObject[]; added: number; dropped: number } {
  const list = cloneRules(current);
  let added = 0;
  let dropped = 0;
  for (const group of imported) {
    const existing = list
      .filter((candidate) => groupScope(candidate) === groupScope(group))
      .flatMap((candidate) => candidate.interfaceList);
    const filtered = dropLegacyRules([cloneRules(group)]);
    const result = uniqueImportedRules(existing, filtered.list[0]?.interfaceList ?? []);
    dropped += filtered.dropped + result.dropped;
    if (!result.rules.length) continue;
    list.push({ ...cloneRules(group), interfaceList: result.rules });
    added += result.rules.length;
  }
  return { list, added, dropped };
}
