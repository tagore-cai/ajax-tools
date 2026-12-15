/**
 * 应用侧类型：规则模型从 @ajax-tools/rule-engine 重新导出，
 * 这里只保留面板消息、示例、执行失败等运行期类型。
 */
export type {
  FilterField,
  FilterOp,
  FilterMode,
  RuleFilter,
  BinaryMetaInfo,
  ResponseVariant,
  SchemeExecutionMode,
  QueryOperation,
  HeaderOperation,
  BodyFieldOperation,
  RequestBodyMode,
  RequestBodyAction,
  RequestScriptActions,
  RequestActions,
  RequestScheme,
  RuleLanes,
  DefaultInterfaceObject,
  AjaxDataListObject,
} from '@ajax-tools/rule-engine';

import type {
  AjaxDataListObject,
  BinaryMetaInfo,
  FilterMode,
  RequestScheme,
  ResponseVariant,
  RuleFilter,
  SchemeExecutionMode,
} from '@ajax-tools/rule-engine';

export interface ExampleItem {
  egTitle?: string;
  egText: string;
  egType?: string;
}

/** 响应方案编辑器提交的字段（新建与编辑共用） */
export interface VariantEditorSave {
  /** 规则稳定标识（用 key 定位，避免列表变化后数字下标失效） */
  ruleKey: string;
  /** 空 = 新建一个响应方案 */
  variantId: string;
  /** 编辑时打开的原始方案快照，用于并发编辑的三方合并；新建时不传。 */
  baseVariant?: Partial<ResponseVariant>;
  responseText: string;
  language: string;
  responseHeaders: string;
  statusCode: string;
  sseKeepOpen: boolean;
  streamKind?: 'ws' | 'sse';
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  /** 方案的筛选条件（与规则级 filters 是两套，互不影响） */
  conditions: RuleFilter[];
  conditionMode: FilterMode;
  name: string;
  /** 由内容形态写明的执行方式：mock = 静态内容，transform = JavaScript */
  executionMode: SchemeExecutionMode;
  /** 正文为空时：replace = 明确返回空响应；undefined = 占位，不参与匹配 */
  bodyMode?: 'replace' | 'passthrough';
}

/** 请求改写方案编辑器的提交结果 */
export interface RequestSchemeModalSave {
  ruleKey: string;
  scheme: RequestScheme;
  /** true = 往请求分区追加一个新方案 */
  isNew: boolean;
}

/** 主面板与 uNetwork 面板之间传递的消息类型 */
export interface UpdatePageMessage {
  type: 'ajaxTools_updatePage';
  to: 'mainSettingSidePage';
  ajaxDataList: AjaxDataListObject[];
}

/** 需要实时同步到页面 MAIN world 的 storage 键（唯一来源，勿在别处再写一遍字符串） */
export type PageSyncKey = 'ajaxDataList' | 'ajaxToolsSwitchOn' | 'ajaxToolsSwitchOnNot200' | 'ajaxToolsCaptureOn';

/** 发往页面 MAIN world 脚本的消息 */
export interface PageScriptMessage {
  type: 'ajaxTools';
  to: 'pageScript';
  key: PageSyncKey;
  value: unknown;
}

/** 规则的三个执行阶段：请求改写 / 静态 Mock / JS 真实响应转换 */
export type RulePhase = 'request' | 'mock' | 'transform';

/**
 * 全局阶段视图：侧栏聚焦展示哪个阶段（纯 UI 设置，不影响引擎执行与规则数据）。
 * - both：请求改写 / 响应处理都展示（默认，保持原有布局）
 * - request：只展示请求改写（联调阶段）
 * - response：只展示响应处理（开发阶段）
 */
export type LaneView = 'both' | 'request' | 'response';

/**
 * 一次规则执行失败：pageScript → content（节流合并）→ background（按规则汇总）→ 面板规则行。
 * 失败不会打断请求（已回滚为原始请求 / 响应，或跳过了该方案），所以走旁路异步上报。
 */
export interface RuleFailure {
  ruleKey: string;
  schemeId?: string;
  phase: RulePhase;
  /** rolled-back = 已回滚为原始请求 / 响应；skipped = 跳过该方案继续 */
  outcome: 'rolled-back' | 'skipped';
  message: string;
  url: string;
  at: number;
}

/** 同一规则连续失败时合并成一条：保留最后一次的现场，累加次数 */
export interface RuleFailureRecord extends RuleFailure {
  count: number;
}
