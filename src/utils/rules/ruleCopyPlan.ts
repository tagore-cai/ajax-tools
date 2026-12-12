import type { AjaxDataListObject, DefaultInterfaceObject, RequestScheme, ResponseVariant } from '../../types';
import { cloneRules } from '../storage/ruleMutations';
import { normalizeRule } from '@ajax-tools/rule-engine';
import { requestSchemesOf } from '@ajax-tools/rule-engine';
import { conditionSignature, responseSignature } from './responsePlan';

export type RuleCopyMode = 'copy-rule' | 'copy-variant' | 'merge-responses';
/**
 * 目标规则里已有同条件方案时的处理：update = 用来源方案替换它；disabled = 来源方案停用后追加。
 * 新模型没有自动兜底，两条无条件方案的冲突也按“同条件”处理。
 */
export type RuleCopyConflictAction = 'update' | 'disabled';
export type RuleCopyAction = 'created' | 'merged' | 'skipped' | 'unresolved';
export type RuleCopyIssue =
  'missing-source-variant' | 'parent-mismatch' | 'same-condition-response' | 'ambiguous-condition-conflict';

export interface RuleCopyPlan {
  group: AjaxDataListObject;
  rule?: DefaultInterfaceObject;
  action: RuleCopyAction;
  issues: RuleCopyIssue[];
  added: number;
  updated: number;
  skipped: number;
}

function freshId(): string {
  return crypto.randomUUID();
}

function cloneVariant(source: ResponseVariant): ResponseVariant {
  const variant = cloneRules(source);
  variant.id = freshId();
  variant.conditions = variant.conditions.map((condition) => ({ ...condition, id: freshId() }));
  return variant;
}

/** 请求改写方案副本：换新 id，条件行也换新 id（补丁路径靠 id 定位，不能撞号） */
function cloneScheme(source: RequestScheme): RequestScheme {
  const scheme = cloneRules(source);
  scheme.id = freshId();
  scheme.conditions = (scheme.conditions ?? []).map((condition) => ({ ...condition, id: freshId() }));
  return scheme;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !(key === 'id' && 'field' in (value as object) && 'op' in (value as object)))
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => JSON.stringify(key) + ':' + stable(item))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'null';
}

function parentSignature(rule: DefaultInterfaceObject): string {
  // 只比较“什么时候管”：动作（两个分区里的方案）、展示字段、以及不再被读取的旧扁平字段都不参与。
  // 规则上多一个残留的旧字段，不代表它管请求的方式变了。
  const { open, matchType, matchMethod, request, filters, filterMode, pageUrlFilter } = rule;
  return stable({
    open,
    matchType,
    matchMethod,
    request,
    filters: filters ?? [],
    filterMode: filterMode ?? 'all',
    pageUrlFilter: pageUrlFilter?.trim() ?? '',
  });
}

function schemeSignature(rule: DefaultInterfaceObject): string {
  return requestSchemesOf(rule)
    .map(
      (scheme) =>
        `${conditionSignature(scheme.conditions, scheme.conditionMode)}:${scheme.enabled !== false}:${stable(scheme.actions)}`,
    )
    .join('|');
}

export function sameRuleExecution(left: DefaultInterfaceObject, right: DefaultInterfaceObject): boolean {
  const leftVariants = normalizeRule(cloneRules(left)).responses.map(
    (variant) =>
      `${conditionSignature(variant.conditions, variant.conditionMode)}:${variant.open !== false}:${responseSignature(variant)}`,
  );
  const rightVariants = normalizeRule(cloneRules(right)).responses.map(
    (variant) =>
      `${conditionSignature(variant.conditions, variant.conditionMode)}:${variant.open !== false}:${responseSignature(variant)}`,
  );
  return (
    parentSignature(left) === parentSignature(right) &&
    JSON.stringify(leftVariants) === JSON.stringify(rightVariants) &&
    schemeSignature(left) === schemeSignature(right)
  );
}

export function planRuleCopy(input: {
  sourceGroup: AjaxDataListObject;
  sourceRule: DefaultInterfaceObject;
  sourceVariantId?: string;
  targetGroup: AjaxDataListObject;
  targetRuleKey?: string;
  mode: RuleCopyMode;
  conflictAction?: RuleCopyConflictAction;
  acknowledgeParentMismatch?: boolean;
}): RuleCopyPlan {
  const group = cloneRules(input.targetGroup);
  const plan: RuleCopyPlan = { group, action: 'unresolved', issues: [], added: 0, updated: 0, skipped: 0 };
  if (input.mode === 'copy-rule') {
    const duplicate = group.interfaceList.find((rule) => sameRuleExecution(rule, input.sourceRule));
    if (duplicate) return { ...plan, action: 'skipped', rule: duplicate, skipped: 1 };
    const rule = cloneRules(input.sourceRule);
    rule.key = freshId();
    rule.responses = normalizeRule(rule).responses.map(cloneVariant);
    // 两个分区一起复制：请求改写是规则动作的一部分，不复制就等于复制出一条行为不同的规则
    rule.lanes = {
      request: { enabled: rule.lanes?.request.enabled !== false, schemes: requestSchemesOf(rule).map(cloneScheme) },
      response: { enabled: rule.lanes?.response.enabled !== false },
    };
    rule.filters = rule.filters?.map((filter) => ({ ...filter, id: freshId() }));
    group.interfaceList.push(rule);
    group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, rule.key])];
    group.collapsed = false;
    return { ...plan, rule, action: 'created', added: rule.responses.length };
  }

  const sourceVariants = normalizeRule(cloneRules(input.sourceRule)).responses;
  const sourceVariant = input.sourceVariantId
    ? sourceVariants.find((variant) => variant.id === input.sourceVariantId)
    : undefined;
  if (input.mode === 'copy-variant' && !sourceVariant) return { ...plan, issues: ['missing-source-variant'] };
  const target = input.targetRuleKey ? group.interfaceList.find((rule) => rule.key === input.targetRuleKey) : undefined;
  if (!target) return { ...plan, issues: ['parent-mismatch'] };
  if (
    input.sourceRule.request !== target.request ||
    input.sourceRule.matchType !== target.matchType ||
    input.sourceRule.matchMethod !== target.matchMethod
  ) {
    return { ...plan, rule: target, issues: ['parent-mismatch'] };
  }
  const sourceGroupScope = `${input.sourceGroup.pageUrlFilter?.trim() ?? ''}:${conditionSignature(input.sourceGroup.filter ?? [], input.sourceGroup.filterMode ?? 'all')}`;
  const targetGroupScope = `${input.targetGroup.pageUrlFilter?.trim() ?? ''}:${conditionSignature(input.targetGroup.filter ?? [], input.targetGroup.filterMode ?? 'all')}`;
  const parentMismatch =
    parentSignature(input.sourceRule) !== parentSignature(target) || sourceGroupScope !== targetGroupScope;
  if (parentMismatch && !(input.mode === 'copy-variant' && input.acknowledgeParentMismatch)) {
    return { ...plan, rule: target, issues: ['parent-mismatch'] };
  }
  if (parentMismatch && input.mode === 'merge-responses') return { ...plan, rule: target, issues: ['parent-mismatch'] };

  const targetVariants = normalizeRule(target).responses;
  const sourceRows = input.mode === 'copy-variant' ? [sourceVariant!] : sourceVariants;
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const source of sourceRows) {
    const draft = cloneVariant(source);
    const signature = conditionSignature(draft.conditions, draft.conditionMode);
    const sameConditions = targetVariants.filter(
      (variant) => conditionSignature(variant.conditions, variant.conditionMode) === signature,
    );
    const sameResponse = sameConditions.find((variant) => responseSignature(variant) === responseSignature(draft));
    if (sameResponse) {
      skipped += 1;
      continue;
    }
    // 同条件（含两条都无条件）的启用方案按顺序只会命中前一条：由用户明确怎么处理
    if (sameConditions.length && draft.open) {
      if (!input.conflictAction) {
        return { ...plan, rule: target, issues: ['same-condition-response'], added, updated, skipped };
      }
      if (input.conflictAction === 'disabled') {
        draft.open = false;
        targetVariants.push(draft);
        added += 1;
        continue;
      }
      if (sameConditions.length !== 1) {
        return { ...plan, rule: target, issues: ['ambiguous-condition-conflict'], added, updated, skipped };
      }
      const index = targetVariants.findIndex((variant) => variant.id === sameConditions[0]!.id);
      draft.id = sameConditions[0]!.id;
      targetVariants[index] = draft;
      updated += 1;
      continue;
    }
    // 追加到末尾：不改动、不重排目标规则已有的方案
    targetVariants.push(draft);
    added += 1;
  }
  target.responses = targetVariants;
  group.collapsed = false;
  group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, target.key])];
  return { ...plan, rule: target, action: added || updated ? 'merged' : 'skipped', added, updated, skipped };
}
