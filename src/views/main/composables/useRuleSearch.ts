/** 规则搜索状态与派生的展示计数；搜索只影响展示，不改变数据下标。 */
import { computed, ref, type Ref } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../../types';
import {
  countMatchedRules,
  countRules,
  enabledRuleCount,
  expandedRuleKeys,
  groupHasMatches,
  matchedRuleCountOf,
  matchesRuleSearch,
} from '../../../utils/rules/search';

export function useRuleSearch(list: Ref<AjaxDataListObject[]>) {
  const searchText = ref('');
  const hasSearch = computed(() => searchText.value.trim().length > 0);
  const totalRuleCount = computed(() => countRules(list.value));
  const matchedRuleCount = computed(() => countMatchedRules(list.value, searchText.value));

  const matchesSearch = (item: DefaultInterfaceObject): boolean => matchesRuleSearch(item, searchText.value);
  const groupHasMatchesOf = (group: AjaxDataListObject): boolean => groupHasMatches(group, searchText.value);
  const enabledCountOf = (group: AjaxDataListObject): number => enabledRuleCount(group);
  const matchedCountOf = (group: AjaxDataListObject): number => matchedRuleCountOf(group, searchText.value);
  const expandedOf = (group: AjaxDataListObject): string[] => expandedRuleKeys(group, searchText.value);

  return {
    searchText,
    hasSearch,
    totalRuleCount,
    matchedRuleCount,
    matchesSearch,
    groupHasMatches: groupHasMatchesOf,
    enabledCountOf,
    matchedCountOf,
    expandedOf,
  };
}
