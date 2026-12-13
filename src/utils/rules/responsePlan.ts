import type { AjaxDataListObject, DefaultInterfaceObject, FilterMode, ResponseVariant, RuleFilter } from '../../types';
import type { CapturedExchangeSnapshot } from '../capture/capturedExchange';
import { cloneRules } from '../storage/ruleMutations';
import { matchesFilter, hasInvalidRegex, VARIANT_FILTER_FIELDS, type FilterSubject } from '@ajax-tools/rule-engine';
import { matchPageUrl } from '@ajax-tools/rule-engine';
import { groupMatchesPage } from '@ajax-tools/rule-engine';
import { normalizeRule } from '@ajax-tools/rule-engine';
import { executionModeOf } from '@ajax-tools/rule-engine';
import { isRequestSchemeConfigured, requestSchemesOf } from '@ajax-tools/rule-engine';
import { pickStaticMock, pickTransform } from '@ajax-tools/rule-engine';

export type Verification = 'pass' | 'reject' | 'unknown';
export type ResponseResolution = 'append' | 'update' | 'disabled' | 'skip';
/**
 * 追加响应方案时可能遇到的问题。新模型没有自动兜底，也就没有“替换默认响应”这一类冲突；
 * 同条件（含两条都无条件）的方案按顺序只会命中前一条，所以仍要求用户明确处理。
 */
export type ResponseIssue =
  | 'invalid-condition'
  | 'same-conditions'
  | 'shadowed-sample'
  | 'parent-rejects'
  | 'parent-unknown'
  | 'condition-rejects'
  | 'condition-unknown'
  | 'missing-target';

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
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => JSON.stringify(key) + ':' + stableValue(item))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'null';
}

export function conditionSignature(conditions: RuleFilter[], mode: FilterMode = 'all'): string {
  return (
    mode +
    ':' +
    conditions
      .map((condition) =>
        stableValue({ field: condition.field, key: condition.key ?? '', op: condition.op, value: condition.value }),
      )
      .sort()
      .join('|')
  );
}

export function responseSignature(variant: ResponseVariant): string {
  // executionMode 由内容形态决定，不算方案之间的差异；open / name 也不参与“内容是否相同”
  const {
    id: _id,
    name: _name,
    open: _open,
    conditions: _conditions,
    conditionMode: _mode,
    executionMode: _execution,
    ...execution
  } = variant;
  return stableValue(execution);
}

export function capturedSubject(snapshot: CapturedExchangeSnapshot): FilterSubject {
  return {
    url: snapshot.request.url,
    method: snapshot.request.method,
    protocol: snapshot.request.transport ?? snapshot.request.family,
    headers: snapshot.request.headers,
    body: snapshot.request.body.text,
  };
}

export function verifyConditions(
  conditions: RuleFilter[] | undefined,
  mode: FilterMode | undefined,
  snapshot: CapturedExchangeSnapshot,
): Verification {
  if (!conditions?.length) return 'pass';
  const subject = capturedSubject(snapshot);
  const states = conditions.map((condition): Verification => {
    if (condition.field === 'status') return 'unknown';
    if (condition.field === 'body' && ['unavailable', 'truncated'].includes(snapshot.request.body.availability)) {
      return 'unknown';
    }
    if (condition.field === 'header' && snapshot.request.headers === undefined) return 'unknown';
    if (condition.field === 'method' && !snapshot.request.method) return 'unknown';
    return matchesFilter(condition, subject) ? 'pass' : 'reject';
  });
  return mode === 'any'
    ? states.includes('pass')
      ? 'pass'
      : states.includes('unknown')
        ? 'unknown'
        : 'reject'
    : states.includes('reject')
      ? 'reject'
      : states.includes('unknown')
        ? 'unknown'
        : 'pass';
}

export function verifyParent(
  group: AjaxDataListObject,
  rule: DefaultInterfaceObject,
  snapshot?: CapturedExchangeSnapshot,
): Verification {
  if (!snapshot) return 'unknown';
  if (snapshot.pageUrl) {
    if (!groupMatchesPage(group, snapshot.pageUrl) || !matchPageUrl(rule.pageUrlFilter, snapshot.pageUrl)) {
      return 'reject';
    }
  } else if (group.pageUrlFilter || group.filter?.length || rule.pageUrlFilter) return 'unknown';
  const conditions = verifyConditions(rule.filters, rule.filterMode, snapshot);
  if (conditions !== 'pass') return conditions;
  // 父规则带请求改写时，捕获到的可能是改写后的请求：原始请求是否命中条件无法确认
  const requestLane = rule.lanes?.request;
  if (
    requestLane?.enabled &&
    requestSchemesOf(rule).some((scheme) => scheme.enabled !== false && isRequestSchemeConfigured(scheme))
  ) {
    return 'unknown';
  }
  return 'pass';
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
  const result: ResponsePlan = {
    rule,
    issues: [],
    action: 'unresolved',
    parent,
    active: input.rule.open !== false && draft.open !== false && input.rule.lanes?.response.enabled !== false,
  };
  if (input.resolution === 'skip') return { ...result, action: 'skipped' };
  if (
    hasInvalidRegex(draft.conditions) ||
    draft.conditions.some((condition) => !VARIANT_FILTER_FIELDS.includes(condition.field))
  ) {
    result.issues.push('invalid-condition');
  }
  if (input.resolution === 'disabled') {
    draft.open = false;
  }
  if (draft.open) {
    if (parent === 'reject') {
      result.issues.push('parent-rejects');
    }
    if (parent === 'unknown' && !input.acknowledgeUnknown) {
      result.issues.push('parent-unknown');
    }
    if (input.snapshot) {
      const matches = verifyConditions(draft.conditions, draft.conditionMode, input.snapshot);
      if (matches === 'reject') {
        result.issues.push('condition-rejects');
      }
      if (matches === 'unknown' && !input.acknowledgeUnknown) {
        result.issues.push('condition-unknown');
      }
    }
  }
  if (result.issues.length) return result;
  const signature = conditionSignature(draft.conditions, draft.conditionMode);
  const draftStage = executionModeOf(draft);
  // 静态 Mock 在发请求前选择，JS 转换在真实响应后选择；同条件跨阶段不是同一冲突槽位。
  const same = variants.filter(
    (variant) =>
      executionModeOf(variant) === draftStage &&
      conditionSignature(variant.conditions, variant.conditionMode) === signature,
  );
  const duplicate = same.find((variant) => responseSignature(variant) === responseSignature(draft));
  if (duplicate) return { ...result, action: 'duplicate', variantId: duplicate.id };
  // 同条件（含两条都无条件）的启用方案按顺序只会命中前一条：必须明确是更新它，还是停用 / 跳过新方案
  if (same.length && draft.open) {
    if (input.resolution !== 'update') return { ...result, issues: ['same-conditions'] };
    const target = input.updateVariantId
      ? same.find((variant) => variant.id === input.updateVariantId)
      : same.length === 1
        ? same[0]
        : undefined;
    if (!target) return { ...result, issues: ['missing-target'] };
    // 更新捕获内容时保留用户已有的名称、条件、启停状态和列表位置。
    // 捕获导入只拥有响应执行字段，不应覆盖方案的身份与管理设置。
    const replacement: ResponseVariant = {
      ...target,
      responseText: draft.responseText,
      bodyMode: draft.bodyMode,
      language: draft.language,
      executionMode: draft.executionMode,
      responseHeaders: draft.responseHeaders,
      statusCode: draft.statusCode,
      sseKeepOpen: draft.sseKeepOpen,
      streamKind: draft.streamKind,
      binaryKey: draft.binaryKey,
      binaryMeta: draft.binaryMeta,
    };
    draft.id = target.id;
    variants[variants.findIndex((variant) => variant.id === target.id)] = replacement;
  } else {
    // 追加到末尾：不改动、不重排父规则已有的方案
    variants.push(draft);
  }
  // 按引擎同一套选择函数预判：保存后这条样本会不会由新方案处理
  if (draft.open && input.snapshot && rule.lanes?.response.enabled !== false) {
    const status = input.snapshot.response.status;
    if (verifyConditions(draft.conditions, draft.conditionMode, input.snapshot) === 'pass' && status !== undefined) {
      const subject = capturedSubject(input.snapshot);
      const picked =
        executionModeOf(draft) === 'transform'
          ? pickTransform(rule, subject, status)
          : pickStaticMock(rule, subject, input.snapshot.request.transport ?? input.snapshot.request.family);
      if (picked?.id !== draft.id) return { ...result, issues: ['shadowed-sample'] };
    } else if (
      !input.acknowledgeUnknown &&
      variants.some((variant) => variant.id !== draft.id && variant.open !== false && variant.conditions.length)
    ) {
      return { ...result, issues: ['condition-unknown'] };
    }
  }
  return { ...result, action: input.resolution === 'update' ? 'updated' : 'added', variantId: draft.id };
}
