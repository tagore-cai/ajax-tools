/** 给内存里的规则草稿补齐稳定 id：写入前的最后一步，保证补丁路径总能定位到对象。 */
import type { AjaxDataListObject } from '../../types';
import { ensureRuleIdentities } from './ruleMutations';

export function stampDraftIdentities(list: AjaxDataListObject[]): void {
  const normalized = ensureRuleIdentities(list);
  normalized.forEach((group, groupIndex) => {
    const draft = list[groupIndex]!;
    draft.id = group.id;
    if (JSON.stringify(draft.collapseActiveKeys) !== JSON.stringify(group.collapseActiveKeys)) {
      draft.collapseActiveKeys = group.collapseActiveKeys;
    }
    group.interfaceList.forEach((rule, ruleIndex) => {
      draft.interfaceList[ruleIndex]!.key = rule.key;
      rule.responses?.forEach((variant, variantIndex) => {
        const draftVariant = draft.interfaceList[ruleIndex]!.responses![variantIndex]!;
        draftVariant.id = variant.id;
        variant.conditions?.forEach((filter, filterIndex) => {
          draftVariant.conditions[filterIndex]!.id = filter.id;
        });
      });
      // 请求改写方案与响应方案共用一张 id 表：补全新 id 后也要回灌到草稿
      rule.lanes?.request?.schemes?.forEach((scheme, schemeIndex) => {
        const draftLanes = draft.interfaceList[ruleIndex]!.lanes;
        const draftScheme = draftLanes?.request?.schemes?.[schemeIndex];
        if (!draftScheme) return;
        draftScheme.id = scheme.id;
        scheme.conditions?.forEach((filter, filterIndex) => {
          const draftCondition = draftScheme.conditions?.[filterIndex];
          if (draftCondition) {
            draftCondition.id = filter.id;
          }
        });
      });
      rule.filters?.forEach((filter, filterIndex) => {
        draft.interfaceList[ruleIndex]!.filters![filterIndex]!.id = filter.id;
      });
    });
    group.filter?.forEach((filter, filterIndex) => {
      draft.filter![filterIndex]!.id = filter.id;
    });
  });
}
