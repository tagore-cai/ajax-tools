/** 规则列表上的常见编辑：定位、分区补齐、编辑器保存回写（纯函数，不碰 storage）。 */
import type { AjaxDataListObject, DefaultInterfaceObject, RequestScheme, ResponseVariant, RuleLanes } from '../../types';
import { createLanes, defaultVariant, newVariantId, normalizeRule, requestSchemesOf } from '@ajax-tools/rule-engine';
import type { RequestSchemeModalSave } from '../../components/rules/RequestSchemeModal.vue';
import type { VariantEditorSave } from '../../components/modals/VariantEditorModal.vue';

export function findRuleByKey(list: AjaxDataListObject[], ruleKey: string): { group: AjaxDataListObject; item: DefaultInterfaceObject } | undefined {
  for (const group of list) {
    const item = group.interfaceList?.find((rule) => rule.key === ruleKey);
    if (item) return { group, item };
  }
  return undefined;
}

export function findRule(list: AjaxDataListObject[], ruleKey: string): DefaultInterfaceObject | undefined {
  return findRuleByKey(list, ruleKey)?.item;
}

/** 响应分区：读时保证有数组，不生成任何方案 */
export function ensureVariants(rule: DefaultInterfaceObject): ResponseVariant[] {
  return normalizeRule(rule).responses;
}

/** 两个分区：外部导入的规则可能缺字段，读时补上空分区 */
export function ensureLanes(rule: DefaultInterfaceObject): RuleLanes {
  if (!rule.lanes || !rule.lanes.request || !rule.lanes.response) rule.lanes = createLanes();
  if (!Array.isArray(rule.lanes.request.schemes)) rule.lanes.request.schemes = [];
  return rule.lanes;
}

/** 请求方案编辑器保存：新建追加到末尾，编辑只覆盖目标方案 */
export function applyRequestSchemeSave(rule: DefaultInterfaceObject, payload: RequestSchemeModalSave): void {
  const schemes = ensureLanes(rule).request.schemes;
  if (payload.isNew) {
    schemes.push({ ...payload.scheme, id: newVariantId() });
    return;
  }
  const index = schemes.findIndex((scheme) => scheme.id === payload.scheme.id);
  if (index >= 0) schemes[index] = { ...payload.scheme, id: payload.scheme.id };
}

/** 响应方案编辑器保存：新建追加，编辑只写方案自身字段，规则级字段一概不碰 */
export function applyVariantSave(rule: DefaultInterfaceObject, payload: VariantEditorSave): void {
  const variants = ensureVariants(rule);
  if (!payload.variantId) {
    variants.push({
      ...defaultVariant(),
      name: payload.name,
      responseText: payload.responseText,
      bodyMode: payload.bodyMode,
      executionMode: payload.executionMode,
      language: payload.language,
      responseHeaders: payload.responseHeaders,
      statusCode: payload.statusCode,
      sseKeepOpen: payload.sseKeepOpen,
      streamKind: payload.streamKind,
      binaryKey: payload.binaryKey,
      binaryMeta: payload.binaryMeta,
      conditions: payload.conditions,
      conditionMode: payload.conditionMode,
    });
    return;
  }
  const variant = variants.find((item) => item.id === payload.variantId);
  if (!variant) return;
  variant.name = payload.name;
  variant.conditions = payload.conditions;
  variant.conditionMode = payload.conditionMode;
  variant.responseText = payload.responseText;
  variant.language = payload.language;
  variant.responseHeaders = payload.responseHeaders;
  variant.statusCode = payload.statusCode;
  variant.sseKeepOpen = payload.sseKeepOpen;
  variant.streamKind = payload.streamKind;
  variant.binaryKey = payload.binaryKey;
  variant.binaryMeta = payload.binaryMeta;
  // 执行方式由内容形态决定；正文留空时 bodyMode 区分“占位”与“明确返回空响应”
  variant.executionMode = payload.executionMode;
  if (payload.bodyMode) variant.bodyMode = payload.bodyMode;
  else delete variant.bodyMode;
}

/** 请求方案编辑器需要的方案列表（含未配置项） */
export function requestSchemesOfRule(rule: DefaultInterfaceObject): RequestScheme[] {
  return requestSchemesOf(rule);
}
