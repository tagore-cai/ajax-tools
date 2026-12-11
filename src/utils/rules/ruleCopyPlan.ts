import type { AjaxDataListObject, DefaultInterfaceObject, RequestVariant, ResponseVariant } from '../../types';
import { cloneRules } from '../storage/ruleMutations';
import { effectiveFallbackId, normalizeRule } from './variant';
import { conditionSignature, responseSignature } from './responsePlan';

export type RuleCopyMode = 'copy-rule' | 'copy-variant' | 'merge-responses';
export type RuleCopyFallbackAction = 'keep-target' | 'replace-target' | 'disabled-source';
export type RuleCopyConflictAction = 'update' | 'disabled';
export type RuleCopyAction = 'created' | 'merged' | 'skipped' | 'unresolved';
export type RuleCopyIssue = 'missing-source-variant' | 'parent-mismatch' | 'same-condition-response' | 'fallback-conflict' | 'missing-fallback-choice' | 'ambiguous-condition-conflict';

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

/**
 * 请求变体的比较签名：去掉 id（重排 / 复制会换 id，但语义没变），
 * 其余字段按 key 排序后序列化，保证「同配置不同 id」被判为同一条。
 */
function requestVariantSignature(variants: RequestVariant[] | undefined): string {
  return JSON.stringify((variants ?? []).map((variant) => {
    const { id: _id, ...rest } = variant;
    return stable(rest);
  }));
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value as Record<string, unknown>).filter(([key]) => !(key === 'id' && 'field' in (value as object) && 'op' in (value as object))).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => JSON.stringify(key) + ':' + stable(item)).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}

function parentSignature(rule: DefaultInterfaceObject): string {
  const { key: _key, alias: _alias, requestDes: _requestDes, sourceUrl: _sourceUrl, responses: _responses, responseText: _responseText, bodyMode: _bodyMode, language: _language, binaryKey: _binaryKey, binaryMeta: _binaryMeta, replacementStatusCode: _status, requestVariants: _requestVariants, ...parent } = rule;
  const base = stable(Object.fromEntries(Object.entries(parent).filter(([field]) => !['key', 'alias', 'requestDes', 'sourceUrl'].includes(field))));
  // 请求变体单独按「去 id 签名」比较：id 是定位用的，不该影响「两条规则是否等价」
  return base + '|req:' + requestVariantSignature(rule.requestVariants);
}

export function sameRuleExecution(left: DefaultInterfaceObject, right: DefaultInterfaceObject): boolean {
  const leftVariants = normalizeRule(cloneRules(left)).responses.map((variant) => `${conditionSignature(variant.conditions, variant.conditionMode)}:${variant.open !== false}:${responseSignature(variant)}`);
  const rightVariants = normalizeRule(cloneRules(right)).responses.map((variant) => `${conditionSignature(variant.conditions, variant.conditionMode)}:${variant.open !== false}:${responseSignature(variant)}`);
  return parentSignature(left) === parentSignature(right) && JSON.stringify(leftVariants) === JSON.stringify(rightVariants);
}

export function planRuleCopy(input: {
  sourceGroup: AjaxDataListObject;
  sourceRule: DefaultInterfaceObject;
  sourceVariantId?: string;
  targetGroup: AjaxDataListObject;
  targetRuleKey?: string;
  mode: RuleCopyMode;
  fallbackAction?: RuleCopyFallbackAction;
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
    // 请求变体也要换 id：同一份配置复制到另一条规则后，两边的定位 id 不该相同
    rule.requestVariants = rule.requestVariants?.map((variant) => ({
      ...cloneRules(variant),
      id: freshId(),
      conditions: (variant.conditions ?? []).map((condition) => ({ ...condition, id: freshId() })),
    }));
    rule.filters = rule.filters?.map((filter) => ({ ...filter, id: freshId() }));
    group.interfaceList.push(rule);
    group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, rule.key])];
    group.collapsed = false;
    return { ...plan, rule, action: 'created', added: rule.responses.length };
  }

  const sourceVariants = normalizeRule(cloneRules(input.sourceRule)).responses;
  const sourceVariant = input.sourceVariantId ? sourceVariants.find((variant) => variant.id === input.sourceVariantId) : undefined;
  if (input.mode === 'copy-variant' && !sourceVariant) return { ...plan, issues: ['missing-source-variant'] };
  const target = input.targetRuleKey ? group.interfaceList.find((rule) => rule.key === input.targetRuleKey) : undefined;
  if (!target) return { ...plan, issues: ['parent-mismatch'] };
  if (input.sourceRule.request !== target.request || input.sourceRule.matchType !== target.matchType || input.sourceRule.matchMethod !== target.matchMethod || input.sourceRule.streamKind !== target.streamKind) return { ...plan, rule: target, issues: ['parent-mismatch'] };
  const sourceGroupScope = `${input.sourceGroup.pageUrlFilter?.trim() ?? ''}:${conditionSignature(input.sourceGroup.filter ?? [], input.sourceGroup.filterMode ?? 'all')}`;
  const targetGroupScope = `${input.targetGroup.pageUrlFilter?.trim() ?? ''}:${conditionSignature(input.targetGroup.filter ?? [], input.targetGroup.filterMode ?? 'all')}`;
  const parentMismatch = parentSignature(input.sourceRule) !== parentSignature(target) || sourceGroupScope !== targetGroupScope;
  if (parentMismatch && !(input.mode === 'copy-variant' && input.acknowledgeParentMismatch)) return { ...plan, rule: target, issues: ['parent-mismatch'] };
  if (parentMismatch && input.mode === 'merge-responses') return { ...plan, rule: target, issues: ['parent-mismatch'] };

  const targetVariants = normalizeRule(target).responses;
  const sourceRows = input.mode === 'copy-variant' ? [sourceVariant!] : sourceVariants;
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const source of sourceRows) {
    const draft = cloneVariant(source);
    const signature = conditionSignature(draft.conditions, draft.conditionMode);
    const sameConditions = targetVariants.filter((variant) => conditionSignature(variant.conditions, variant.conditionMode) === signature);
    const sameResponse = sameConditions.find((variant) => responseSignature(variant) === responseSignature(draft));
    if (sameResponse) { skipped += 1; continue; }
    const sourceFallback = !draft.conditions.length;
    const targetFallbackId = effectiveFallbackId(targetVariants);
    if (sourceFallback && targetFallbackId) {
      if (!input.fallbackAction) return { ...plan, rule: target, issues: ['fallback-conflict'], added, updated, skipped };
      if (input.fallbackAction === 'keep-target') { skipped += 1; continue; }
      if (input.fallbackAction === 'disabled-source') {
        draft.open = false;
        targetVariants.splice(Math.max(0, targetVariants.findIndex((variant) => variant.id === targetFallbackId)), 0, draft);
        added += 1;
        continue;
      }
      const index = targetVariants.findIndex((variant) => variant.id === targetFallbackId);
      draft.id = targetFallbackId;
      targetVariants[index] = draft;
      updated += 1;
      continue;
    }
    if (sameConditions.length && draft.conditions.length && draft.open) {
      if (!input.conflictAction) return { ...plan, rule: target, issues: ['same-condition-response'], added, updated, skipped };
      if (input.conflictAction === 'disabled') {
        draft.open = false;
        targetVariants.splice(Math.max(0, targetVariants.findIndex((variant) => variant.id === targetFallbackId)), 0, draft);
        added += 1;
        continue;
      }
      if (sameConditions.length !== 1) return { ...plan, rule: target, issues: ['ambiguous-condition-conflict'], added, updated, skipped };
      const index = targetVariants.findIndex((variant) => variant.id === sameConditions[0]!.id);
      draft.id = sameConditions[0]!.id;
      targetVariants[index] = draft;
      updated += 1;
      continue;
    }
    targetVariants.splice(sourceFallback ? targetVariants.length : Math.max(0, targetVariants.findIndex((variant) => variant.id === targetFallbackId)), 0, draft);
    added += 1;
  }
  target.responses = targetVariants;
  group.collapsed = false;
  group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, target.key])];
  return { ...plan, rule: target, action: added || updated ? 'merged' : 'skipped', added, updated, skipped };
}
