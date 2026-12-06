import type { AjaxDataListObject, DefaultInterfaceObject, FilterMode, ResponseVariant, RuleFilter } from '../../types';
import type { CapturedExchangeSnapshot } from '../../components/unetwork/capturedExchange';
import { cloneRules } from '../storage/ruleMutations';
import { matchesFilter, hasInvalidRegex, type FilterSubject } from './filter';
import { matchPageUrl } from './match';
import { groupMatchesPage } from './groupScope';
import { normalizeRule, effectiveFallbackId } from './variant';
import { pickVariant } from './variantPick';
import { ruleKindOf, variantKindOf } from './kind';

export type Verification = 'pass' | 'reject' | 'unknown';
export type ResponseResolution = 'append' | 'update' | 'disabled' | 'replace-default' | 'skip';
export type ResponseIssue = 'invalid-condition' | 'incompatible-type' | 'same-conditions' | 'default-conflict' | 'shadowed-sample' | 'parent-rejects' | 'parent-unknown' | 'condition-rejects' | 'condition-unknown' | 'missing-target';

export interface ResponsePlan {
  rule: DefaultInterfaceObject;
  issues: ResponseIssue[];
  action: 'added' | 'updated' | 'duplicate' | 'skipped' | 'unresolved';
  variantId?: string;
  parent: Verification;
  active: boolean;
}

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableValue).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => JSON.stringify(key) + ':' + stableValue(item)).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}

export function conditionSignature(conditions: RuleFilter[], mode: FilterMode = 'all'): string {
  return mode + ':' + conditions.map((condition) => stableValue({ field: condition.field, key: condition.key ?? '', op: condition.op, value: condition.value })).sort().join('|');
}

export function responseSignature(variant: ResponseVariant): string {
  const { id: _id, name: _name, conditions: _conditions, conditionMode: _mode, ...execution } = variant;
  return stableValue(execution);
}

export function capturedSubject(snapshot: CapturedExchangeSnapshot): FilterSubject {
  return { url: snapshot.request.url, method: snapshot.request.method, protocol: snapshot.request.transport ?? snapshot.request.family, headers: snapshot.request.headers, body: snapshot.request.body.text };
}

export function verifyConditions(conditions: RuleFilter[] | undefined, mode: FilterMode | undefined, snapshot: CapturedExchangeSnapshot): Verification {
  if (!conditions?.length) return 'pass';
  const subject = capturedSubject(snapshot);
  const states = conditions.map((condition): Verification => {
    if (condition.field === 'status') return 'unknown';
    if (condition.field === 'body' && ['unavailable', 'truncated'].includes(snapshot.request.body.availability)) return 'unknown';
    if (condition.field === 'header' && snapshot.request.headers === undefined) return 'unknown';
    if (condition.field === 'method' && !snapshot.request.method) return 'unknown';
    return matchesFilter(condition, subject) ? 'pass' : 'reject';
  });
  return mode === 'any'
    ? states.includes('pass') ? 'pass' : states.includes('unknown') ? 'unknown' : 'reject'
    : states.includes('reject') ? 'reject' : states.includes('unknown') ? 'unknown' : 'pass';
}

export function verifyParent(group: AjaxDataListObject, rule: DefaultInterfaceObject, snapshot?: CapturedExchangeSnapshot): Verification {
  if (!snapshot) return 'unknown';
  if (snapshot.pageUrl) {
    if (!groupMatchesPage(group, snapshot.pageUrl) || !matchPageUrl(rule.pageUrlFilter, snapshot.pageUrl)) return 'reject';
  } else if (group.pageUrlFilter || group.filter?.length || rule.pageUrlFilter) return 'unknown';
  const conditions = verifyConditions(rule.filters, rule.filterMode, snapshot);
  if (conditions !== 'pass') return conditions;
  return rule.replacementMethod || rule.replacementUrl || rule.headers || rule.requestPayloadText ? 'unknown' : 'pass';
}

export function planResponseAddition(input: {
  group: AjaxDataListObject;
  rule: DefaultInterfaceObject;
  draft: ResponseVariant;
  snapshot?: CapturedExchangeSnapshot;
  resolution?: ResponseResolution;
  updateVariantId?: string;
  acknowledgeUnknown?: boolean;
}): ResponsePlan {
  const rule = cloneRules(input.rule);
  const variants = normalizeRule(rule).responses;
  const draft = cloneRules(input.draft);
  const parent = verifyParent(input.group, input.rule, input.snapshot);
  const result: ResponsePlan = { rule, issues: [], action: 'unresolved', parent, active: input.rule.open !== false && draft.open !== false };
  if (input.resolution === 'skip') return { ...result, action: 'skipped' };
  const kind = ruleKindOf(rule);
  const draftKind = variantKindOf(draft);
  if ((kind === 'binary' ? 'http' : kind) !== (draftKind === 'binary' ? 'http' : draftKind)) result.issues.push('incompatible-type');
  if (hasInvalidRegex(draft.conditions) || draft.conditions.some((condition) => condition.field === 'status' || ['host', 'path', 'hash'].includes(condition.field))) result.issues.push('invalid-condition');
  if (input.resolution === 'disabled') draft.open = false;
  if (draft.open) {
    if (parent === 'reject') result.issues.push('parent-rejects');
    if (parent === 'unknown' && !input.acknowledgeUnknown) result.issues.push('parent-unknown');
    if (input.snapshot) {
      const matches = verifyConditions(draft.conditions, draft.conditionMode, input.snapshot);
      if (matches === 'reject') result.issues.push('condition-rejects');
      if (matches === 'unknown' && !input.acknowledgeUnknown) result.issues.push('condition-unknown');
    }
  }
  if (result.issues.length) return result;
  const signature = conditionSignature(draft.conditions, draft.conditionMode);
  const same = variants.filter((variant) => conditionSignature(variant.conditions, variant.conditionMode) === signature);
  const duplicate = same.find((variant) => responseSignature(variant) === responseSignature(draft));
  if (duplicate) return { ...result, action: 'duplicate', variantId: duplicate.id };
  const fallbackId = effectiveFallbackId(variants);
  if (!draft.conditions.length && draft.open && fallbackId) {
    if (input.resolution !== 'replace-default') return { ...result, issues: ['default-conflict'] };
    const index = variants.findIndex((variant) => variant.id === fallbackId);
    draft.id = fallbackId;
    variants[index] = draft;
    return { ...result, action: 'updated', variantId: draft.id };
  }
  if (same.length && draft.conditions.length && draft.open) {
    if (input.resolution !== 'update') return { ...result, issues: ['same-conditions'] };
    const target = input.updateVariantId ? same.find((variant) => variant.id === input.updateVariantId) : same.length === 1 ? same[0] : undefined;
    if (!target) return { ...result, issues: ['missing-target'] };
    draft.id = target.id;
    variants[variants.findIndex((variant) => variant.id === target.id)] = draft;
  } else {
    const fallback = variants.findIndex((variant) => variant.id === fallbackId);
    variants.splice(fallback >= 0 ? fallback : variants.length, 0, draft);
  }
  if (draft.open && input.snapshot && verifyConditions(draft.conditions, draft.conditionMode, input.snapshot) === 'pass') {
    const picked = pickVariant(variants, capturedSubject(input.snapshot));
    if (picked?.id !== draft.id) return { ...result, issues: ['shadowed-sample'] };
  } else if (draft.open && !input.snapshot && draft.conditions.length && variants.some((variant) => variant.id !== draft.id && variant.open && variant.conditions.length) && !input.acknowledgeUnknown) return { ...result, issues: ['condition-unknown'] };
  return { ...result, action: input.resolution === 'update' ? 'updated' : 'added', variantId: draft.id };
}
