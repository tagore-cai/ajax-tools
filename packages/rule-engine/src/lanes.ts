/**
 * 规则的两个动作分区：请求改写 / 响应处理。
 *
 * 这里只回答与分区有关的事实，不做任何匹配：
 *   - 这条规则是不是当前模型（有没有 lanes）
 *   - 某个方案算不算“已配置”（全空的新行是占位，不参与匹配）
 *   - 这条规则有没有会生效的方案（两个分区都关、或方案全停 = 空规则）
 *
 * 引擎（select.ts）与界面（侧栏、编辑器）共用这一份判定，避免两边对
 * “空方案算不算配置”各有各的理解。
 */
import type {
  AjaxDataListObject,
  DefaultInterfaceObject,
  RequestActions,
  RequestScheme,
  ResponseVariant,
  RuleLanes,
} from './types';
import { executionModeOf } from './kind';

/** 新建两个分区：都启用、都没有方案 */
export function createLanes(): RuleLanes {
  return { request: { enabled: true, schemes: [] }, response: { enabled: true } };
}

/** 是否当前模型的规则。没有 lanes 或分区结构畸形的都按旧结构/无效规则忽略 */
export function isCurrentRule(rule: Partial<DefaultInterfaceObject> | undefined | null): boolean {
  const lanes = rule?.lanes;
  return (
    !!lanes &&
    typeof lanes === 'object' &&
    !!lanes.request &&
    typeof lanes.request === 'object' &&
    !!lanes.response &&
    typeof lanes.response === 'object'
  );
}

export function requestSchemesOf(rule: Partial<DefaultInterfaceObject> | undefined | null): RequestScheme[] {
  const schemes = rule?.lanes?.request?.schemes;
  return Array.isArray(schemes) ? schemes : [];
}

export function responseSchemesOf(rule: Partial<DefaultInterfaceObject> | undefined | null): ResponseVariant[] {
  return Array.isArray(rule?.responses) ? rule.responses : [];
}

const operationName = (operation: { name?: string } | undefined): string => String(operation?.name ?? '').trim();
const fieldPath = (operation: { path?: string } | undefined): string => String(operation?.path ?? '').trim();

/** 请求体动作是否有内容：整段替换 / 原文替换即使正文为空也算（明确替换成空），按字段改要有操作行 */
function hasBodyAction(body: RequestActions['body']): boolean {
  if (!body) return false;
  if (body.mode === 'replace' || body.mode === 'raw') return true;
  return body.mode === 'fields' && !!body.fields?.some((operation) => fieldPath(operation) !== '');
}

/** 进阶脚本模式是否填了任一脚本字段 */
export function hasScriptActions(actions: RequestActions | undefined): boolean {
  const script = actions?.script;
  if (!script) return false;
  return !!(script.url?.trim() || script.method?.trim() || script.headers?.trim() || script.body?.trim());
}

/** 请求动作是否有任何配置；全空 / 无效果的行表示“请求保持原样” */
export function hasRequestActions(actions: RequestActions | undefined): boolean {
  if (!actions) return false;
  if (hasScriptActions(actions)) return true;
  const hasUrl = !!actions.url?.trim();
  return !!(
    hasUrl ||
    actions.method?.trim() ||
    actions.query?.some((operation) => operationName(operation) !== '') ||
    actions.headers?.some((operation) => operationName(operation) !== '') ||
    hasBodyAction(actions.body)
  );
}

export function isRequestSchemeConfigured(scheme: Partial<RequestScheme> | undefined | null): boolean {
  return hasRequestActions(scheme?.actions);
}

/**
 * 响应方案是否有会生效的内容。
 * `bodyMode === 'replace'` 且正文为空是“明确返回空响应”，与“没配置”不同，所以也算已配置。
 */
export function isResponseSchemeConfigured(variant: Partial<ResponseVariant> | undefined | null): boolean {
  if (!variant) return false;
  return !!(
    variant.bodyMode === 'replace' ||
    variant.responseText?.length ||
    variant.binaryKey ||
    variant.statusCode?.trim() ||
    variant.responseHeaders?.trim()
  );
}

/**
 * 规则里有没有“会生效”的方案：分区开着、方案开着、且已配置。
 * 返回 false 的规则视同空规则，不参与父规则选择，也不遮挡后面的规则。
 * 规则总开关不在这里判：关闭的规则由选择器单独跳过，界面仍要能展示它的分区状态。
 */
export function ruleHasActiveScheme(rule: Partial<DefaultInterfaceObject> | undefined | null): boolean {
  if (!isCurrentRule(rule)) return false;
  const lanes = rule!.lanes!;
  if (
    lanes.request.enabled &&
    requestSchemesOf(rule).some((scheme) => scheme.enabled !== false && isRequestSchemeConfigured(scheme))
  ) {
    return true;
  }
  if (
    lanes.response.enabled &&
    responseSchemesOf(rule).some((variant) => variant.open !== false && isResponseSchemeConfigured(variant))
  ) {
    return true;
  }
  return false;
}

export interface LaneSummary {
  request: { total: number; enabled: number; active: boolean; laneEnabled: boolean };
  response: { mocks: number; transforms: number; enabled: number; active: boolean; laneEnabled: boolean };
}

/** 行头摘要用的计数：方案数、启用数、分区是否开着、分区里有没有会生效的方案 */
export function laneSummaryOf(rule: Partial<DefaultInterfaceObject> | undefined | null): LaneSummary {
  const lanes = rule?.lanes;
  const requestSchemes = requestSchemesOf(rule);
  const responseSchemes = responseSchemesOf(rule);
  const requestEnabled = requestSchemes.filter((scheme) => scheme.enabled !== false);
  const responseEnabled = responseSchemes.filter(
    (variant) => variant.open !== false && isResponseSchemeConfigured(variant),
  );
  return {
    request: {
      total: requestSchemes.length,
      enabled: requestEnabled.length,
      active: !!lanes?.request?.enabled && requestEnabled.some((scheme) => isRequestSchemeConfigured(scheme)),
      laneEnabled: !!lanes?.request?.enabled,
    },
    response: {
      mocks: responseEnabled.filter((variant) => executionModeOf(variant) === 'mock').length,
      transforms: responseEnabled.filter((variant) => executionModeOf(variant) === 'transform').length,
      enabled: responseEnabled.length,
      active: !!lanes?.response?.enabled && responseEnabled.length > 0,
      laneEnabled: !!lanes?.response?.enabled,
    },
  };
}

/**
 * 过滤掉旧结构的规则（没有 lanes）。
 * 旧数据不解释、不执行；返回被忽略的条数，供面板做一次性提示。
 */
export function dropLegacyRules(list: AjaxDataListObject[]): { list: AjaxDataListObject[]; dropped: number } {
  let dropped = 0;
  const next = list.map((group) => {
    const before = Array.isArray(group.interfaceList) ? group.interfaceList : [];
    const interfaceList = before.filter((rule) => isCurrentRule(rule));
    if (interfaceList.length === before.length) return group;
    dropped += before.length - interfaceList.length;
    return { ...group, interfaceList };
  });
  return { list: next, dropped };
}
