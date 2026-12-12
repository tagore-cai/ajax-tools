/**
 * 规则类型判定 —— 视图层（徽标、弹窗）与页面引擎（pageScript 匹配）共用这一份。
 *
 * 为什么需要它：引擎过去只认 `streamKind`，弹窗只认 `language`，两边条件不一致时
 * 就会出现「面板显示 SSE、实际按 HTTP 拦截」「选了 json 却仍走流」这类漂移。
 * 现在所有地方都调 `ruleKindOf`，判定只有一处。
 */
import type { DefaultInterfaceObject, ResponseVariant, SchemeExecutionMode } from './types';

export type RuleKind = 'http' | 'sse' | 'ws' | 'binary';

/**
 * 决定类型所需的三个字段。规则与变体用的是同一套命名，
 * 所以判定实现只有一份 —— 两边各写一遍迟早漂移（面板显示 HTTP、引擎按 SSE 拦截）。
 */
export interface KindFields {
  binaryKey?: string;
  streamKind?: 'ws' | 'sse';
  language?: string;
}

/** 类型判定优先级：二进制文件 > 显式 streamKind > 响应语言（兼容手写/导入的旧 JSON） */
function kindOfFields(rule: KindFields | undefined | null): RuleKind {
  if (!rule) return 'http';
  if (rule.binaryKey) return 'binary';
  if (rule.streamKind === 'ws') return 'ws';
  if (rule.streamKind === 'sse') return 'sse';
  if (rule.language === 'binary') return 'binary';
  if (rule.language === 'sse') return 'sse';
  if (rule.language === 'websocket' || rule.language === 'ws') return 'ws';
  return 'http';
}

export function ruleKindOf(rule: Partial<DefaultInterfaceObject> | undefined | null): RuleKind {
  return kindOfFields(rule);
}

/** 变体 → 类型（变体自己的 binaryKey / streamKind / language 覆盖规则级字段） */
export function variantKindOf(variant: Partial<ResponseVariant> | undefined | null): RuleKind {
  return kindOfFields(variant);
}

export function isJavaScriptLanguage(language: string | undefined | null): boolean {
  const value = String(language ?? '').toLowerCase();
  return value === 'javascript' || value === 'js';
}

/**
 * 按内容形态推导执行方式：JavaScript 是真实响应转换器（先发真实请求），
 * 其余（JSON、文本、HTML、SSE、WS、二进制）都是静态 Mock。SSE / WS / 二进制固定为 Mock。
 */
export function executionModeForLanguage(
  language: string | undefined | null,
  fields?: KindFields,
): SchemeExecutionMode {
  const kind = fields ? kindOfFields({ ...fields, language: language ?? '' }) : undefined;
  if (kind && kind !== 'http') return 'mock';
  return isJavaScriptLanguage(language) ? 'transform' : 'mock';
}

/**
 * 方案在运行时按哪种方式执行：只看内容形态。
 * executionMode 是编辑器写入、用于展示与导出的派生字段；若外部 JSON 与内容形态冲突，
 * 不能让同一段 JSON 因标记写错而变成“发网络 / 不发网络”的两种行为。
 */
export function executionModeOf(variant: Partial<ResponseVariant> | undefined | null): SchemeExecutionMode {
  return executionModeForLanguage(variant?.language, variant ?? undefined);
}

export const RULE_KIND_LABEL: Record<RuleKind, string> = {
  http: 'HTTP',
  sse: 'SSE',
  ws: 'WS',
  binary: 'BIN',
};

/** Response 下拉取值 → streamKind。选回 json/html 等即「改回普通 HTTP」，返回 undefined 表示不写该字段 */
export function languageToStreamKind(language: string): 'sse' | 'ws' | undefined {
  if (language === 'sse') return 'sse';
  if (language === 'websocket' || language === 'ws') return 'ws';
  return undefined;
}

/** 规则类型 → 弹窗里 Response 下拉的取值（保证打开弹窗时显示的类型与引擎实际行为一致） */
export function ruleKindToLanguage(kind: RuleKind): string {
  if (kind === 'sse') return 'sse';
  if (kind === 'ws') return 'websocket';
  return 'json';
}
