import type { Ref } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../../types';
import { COLOR_MAP, defaultInterface } from '@ajax-tools/rule-engine';
import { t } from '../../../utils/i18n';
import { findRuleByKey } from '../../../utils/rules/ruleEdits';
import type { ToastKind } from '../../../utils/ui/toast';

type GroupActionOptions = {
  groups: Ref<AjaxDataListObject[]>;
  persist: () => void;
  showToast: (message: string, kind?: ToastKind, duration?: number) => number;
};

export function useMainGroupActions({ groups, persist, showToast }: GroupActionOptions) {
  function findRule(ruleKey: string): DefaultInterfaceObject | undefined {
    return findRuleByKey(groups.value, ruleKey)?.item;
  }

  function applyRuleChange(rule: DefaultInterfaceObject, change: (target: DefaultInterfaceObject) => void): void {
    const target = findRule(rule.key);
    if (!target) return;
    change(target);
    void persist();
  }

  function applyGroupChange(group: AjaxDataListObject, change: (target: AjaxDataListObject) => void): void {
    const target = groups.value.find((entry) => entry.id === group.id);
    if (!target) return;
    change(target);
    void persist();
  }

  function onGroupAdd(): void {
    const list = groups.value;
    groups.value = [
      ...list,
      {
        summaryText: t('newGroupName'),
        collapseActiveKeys: [],
        headerClass: COLOR_MAP[list.length % COLOR_MAP.length],
        interfaceList: [{ ...defaultInterface() }],
      },
    ];
    persist();
    showToast(t('groupAdded'), 'success');
  }

  function onGroupDelete(index: number): void {
    groups.value = groups.value.filter((_, current) => current !== index);
    persist();
    showToast(t('groupDeleted'), 'info');
  }

  function onGroupMove(index: number, placement: 'top' | 'bottom'): void {
    const list = groups.value.slice();
    const [item] = list.splice(index, 1);
    if (placement === 'top') {
      list.unshift(item!);
    } else {
      list.push(item!);
    }
    groups.value = list;
    persist();
  }

  return { findRule, applyRuleChange, applyGroupChange, onGroupAdd, onGroupDelete, onGroupMove };
}
