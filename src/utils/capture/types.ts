/** pageScript → content → background → devtools 的捕获事件协议 */

export type CaptureKind = 'http' | 'sse' | 'ws' | 'ws-state' | 'rule';

export interface CaptureEvent {
  type: 'ajaxTools_capture';
  kind: CaptureKind;
  tabHost: string;
  timestamp: number;
  pageUrl?: string;
  url: string;
  /** HTTP only */
  method?: string;
  status?: number;
  mime?: string;
  /** HTTP only：发起方（fetch / xhr），面板 Type 列用它；devtools 记录里对应 _resourceType */
  transport?: 'fetch' | 'xhr';
  /** 响应体文本，或 base64（isBase64=true） */
  body?: string;
  isBase64?: boolean;
  durationMs?: number;
  /** SSE only */
  eventName?: string;
  sseState?: 'connecting' | 'open' | 'closed' | 'error';
  /** WS only：帧方向 */
  direction?: 'send' | 'recv' | 'open' | 'close' | 'error';
  /** WS 连接 ID（同一连接帧归组） */
  connectionId?: string;
  /**
   * 来自规则引擎的 mock：流连接时页面里有对应的控制句柄，面板可手动发/推帧；
   * HTTP 时表示这条响应没有经过真实网络（状态列显示 Mock 标记）。
   */
  mock?: boolean;
  /** rule only：哪个父规则、哪个方案、哪个阶段执行失败，以及失败后的处理结果 */
  ruleKey?: string;
  schemeId?: string;
  phase?: 'request' | 'mock' | 'transform';
  outcome?: 'rolled-back' | 'skipped';
  message?: string;
}

export function isCaptureEvent(value: unknown): value is CaptureEvent {
  const v = value as CaptureEvent | null;
  return v?.type === 'ajaxTools_capture' && typeof v.kind === 'string' && typeof v.url === 'string';
}

/**
 * background 用 webRequest 观测到的一次请求。
 *
 * 为什么不复用 devtools 记录：面板不在 DevTools 上下文时拿不到 devtools API，
 * 而 webRequest 在 MV3 里仍可观察（只是不能阻塞），且带精确时间戳、请求头、状态码、IP。
 * 响应体它拿不到 —— body 仍由页面 hook 上报，两者按 URL + method + 时间窗关联。
 */
export interface NetObservedRecord {
  requestId: string;
  url: string;
  method: string;
  /** webRequest 资源类型（xmlhttprequest 等） */
  type: string;
  /** 起始时间（ms epoch） */
  startAt: number;
  endAt?: number;
  status?: number;
  ip?: string;
  fromCache?: boolean;
  error?: string;
  requestHeaders?: [string, string][];
  responseHeaders?: [string, string][];
  /** 请求体（form / raw 转成文本），devtools 记录的 postData 对应物 */
  requestBody?: string;
  /** 请求体 mime */
  requestBodyMime?: string;
}
