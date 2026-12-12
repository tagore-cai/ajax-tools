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

import type { AjaxDataListObject } from '@ajax-tools/rule-engine';

export interface ExampleItem {
  egTitle?: string;
  egText: string;
  egType?: string;
}

/** 主面板与 uNetwork 面板之间传递的消息类型 */
export interface UpdatePageMessage {
  type: 'ajaxTools_updatePage';
  to: 'mainSettingSidePage';
  ajaxDataList: AjaxDataListObject[];
}

/** 需要实时同步到页面 MAIN world 的 storage 键（唯一来源，勿在别处再写一遍字符串） */
export type PageSyncKey =
  | 'ajaxDataList'
  | 'ajaxToolsSwitchOn'
  | 'ajaxToolsSwitchOnNot200'
  | 'ajaxToolsCaptureOn';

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
