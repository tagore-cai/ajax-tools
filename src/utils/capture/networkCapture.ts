/**
 * 页面侧网络捕获（MAIN world）：补充 devtools.network API 的能力盲区。
 *
 * - HTTP fetch/XHR：由 captureInterceptor 在 mock 改写前拿原始响应（含二进制 base64）
 * - EventSource / WebSocket：由 ajaxInterceptor 内置的流引擎回调 onStreamEvent 上报
 *
 * 所有事件通过 window.postMessage 发给 content script，再经 background 转发 devtools 面板。
 */
import type { CaptureEvent } from './types';
import {
  bytesToBase64,
  createSseParser,
  encodeBody,
  encodeBodyAsync,
  headerValue,
  isEventStreamMime,
  parseSseEvents,
  type AjaxRequest,
  type AjaxResponse,
  type Interceptor,
} from '@ajax-tools/interceptor-core';

let enabled = false;
let tabHost = '';
const captureDocumentId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
let captureSession = 0;
const activeSseReaders = new Set<ReadableStreamDefaultReader<Uint8Array>>();

const currentPageUrl = (): string | undefined => (typeof location === 'undefined' ? undefined : location.href);

export function captureConnectionId(connectionId: string): string {
  return `${captureDocumentId}:${connectionId}`;
}

export function emit(partial: Omit<CaptureEvent, 'type' | 'tabHost' | 'timestamp'>): void {
  if (!enabled) return;
  const event: CaptureEvent = {
    type: 'ajaxTools_capture',
    tabHost,
    timestamp: Date.now(),
    pageUrl: currentPageUrl(),
    ...partial,
    ...(partial.connectionId ? { connectionId: captureConnectionId(partial.connectionId) } : {}),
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
 * 流式 SSE 捕获（fetch + text/event-stream，或缺失响应 MIME 但请求明确协商 SSE）。
 *
 * fetch 引擎对这类响应不做缓冲（读了会一直挂起），因此它既不进改写链、也不会产生
 * captureInterceptor 的 response 事件；而 devtools 又按 content-type 把它排除在 HTTP 外。
 * 结果就是「LLM 流式接口」这类最常见的 SSE 在面板里彻底消失。
 * 这里 clone 一份响应体边读边解析，每帧上报一次，页面自己的 body 不受影响。
 */
/** fetch 流式 SSE 的连接序号：一次请求 = 一条流，帧之间靠它归组 */
let sseStreamSeq = 0;

export function captureStreamingSse(response: Response, url: string, identifiedByRequest = false): void {
  if (!enabled) return;
  const mime = String(response.headers.get('content-type') ?? '').toLowerCase();
  if (!identifiedByRequest && !isEventStreamMime(mime)) return;

  const connectionId = `sse-fetch-${++sseStreamSeq}`;
  const session = captureSession;
  const emitSse = (partial: Partial<CaptureEvent>) => {
    if (session === captureSession) {
      emit({ kind: 'sse', url, connectionId, ...partial });
    }
  };
  emitSse({ sseState: 'open' });

  let stream: ReadableStream<Uint8Array> | null = null;
  try {
    stream = response.clone().body;
  } catch {
    emitSse({ sseState: 'error' });
    return;
  }
  if (!stream) {
    emitSse({ sseState: 'closed' });
    return;
  }

  const reader = stream.getReader();
  activeSseReaders.add(reader);
  const decoder = new TextDecoder();
  const parser = createSseParser((frame) => {
    emitSse({ eventName: frame.event, body: frame.data });
  });

  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.push(decoder.decode());
      emitSse({ sseState: 'closed' });
    } catch {
      emitSse({ sseState: 'error' });
    } finally {
      activeSseReaders.delete(reader);
      reader.releaseLock();
    }
  })();
}

/** 捕获 HTTP 响应的拦截器：priority 高于 rulesInterceptor，先执行拿原始响应 */
export const captureInterceptor: Interceptor = {
  id: 'ajax-tools-capture',
  priority: 100,
  request(request: AjaxRequest): AjaxRequest {
    if (!enabled) return request;
    request.meta = { ...(request.meta ?? {}), pageUrl: currentPageUrl() };
    return request;
  },
  response(response: AjaxResponse): AjaxResponse {
    if (!enabled) return response;
    const origin = response.meta?.request as AjaxRequest | undefined;
    // Mock 响应在请求拦截器里已经由 reportMockToCapture 上报；XHR Mock 也会进入响应链，避免重复
    if (origin?.mock) return response;
    const mime = String(headerValue(response.headers, 'content-type') ?? '').toLowerCase();
    const url = response.url || origin?.url || '';
    // XHR streaming capture already emitted this response through the SSE path.
    // Do not emit a second generic HTTP row, even if MIME lookup differs by case.
    if (response.meta?.sseCaptured) return response;
    // fetch/XHR 实现的 SSE（如 POST 流式）：pageScript 捕获 emit 到 SSE tab，不依赖 devtools API
    if (isEventStreamMime(mime)) {
      emitSseEvents(url, typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? ''));
      return response;
    }
    const transport = (origin?.meta as { transport?: string } | undefined)?.transport;
    const metadata = {
      kind: 'http',
      url,
      method: origin?.method,
      status: Number(response.status),
      mime,
      // 没有 devtools 记录时，面板靠它填 Type 列
      transport: transport === 'xhr' ? 'xhr' : transport === 'fetch' ? 'fetch' : undefined,
      pageUrl: (origin?.meta as { pageUrl?: string } | undefined)?.pageUrl,
    } as const;
    const session = captureSession;
    const send = (encoded: { body?: string; isBase64?: boolean }) => {
      if (session === captureSession) {
        emit({ ...metadata, ...encoded });
      }
    };
    const original = response.originalResponse;
    const binaryMime =
      !!mime &&
      !/^(text\/|application\/(?:[^;]*json|[^;]*xml|[^;]*javascript|x-www-form-urlencoded|graphql)(?:;|$))/i.test(mime);
    if (original instanceof Response && binaryMime) {
      try {
        void original
          .clone()
          .arrayBuffer()
          .then((data) => send({ body: bytesToBase64(data), isBase64: true }))
          .catch(() => send({}));
      } catch {
        send({});
      }
      return response;
    }
    if (
      transport === 'xhr' &&
      binaryMime &&
      response.meta?.responseType !== 'blob' &&
      response.meta?.responseType !== 'arraybuffer'
    ) {
      send({});
      return response;
    }
    const raw =
      response.meta?.responseType === 'blob' || response.meta?.responseType === 'arraybuffer'
        ? (original as XMLHttpRequest | undefined)?.response
        : response.data;
    if (raw instanceof Blob) {
      void encodeBodyAsync(raw).then((encoded) => send(encoded.isBase64 ? encoded : {}));
    } else {
      send(encodeBody(raw));
    }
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
  captureSession += 1;
  for (const reader of activeSseReaders) void reader.cancel().catch(() => {});
  activeSseReaders.clear();
}
