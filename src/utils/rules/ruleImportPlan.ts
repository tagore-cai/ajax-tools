import type { AjaxDataListObject, DefaultInterfaceObject } from '../../types';
import { cloneRules } from '../storage/ruleMutations';
import { conditionSignature } from './responsePlan';
import { sameRuleExecution } from './ruleCopyPlan';

export function uniqueImportedRules(existing: DefaultInterfaceObject[], incoming: DefaultInterfaceObject[]): DefaultInterfaceObject[] {
  const accepted: DefaultInterfaceObject[] = [];
  for (const rule of incoming) {
    if ([...existing, ...accepted].some((candidate) => sameRuleExecution(candidate, rule))) continue;
    accepted.push(cloneRules(rule));
  }
  return accepted;
}

function groupScope(group: AjaxDataListObject): string {
  return `${group.pageUrlFilter?.trim() ?? ''}:${conditionSignature(group.filter ?? [], group.filterMode)}`;
}

export function planRuleImport(current: AjaxDataListObject[], imported: AjaxDataListObject[]): { list: AjaxDataListObject[]; added: number } {
  const list = cloneRules(current);
  let added = 0;
  for (const group of imported) {
    const existing = list.filter((candidate) => groupScope(candidate) === groupScope(group)).flatMap((candidate) => candidate.interfaceList);
    const fresh = uniqueImportedRules(existing, group.interfaceList ?? []);
    if (!fresh.length) continue;
    list.push({ ...cloneRules(group), interfaceList: fresh });
    added += fresh.length;
  }
  return { list, added };
}
