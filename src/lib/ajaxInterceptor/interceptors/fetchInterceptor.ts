/**
 * Fetch 拦截引擎。
 *
 * 只做三件事：构造 AjaxRequest → 交给拦截链 → 把改动写回 fetch 入参 / 响应。
 * 任何业务规则（URL 匹配、改 body、声明 mock）都不在这里，由拦截器负责。
 */

import type {
  AjaxRequest,
  AjaxResponse,
  MockResponse,
  InterceptorChain,
  StreamResponseInfo,
} from '../types';
import { formatHeaders, parseUrlParams } from '../utils';
import { isBinaryBody, toText } from '../utils/stream';
import { readRequestBody } from '../utils/requestBody';
import { acceptsEventStream, headerValue, isEventStreamMime } from '../../../utils/capture/classify';

interface FetchInterceptorState {
  originalFetch: typeof fetch;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 读取响应流文本（fetch body 只能读一次，这里读 clone） */
async function readBody(response: Response): Promise<string> {
  const decoder = createDecoder(response.headers.get('content-type'));
  const reader = response.body?.getReader();
  if (!reader) return '';
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

/**
 * 按响应头的 charset 解码。
 * 之前固定用 UTF-8：charset=gbk / big5 的接口会被解成乱码（真实站点仍大量存在），
 * 而且乱码后再回写会让页面拿到永久损坏的文本。
 */
function createDecoder(contentType: string | null): TextDecoder {
  const match = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType ?? '');
  const charset = match?.[1];
  if (charset) {
    try { return new TextDecoder(charset); } catch { /* 未知编码退回 UTF-8 */ }
  }
  return new TextDecoder('utf-8');
}

/**
 * 流式响应（SSE / NDJSON）：读完整 body 会永远等不到结束 → 页面一直 loading。
 * 这类响应不做缓冲改写，原样返回给页面。
 */
function isStreamingResponse(response: Response, requestHeaders: Record<string, string>): boolean {
  const contentType = String(response.headers.get('content-type') ?? '');
  const normalizedType = contentType.toLowerCase();
  const missingMimeSse = !contentType.trim() && acceptsEventStream(headerValue(requestHeaders, 'accept'));
  return isEventStreamMime(contentType) || missingMimeSse
    || normalizedType.includes('application/x-ndjson')
    || normalizedType.includes('application/stream+json');
}

function makeFetchResponse(body: BodyInit | null, status: number, statusText: string, headers: HeadersInit, url?: string): Response {
  const response = new Response(body, { status, statusText, headers });
  return new Proxy(response, {
    get(target, name) {
      if (name === 'url' && url !== undefined) return url;
      if (name === 'clone') return () => makeFetchResponse(target.clone().body, status, statusText, target.headers, url);
      const value = (target as unknown as Record<string, unknown>)[name as string];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** 由 mock 声明构造 Response：不发真实请求，可选保持长连接 */
function createMockResponse(mock: MockResponse, url: string, init?: RequestInit, method?: string): Response {
  const status = mock.status ?? 200;
  const binary = isBinaryBody(mock.data);
  const headers = new Headers(mock.headers ?? {});
  if (!headers.has('content-type')) {
    headers.set('content-type', mock.kind === 'sse'
      ? 'text/event-stream; charset=utf-8'
      : binary && mock.data instanceof Blob && mock.data.type
        ? mock.data.type
        : binary
          ? 'application/octet-stream'
          : 'text/plain; charset=utf-8');
  }
  const noBody = method === 'HEAD' || [204, 205, 304].includes(status);

  let body: BodyInit | null = null;
  if (!noBody) {
    if (binary) {
      // 二进制直接作为 Response body（Blob/ArrayBuffer 原样透传，不走文本编解码）
      body = mock.data as BodyInit;
    } else {
      const text = toText(mock.data);
      const encoder = new TextEncoder();
      body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (text) {
            try { controller.enqueue(encoder.encode(text)); } catch { /* 已关闭 */ }
          }
          if (mock.keepOpen === true) {
            // 保持连接：只有页面 abort 时才关闭，模拟真实长连接
            const close = () => { try { controller.close(); } catch { /* 已关闭 */ } };
            init?.signal?.addEventListener('abort', close, { once: true });
          } else {
            try { controller.close(); } catch { /* 已关闭 */ }
          }
        },
      });
    }
  }

  return makeFetchResponse(body, status, mock.statusText ?? 'OK', headers, url);
}

/**
 * 把「原 Request + 拦截器的改写」重建为发送用的 Request。
 *
 * 两个坑都在这一个函数里堵住：
 * 1. 只传 `{ ...init }`：init 为空时 body / credentials 全丢；
 * 2. 直接把 Request 当 init 传：它的 body 是 ReadableStream，浏览器要求 duplex:'half'，请求直接失败。
 * body 用 arrayBuffer 搬运（text() 会把二进制 body 按 UTF-8 解成乱码）。
 */
async function rebuildRequest(source: Request, url: string, init: RequestInit): Promise<Request> {
  const method = String(init.method ?? source.method).toUpperCase();
  let body = init.body as BodyInit | undefined;
  if (body === undefined && !['GET', 'HEAD'].includes(method)) {
    try {
      const buffer = await source.clone().arrayBuffer();
      if (buffer.byteLength) body = buffer;
    } catch { /* 流式 / 已消费的 body 无法克隆，只能放弃 body */ }
  }
  return new Request(url, {
    method,
    headers: init.headers ?? source.headers,
    body,
    credentials: source.credentials,
    mode: source.mode === 'navigate' ? 'same-origin' : source.mode,
    cache: source.cache,
    redirect: source.redirect,
    referrer: source.referrer,
    referrerPolicy: source.referrerPolicy,
    integrity: source.integrity,
    keepalive: source.keepalive,
    signal: init.signal ?? source.signal,
  });
}

export class FetchInterceptor {
  private state: FetchInterceptorState | null = null;

  constructor(
    private chain: InterceptorChain,
    /** 流式响应上报：引擎不缓冲这类响应，但要告诉宿主它存在（捕获面板靠它） */
    private onStreamResponse?: (info: StreamResponseInfo) => void,
  ) {}

  start(): void {
    if (this.state) return;
    const originalFetch = window.fetch.bind(window);
    const { chain, onStreamResponse } = this;
    this.state = { originalFetch: window.fetch };

    window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const requestUrl = input instanceof Request ? new Request(input, init) : input;
      const url = requestUrl instanceof Request ? requestUrl.url : new URL(String(requestUrl), document.baseURI).href;
      const method = String(
        init?.method ?? (requestUrl instanceof Request ? requestUrl.method : 'GET'),
      ).toUpperCase();

      let requestBody: unknown = init?.body;
      if (requestUrl instanceof Request && !['GET', 'HEAD'].includes(method)) {
        requestBody = await readRequestBody(requestUrl);
      }
      const request: AjaxRequest = {
        url,
        method,
        headers: formatHeaders(init?.headers ?? (requestUrl instanceof Request ? requestUrl.headers : undefined)),
        params: parseUrlParams(url),
        body: requestBody,
        originalRequest: requestUrl,
        meta: { transport: 'fetch', bodyUnavailable: requestUrl instanceof Request && requestUrl.body !== null && requestBody === undefined },
      };

      const processed = chain.request(request);

      // 声明式 mock：拦截器已给出完整响应，不发真实请求
      if (processed.mock) {
        const signal = init?.signal ?? (requestUrl instanceof Request ? requestUrl.signal : undefined);
        if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
        if (processed.mock.delay) await sleep(processed.mock.delay);
        if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
        return createMockResponse(processed.mock, processed.url || url, { ...init, signal }, processed.method || method);
      }

      // 把拦截器的修改写回 fetch 入参
      const nextInit: RequestInit = requestUrl instanceof Request ? {} : { ...(init ?? {}) };
      if (processed.method && processed.method !== method) nextInit.method = processed.method;
      if (processed.headers) nextInit.headers = processed.headers;
      if (processed.body !== undefined && processed.body !== requestBody) nextInit.body = processed.body as BodyInit;
      let nextInput: RequestInfo | URL = requestUrl;
      if (requestUrl instanceof Request) {
        const headersChanged = JSON.stringify(formatHeaders(requestUrl.headers)) !== JSON.stringify(processed.headers);
        const methodChanged = processed.method !== requestUrl.method;
        const bodyChanged = processed.body !== undefined && processed.body !== requestBody;
        if (processed.url !== url || methodChanged || headersChanged || bodyChanged) {
          if (methodChanged) nextInit.method = processed.method;
          if (headersChanged) nextInit.headers = processed.headers;
          // Request 入参：必须自己搬 method/headers/body/credentials，
          // 只传 { ...init } 会让 POST body 凭空消失；而把 Request 直接当 init 传，
          // 它的 body 是 ReadableStream，浏览器会要求 duplex:'half' 并直接失败。
          nextInput = await rebuildRequest(requestUrl, processed.url, nextInit);
        }
      } else if (processed.url && processed.url !== url) {
        nextInput = processed.url;
      }

      let response: Response;
      try {
        // 已经成为 Request 的入参：所有信息都在实例上，再传 init 会因 body 重复而抛错
        response = await originalFetch(nextInput, nextInput instanceof Request ? {} : nextInit);
      } catch (error) {
        chain.error?.(error);
        throw error;
      }

      // opaque / opaqueredirect（mode:'no-cors' 或重定向被隐藏）：body 不可读、status 恒为 0，
      // 任何改写都会把 status 0 变成 200 并伪造出可读 body，破坏同源隔离语义 —— 原样放行
      if (response.type === 'opaque' || response.type === 'opaqueredirect' || response.status === 0) {
        return response;
      }

      // SSE / 流式响应不能被缓冲，直接透传，避免 readBody 永远挂起。
      // 但必须告知宿主，否则这类请求既进不了「改写链」（不缓冲），
      // 也会被 U-Network 从 HTTP 列表排除 —— 面板里彻底查无此请求。
      if (isStreamingResponse(response, processed.headers ?? request.headers)) {
        const responseContentType = response.headers.get('content-type') ?? '';
        const isSse = isEventStreamMime(responseContentType)
          || !responseContentType.trim() && acceptsEventStream(headerValue(processed.headers ?? request.headers, 'accept'));
        try {
          onStreamResponse?.({
            url: response.url || url,
            method,
            status: response.status,
            headers: formatHeaders(response.headers),
            isSse,
            response,
          });
        } catch (error) {
          console.error('[ajaxInterceptor] 流式响应上报失败:', error);
        }
        return response;
      }

      const originalText = await readBody(response.clone());
      const ajaxResponse: AjaxResponse = {
        url: response.url,
        status: response.status,
        statusText: response.statusText,
        headers: formatHeaders(response.headers),
        data: originalText,
        originalResponse: response,
        meta: { request: processed },
      };

      const processedResponse = chain.response(ajaxResponse);

      const dataChanged = processedResponse.data !== ajaxResponse.data || processedResponse.meta?.bodyReplaced === true;
      const statusChanged = processedResponse.status !== ajaxResponse.status;
      const statusTextChanged = processedResponse.statusText !== ajaxResponse.statusText;
      const headersChanged = JSON.stringify(processedResponse.headers) !== JSON.stringify(ajaxResponse.headers);
      if (!dataChanged && !statusChanged && !statusTextChanged && !headersChanged) {
        // 数据未改：返回原始 response（body 未消费），保留 url/type 等全部属性
        return response;
      }

      const status = processedResponse.status;
      const requiresNullBody = (processed.method || method) === 'HEAD' || [204, 205, 304].includes(status);
      const raw = processedResponse.data;
      const binary = isBinaryBody(raw);
      const body = requiresNullBody
        ? null
        : !dataChanged
          ? response.clone().body
        : (typeof raw === 'string' || binary)
          ? raw as BodyInit
          : JSON.stringify(raw ?? '');

      const newResponse = makeFetchResponse(body, status, processedResponse.statusText, processedResponse.headers ?? response.headers, response.url);

      // 保留原始响应的只读属性（url / type / redirected 等）
      return new Proxy(newResponse, {
        get(target, name) {
          if (['url', 'type', 'redirected'].includes(name as string)) {
            return (response as unknown as Record<string, unknown>)[name as string];
          }
          const value = (target as unknown as Record<string, unknown>)[name as string];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };
  }

  stop(): void {
    if (!this.state) return;
    window.fetch = this.state.originalFetch;
    this.state = null;
  }
}
