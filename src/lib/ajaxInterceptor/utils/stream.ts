/**
 * 流式协议工具：SSE 帧解析 / WebSocket 帧解析 / 任意 body 归一为文本。
 * 所有传输层（fetch、XHR、EventSource、WebSocket）共用这一份实现，
 * 避免过去每个引擎各写一份解析导致的语义漂移。
 */

export interface SseEvent {
  event: string;
  data: string;
}

/**
 * 按 SSE 协议解析：`event: 名字` + 多行 `data: 内容`，空行分隔事件。
 * 兼容裸行（无字段前缀）作为 data，忽略注释行与 id/retry 字段。
 */
export function parseSseEvents(text: string): SseEvent[] {
  const out: SseEvent[] = [];
  let eventName = 'message';
  const dataLines: string[] = [];
  const flush = () => {
    if (dataLines.length) {
      out.push({ event: eventName, data: dataLines.join('\n') });
      dataLines.length = 0;
    }
    eventName = 'message';
  };
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (line === '') { flush(); continue; }
    if (line.startsWith(':')) continue; // 注释 / keepalive
    const colon = line.indexOf(':');
    const field = (colon === -1 ? line : line.slice(0, colon)).trim();
    const value = (colon === -1 ? '' : line.slice(colon + 1)).trim();
    if (field === 'event') eventName = value || 'message';
    else if (field === 'data') dataLines.push(value);
    else if (field === 'id' || field === 'retry') { /* 协议字段，忽略 */ }
    else dataLines.push(line);
  }
  flush();
  return out;
}

export interface WsFrame {
  /** recv=服务端→客户端（默认）；send=客户端发送后要回的帧 */
  direction: 'recv' | 'send';
  data: string;
}

/** WebSocket mock 帧语法：每行一帧，`<` 开头为下行帧，`>` 开头为“发送后回帧” */
export function parseWsFrames(text: string): WsFrame[] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      if (line.startsWith('<')) return { direction: 'recv' as const, data: line.slice(1).trim() };
      if (line.startsWith('>')) return { direction: 'send' as const, data: line.slice(1).trim() };
      return { direction: 'recv' as const, data: line };
    });
}

/** 判断一段文本是不是流协议帧（是则不能当 JS 函数体执行） */
export function looksLikeStreamText(text: string): boolean {
  const value = String(text ?? '');
  if (/^\s*(data|event|id|retry):/m.test(value)) return true; // SSE
  return /^\s*[<>]\s/m.test(value); // WS 帧
}

/** 任意 body 归一为文本（Blob/ArrayBuffer 同步不可读，退化为占位串） */
export function toText(data: unknown): string {
  if (data == null) return '';
  if (typeof data === 'string') return data;
  if (typeof data === 'number' || typeof data === 'boolean') return String(data);
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    try {
      return new TextDecoder('utf-8').decode(data as ArrayBuffer);
    } catch { return ''; }
  }
  try { return JSON.stringify(data); } catch { return String(data); }
}

/** 是否是二进制 body（Blob / ArrayBuffer / TypedArray）：mock 与响应改写都按原样透传 */
export function isBinaryBody(data: unknown): data is Blob | ArrayBuffer | ArrayBufferView {
  return data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data);
}
