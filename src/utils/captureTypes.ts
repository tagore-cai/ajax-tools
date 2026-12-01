/** pageScript → content → background → devtools 的捕获事件协议 */

export type CaptureKind = 'http' | 'sse' | 'ws' | 'ws-state';

export interface CaptureEvent {
  type: 'ajaxTools_capture';
  kind: CaptureKind;
  tabHost: string;
  timestamp: number;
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
  /** WS only：帧方向 */
  direction?: 'send' | 'recv' | 'open' | 'close' | 'error';
  /** WS 连接 ID（同一连接帧归组） */
  connectionId?: string;
  /** 来自 mock 连接：页面里有对应的控制句柄，面板可手动发/推帧 */
  mock?: boolean;
}

export function isCaptureEvent(value: unknown): value is CaptureEvent {
  const v = value as CaptureEvent | null;
  return v?.type === 'ajaxTools_capture' && typeof v.kind === 'string' && typeof v.url === 'string';
}
