/**
 * 规则引擎公开入口。
 *
 * 这里**显式列出**对外 API：新增导出需要是有意为之，避免把内部辅助函数
 * 因为 `export *` 意外变成别人依赖的稳定接口。
 */

/* ---------- 模型类型 ---------- */
export type {
  FilterField,
  FilterOp,
  FilterMode,
  RuleFilter,
  RuleCondition,
  BinaryMetaInfo,
  ResponseVariant,
  ResponseScheme,
  SchemeExecutionMode,
  QueryOperation,
  HeaderOperation,
  BodyFieldOperation,
  RequestBodyMode,
  RequestBodyAction,
  RequestScriptActions,
  RequestActions,
  RequestScheme,
  RequestRewriteScheme,
  RuleLanes,
  DefaultInterfaceObject,
  Rule,
  AjaxDataListObject,
  RuleGroup,
} from './types';

/* ---------- 默认值与常量 ---------- */
export { defaultInterface, defaultRequestScheme, defaultAjaxDataList, HTTP_METHOD_MAP, COLOR_MAP } from './constants';

/* ---------- 两分区 ---------- */
export {
  createLanes,
  isCurrentRule,
  requestSchemesOf,
  responseSchemesOf,
  hasScriptActions,
  hasRequestActions,
  isRequestSchemeConfigured,
  isResponseSchemeConfigured,
  ruleHasActiveScheme,
  laneSummaryOf,
  dropLegacyRules,
} from './lanes';
export type { LaneSummary } from './lanes';

/* ---------- 类型与执行阶段 ---------- */
export {
  ruleKindOf,
  variantKindOf,
  isJavaScriptLanguage,
  executionModeForLanguage,
  executionModeOf,
  RULE_KIND_LABEL,
  languageToStreamKind,
  ruleKindToLanguage,
} from './kind';
export type { RuleKind, KindFields } from './kind';

/* ---------- URL / 页面 / 条件匹配 ---------- */
export { testRegExp, strToRegExp, matchRuleUrl, matchPageUrl, isValidRegex } from './match';
export {
  FILTER_FIELDS,
  VARIANT_FILTER_FIELDS,
  PAGE_FILTER_FIELDS,
  KEYED_FIELDS,
  VALUELESS_OPS,
  FILTER_OPS,
  parsePath,
  getByPath,
  normalizeBody,
  queryOf,
  headerOf,
  valueOfFilter,
  matchesFilter,
  matchFilters,
  splitFilters,
  hasInvalidRegex,
} from './filter';
export type { FilterSubject } from './filter';
export { sanitizePageFilters, groupMatchesPage, unmatchedGroupCount } from './groupScope';
export { isValidStatusCode, parseStatusCode, statusCodeState } from './status';
export type { StatusCodeState } from './status';

/* ---------- 方案、请求动作 ---------- */
export {
  newVariantId,
  defaultVariant,
  normalizeRule,
  normalizeRules,
  hasVariantContent,
  binaryKeysOf,
} from './variant';
export {
  RESTRICTED_REQUEST_HEADER,
  isRestrictedRequestHeader,
  applyRequestActions,
  validateRequestActions,
  requestActionCounts,
  createRequestActions,
  RequestActionError,
} from './requestActions';
export type {
  EffectiveRequestInput,
  RequestChange,
  RequestActionResult,
  RequestActionIssueCode,
  RequestActionIssue,
} from './requestActions';

/* ---------- 父规则选择 ---------- */
export {
  parentFilters,
  parentFiltersPass,
  ruleMatchesRequest,
  parentMatches,
  selectParent,
  pickRequestScheme,
  mockCompatibleWithTransport,
  pickStaticMock,
  pickTransform,
} from './select';
export type { RuleCandidate, RuleMatchContext } from './select';

/* ---------- 捕获样本推演 ---------- */
export { subjectOfSample, listParentCandidates, simulate, coveringMockOf } from './simulate';
export type {
  SampleRequest,
  SchemeDraft,
  SimulationInput,
  SimulationWarning,
  Simulation,
  ParentCandidate,
} from './simulate';
