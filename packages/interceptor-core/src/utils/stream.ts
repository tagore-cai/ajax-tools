/**
 * 流式协议工具：SSE 帧解析 / WebSocket 帧解析 / 任意 body 归一为文本。
 * 所有传输层（fetch、XHR、EventSource、WebSocket）共用这一份实现，
 * 避免过去每个引擎各写一份解析导致的语义漂移。
 */
import { createSseLineDecoder } from './sseParser';

export interface SseEvent {
  event: string;
  data: string;
}

/**
 * 按 SSE 协议解析：`event: 名字` + 多行 `data: 内容`，空行分隔事件。
 * 兼容裸行（无字段前缀）作为 data；忽略注释、id、retry 与未知字段；
 * payload 空白按协议保留（只移除冒号后的一个空格）。与增量 parser 共用行状态机。
 */
export function parseSseEvents(text: string): SseEvent[] {
  const out: SseEvent[] = [];
  const decoder = createSseLineDecoder((event) => out.push(event));
  for (const line of String(text ?? '').split(/\r\n|\r|\n/)) decoder.acceptLine(line);
  decoder.finish();
  return out;
}

export interface WsFrame {
  /** recv=服务端→客户端（默认）；send=客户端发送后要回的帧 */
  direction: 'recv' | 'send';
  data: string;
}

/** WebSocket mock 帧语法：每行一帧，`<` 开头为下行帧，`>` 开头为“发送后回帧”；保留 payload 空白 */
export function parseWsFrames(text: string): WsFrame[] {
  return String(text ?? '')
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => {
      if (line.startsWith('<')) {
        let data = line.slice(1);
        if (data.startsWith(' ')) data = data.slice(1);
        return { direction: 'recv' as const, data };
      }
      if (line.startsWith('>')) {
        let data = line.slice(1);
        if (data.startsWith(' ')) data = data.slice(1);
        return { direction: 'send' as const, data };
      }
      return { direction: 'recv' as const, data: line };
    });
}

/** 判断一段文本是不是流协议帧（是则不能当 JS 函数体执行） */
export function looksLikeStreamText(text: string): boolean {
  const value = String(text ?? '');
  if (/^\s*(data|event|id|retry):/m.test(value)) return true; // SSE
  return /^\s*[<>]\s/m.test(value); // WS 帧
}

/** 任意 body 归一为文本（Blob/ArrayBuffer 同步不可读，退化为空串） */
export function toText(data: unknown): string {
  if (data == null) return '';
  if (typeof Blob !== 'undefined' && data instanceof Blob) return '';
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
