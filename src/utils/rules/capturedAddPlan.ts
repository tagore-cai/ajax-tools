import type { AjaxDataListObject, DefaultInterfaceObject, FilterMode, RuleFilter } from '../../types';
import type { CapturedExchangeSnapshot } from '../capture/capturedExchange';
import { cloneRules } from '../storage/ruleMutations';
import { capturedRuleDraft } from './capturedRuleDraft';
import { classifyCapturedTarget } from './capturedIdentity';
import { planResponseAddition, verifyConditions, verifyParent, type ResponseResolution } from './responsePlan';
import { executionModeOf, FILTER_FIELDS, hasInvalidRegex, VARIANT_FILTER_FIELDS } from '@ajax-tools/rule-engine';

export interface CapturedAddChoice {
  captureId: string;
  conditions: RuleFilter[];
  conditionMode?: FilterMode;
  targetRuleKey?: string;
  createIndependent?: boolean;
  resolution?: ResponseResolution;
  acknowledgeUnknown?: boolean;
  updateVariantId?: string;
}

export interface CapturedAddDestination {
  groupId?: string;
  newGroupId?: string;
  newGroupName?: string;
  choices: CapturedAddChoice[];
}

export interface CapturedAddItemResult {
  captureId: string;
  groupId: string;
  action: 'created' | 'added' | 'updated' | 'duplicate' | 'skipped' | 'unresolved';
  ruleKey?: string;
  variantId?: string;
  issues: string[];
}

export interface CapturedAddPlan {
  list: AjaxDataListObject[];
  items: CapturedAddItemResult[];
  ready: boolean;
}

export function planCapturedAdd(
  list: AjaxDataListObject[],
  snapshots: CapturedExchangeSnapshot[],
  destinations: CapturedAddDestination[],
  preparedRules?: Array<DefaultInterfaceObject | undefined>,
): CapturedAddPlan {
  const next = cloneRules(list);
  const items: CapturedAddItemResult[] = [];
  const selected = new Set<string>();
  for (const destination of destinations) {
    const destinationId = destination.groupId ?? destination.newGroupId ?? 'new-group';
    if (selected.has(destinationId)) continue;
    selected.add(destinationId);
    let group = destination.groupId ? next.find((entry) => entry.id === destination.groupId) : undefined;
    if (!destination.groupId) {
      group = {
        id: destination.newGroupId ?? crypto.randomUUID(),
        summaryText: destination.newGroupName?.trim() || 'New group',
        headerClass: 'ajax-tools-color-blue',
        collapseActiveKeys: [],
        collapsed: false,
        interfaceList: [],
      };
      next.push(group);
    }
    for (const [index, snapshot] of snapshots.entries()) {
      const choice = destination.choices.find((entry) => entry.captureId === snapshot.captureId);
      const result: CapturedAddItemResult = {
        captureId: snapshot.captureId,
        groupId: group?.id ?? destinationId,
        action: 'unresolved',
        issues: [],
      };
      items.push(result);
      if (!group) {
        result.issues.push('stale-target');
        continue;
      }
      if (!choice) {
        result.issues.push('missing-choice');
        continue;
      }
      if (choice.resolution === 'skip') {
        result.action = 'skipped';
        continue;
      }
      let draft: DefaultInterfaceObject;
      try {
        draft = cloneRules(preparedRules?.[index] ?? capturedRuleDraft(snapshot, crypto.randomUUID()));
      } catch (error) {
        result.issues.push(error instanceof Error ? error.message : 'body-unavailable');
        continue;
      }
      const preparedStage = executionModeOf(draft.responses?.[0]);
      const allowedFields = preparedStage === 'transform' ? FILTER_FIELDS : VARIANT_FILTER_FIELDS;
      if (
        hasInvalidRegex(choice.conditions) ||
        choice.conditions.some((condition) => !allowedFields.includes(condition.field))
      ) {
        result.issues.push('invalid-condition');
        continue;
      }
      draft.key = crypto.randomUUID();
      draft.responses = draft.responses!.map((variant) => ({
        ...variant,
        id: crypto.randomUUID(),
        conditions: cloneRules(choice.conditions).map((condition) => ({ ...condition, id: crypto.randomUUID() })),
      }));
      const response = draft.responses[0]!;
      response.conditionMode = choice.conditionMode ?? 'all';
      if (choice.resolution === 'disabled') {
        response.open = false;
      }
      const exact = group.interfaceList.filter(
        (rule) => classifyCapturedTarget(rule, snapshot.request, snapshot.request.url) === 'exact',
      );
      // 没有显式目标时，同 URL 的精确规则直接取第一条：不因已有重复规则而再新建一条
      // 独立规则与追加已有规则互斥。即使旧 UI 草稿同时带有 targetRuleKey，
      // 也必须以显式的 createIndependent 选择为准。
      const target = choice.createIndependent
        ? undefined
        : choice.targetRuleKey
          ? group.interfaceList.find((rule) => rule.key === choice.targetRuleKey)
          : exact.length
            ? exact[0]
            : undefined;
      if (!choice.createIndependent && choice.targetRuleKey && !target) {
        result.issues.push('stale-target');
        continue;
      }
      if (
        !target &&
        !choice.createIndependent &&
        group.interfaceList.some(
          (rule) => classifyCapturedTarget(rule, snapshot.request, snapshot.request.url) === 'possible',
        )
      ) {
        result.issues.push('possible-rule');
        continue;
      }
      if (target) {
        if (classifyCapturedTarget(target, snapshot.request, snapshot.request.url) === 'incompatible') {
          result.issues.push('incompatible-target');
          continue;
        }
        const plan = planResponseAddition({
          group,
          rule: target,
          draft: response,
          snapshot,
          resolution: choice.resolution,
          acknowledgeUnknown: choice.acknowledgeUnknown,
          updateVariantId: choice.updateVariantId,
        });
        result.issues = plan.issues;
        result.action = plan.action;
        result.ruleKey = target.key;
        result.variantId = plan.variantId;
        if (!plan.issues.length && plan.action !== 'duplicate' && plan.action !== 'skipped') {
          group.interfaceList[group.interfaceList.findIndex((rule) => rule.key === target.key)] = plan.rule;
        }
      } else {
        const parent = verifyParent(group, draft, snapshot);
        const conditions = verifyConditions(response.conditions, response.conditionMode, snapshot);
        if (response.open !== false && parent === 'reject') {
          result.issues.push('parent-rejects');
        }
        if (response.open !== false && parent === 'unknown' && !choice.acknowledgeUnknown) {
          result.issues.push('parent-unknown');
        }
        if (conditions === 'reject') {
          result.issues.push('condition-rejects');
        }
        if (conditions === 'unknown' && !choice.acknowledgeUnknown) {
          result.issues.push('condition-unknown');
        }
        if (result.issues.length) continue;
        // 不自动补兜底：条件方案没命中就放行真实响应，由用户自己决定要不要加“匹配全部”的方案
        group.interfaceList.push(draft);
        result.action = 'created';
        result.ruleKey = draft.key;
        result.variantId = response.id;
      }
      if (result.ruleKey && !result.issues.length) {
        group.collapsed = false;
        group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, result.ruleKey])];
      }
    }
  }
  return {
    list: next,
    items,
    ready: items.length > 0 && items.every((item) => !item.issues.length && item.action !== 'unresolved'),
  };
}
