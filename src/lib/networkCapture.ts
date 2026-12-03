/**
 * 页面侧网络捕获（MAIN world）：补充 devtools.network API 的能力盲区。
 *
 * - HTTP fetch/XHR：由 captureInterceptor 在 mock 改写前拿原始响应（含二进制 base64）
 * - EventSource / WebSocket：由 ajaxInterceptor 内置的流引擎回调 onStreamEvent 上报
 *
 * 所有事件通过 window.postMessage 发给 content script，再经 background 转发 devtools 面板。
 */
import type { CaptureEvent } from '../utils/capture/types';
import type { AjaxRequest, AjaxResponse, Interceptor } from './ajaxInterceptor/types';
import { parseSseEvents } from './ajaxInterceptor/utils/stream';
import { encodeBody } from './ajaxInterceptor/utils/encoding';

let enabled = false;
let tabHost = '';

export function emit(partial: Omit<CaptureEvent, 'type' | 'tabHost' | 'timestamp'>): void {
  if (!enabled) return;
  const event: CaptureEvent = {
    type: 'ajaxTools_capture',
    tabHost,
    timestamp: Date.now(),
    ...partial,
  };
  window.postMessage(event, '*');
}

/** 非流式 SSE 的连接序号：与流式路径分开计数，避免同一次请求的两条链路撞号 */
let sseBufferedSeq = 0;

/**
 * SSE 文本 → 按帧 emit 到 SSE tab（解析复用库内唯一实现，避免第三份 SSE 解析漂移）。
 *
 * connectionId 必须给：分组键是「URL::connectionId」，缺了它会退化成纯 URL，
 * 和流式路径（有 id）分成两组，界面上表现为同一接口忽而一行忽而两行。
 */
function emitSseEvents(url: string, text: string): void {
  const frames = parseSseEvents(text);
  if (!frames.length) return;
  const connectionId = `sse-buffered-${++sseBufferedSeq}`;
  for (const frame of frames) {
    emit({ kind: 'sse', url, connectionId, eventName: frame.event, body: frame.data });
  }
}

/**
 * 流式 SSE 捕获（fetch + text/event-stream）。
 *
 * fetch 引擎对这类响应不做缓冲（读了会一直挂起），因此它既不进改写链、也不会产生
 * captureInterceptor 的 response 事件；而 devtools 又按 content-type 把它排除在 HTTP 外。
 * 结果就是「LLM 流式接口」这类最常见的 SSE 在面板里彻底消失。
 * 这里 clone 一份响应体边读边解析，每帧上报一次，页面自己的 body 不受影响。
 */
/** fetch 流式 SSE 的连接序号：一次请求 = 一条流，帧之间靠它归组 */
let sseStreamSeq = 0;

export function captureStreamingSse(response: Response, url: string): void {
  if (!enabled) return;
  const mime = String(response.headers.get('content-type') ?? '').toLowerCase();
  if (!mime.includes('text/event-stream')) return;

  let stream: ReadableStream<Uint8Array> | null = null;
  try { stream = response.clone().body; } catch { stream = null; } // body 已被消费 / 不可克隆
  if (!stream) return;

  const connectionId = `sse-fetch-${++sseStreamSeq}`;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushBlock = (block: string): void => {
    for (const frame of parseSseEvents(block)) {
      emit({ kind: 'sse', url, connectionId, eventName: frame.event, body: frame.data });
    }
  };

  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // 先拼接再统一换行：如果对每个 chunk 单独 replace，
        // \r 落在 chunk 末尾、\n 落在下一个 chunk 开头时会漏替换，
        // 导致 \n\n 边界找不到，整帧被推迟（顺序错乱 / 丢帧）。
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        let index = buffer.indexOf('\n\n');
        while (index >= 0) {
          flushBlock(buffer.slice(0, index));
          buffer = buffer.slice(index + 2);
          index = buffer.indexOf('\n\n');
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) flushBlock(buffer);
    } catch { /* 页面取消 / 连接中断：已上报的帧保留 */ }
  })();
}

/** 捕获 HTTP 响应的拦截器：priority 高于 rulesInterceptor，先执行拿原始响应 */
export const captureInterceptor: Interceptor = {
  id: 'ajax-tools-capture',
  priority: 100,
  response(response: AjaxResponse): AjaxResponse {
    if (!enabled) return response;
    const origin = response.meta?.request as AjaxRequest | undefined;
    const mime = String(response.headers?.['content-type'] ?? response.headers?.['Content-Type'] ?? '');
    const url = response.url || origin?.url || '';
    // fetch/XHR 实现的 SSE（如 POST 流式）：pageScript 捕获 emit 到 SSE tab，不依赖 devtools API
    if (mime.includes('text/event-stream')) {
      emitSseEvents(url, typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? ''));
      return response;
    }
    const encoded = encodeBody(response.data);
    const transport = (origin?.meta as { transport?: string } | undefined)?.transport;
    emit({
      kind: 'http',
      url,
      method: origin?.method,
      status: Number(response.status),
      mime,
      // 没有 devtools 记录时，面板靠它填 Type 列
      transport: transport === 'xhr' ? 'xhr' : transport === 'fetch' ? 'fetch' : undefined,
      body: encoded.body,
      isBase64: encoded.isBase64,
    });
    return response;
  },
};

/**
 * SSE / WebSocket 的包装与拦截已内置到 ajaxInterceptor（EventSource/WebSocket 引擎），
 * 与 fetch/XHR 共用同一条 request 拦截链，这里只保留 HTTP fetch/XHR 的捕获。
 */

/** 启动捕获：设置 host（SSE/WS 事件由 ajaxInterceptor 的 onStreamEvent 上报） */
export function startNetworkCapture(host: string): void {
  tabHost = host;
  enabled = true;
}

export function stopNetworkCapture(): void {
  enabled = false;
}
