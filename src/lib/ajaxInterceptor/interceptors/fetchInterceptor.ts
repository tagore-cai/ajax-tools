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
} from '../types';
import { formatHeaders, parseUrlParams } from '../utils';
import { isBinaryBody, toText } from '../utils/stream';

interface FetchInterceptorState {
  originalFetch: typeof fetch;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 读取响应流文本（fetch body 只能读一次，这里读 clone） */
async function readBody(response: Response): Promise<string> {
  const decoder = new TextDecoder('utf-8');
  const reader = response.body?.getReader();
  if (!reader) return '';
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

/**
 * 流式响应（SSE / NDJSON）：读完整 body 会永远等不到结束 → 页面一直 loading。
 * 这类响应不做缓冲改写，原样返回给页面。
 */
function isStreamingResponse(response: Response): boolean {
  const contentType = String(response.headers.get('content-type') ?? '').toLowerCase();
  return contentType.includes('text/event-stream')
    || contentType.includes('application/x-ndjson')
    || contentType.includes('application/stream+json');
}

/** 由 mock 声明构造 Response：不发真实请求，可选保持长连接 */
function createMockResponse(mock: MockResponse, url: string, init?: RequestInit): Response {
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
  const noBody = [204, 205, 304].includes(status);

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

  const response = new Response(body, { status, statusText: mock.statusText ?? 'OK', headers });
  try {
    Object.defineProperty(response, 'url', { value: url, configurable: true, enumerable: true });
  } catch { /* url 只读，忽略 */ }
  return response;
}

export class FetchInterceptor {
  private state: FetchInterceptorState | null = null;

  constructor(private chain: InterceptorChain) {}

  start(): void {
    if (this.state) return;
    const originalFetch = window.fetch.bind(window);
    const { chain } = this;
    this.state = { originalFetch: window.fetch };

    window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const requestUrl = input;
      const url = requestUrl instanceof Request ? requestUrl.url : String(requestUrl);
      const method = String(
        init?.method ?? (requestUrl instanceof Request ? requestUrl.method : 'GET'),
      ).toUpperCase();

      const request: AjaxRequest = {
        url,
        method,
        headers: formatHeaders(init?.headers ?? (requestUrl instanceof Request ? requestUrl.headers : undefined)),
        params: parseUrlParams(url),
        body: init?.body as any,
        originalRequest: requestUrl,
        meta: { transport: 'fetch' },
      };

      const processed = chain.request(request);

      // 声明式 mock：拦截器已给出完整响应，不发真实请求
      if (processed.mock) {
        if (processed.mock.delay) await sleep(processed.mock.delay);
        return createMockResponse(processed.mock, processed.url || url, init);
      }

      // 把拦截器的修改写回 fetch 入参
      const nextInit: RequestInit = { ...(init ?? {}) };
      if (processed.method && processed.method !== method) nextInit.method = processed.method;
      if (processed.headers) nextInit.headers = processed.headers;
      if (processed.body !== undefined) nextInit.body = processed.body as BodyInit;
      let nextInput: RequestInfo | URL = input;
      if (processed.url && processed.url !== url) {
        nextInput = requestUrl instanceof Request
          ? new Request(processed.url, { ...init, method: nextInit.method, headers: nextInit.headers, body: nextInit.body as BodyInit })
          : processed.url;
      }

      let response: Response;
      try {
        response = await originalFetch(nextInput, nextInit);
      } catch (error) {
        chain.error?.(error);
        throw error;
      }

      // SSE / 流式响应不能被缓冲，直接透传，避免 readBody 永远挂起
      if (isStreamingResponse(response)) return response;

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

      const dataChanged = processedResponse.data !== ajaxResponse.data;
      const statusChanged = processedResponse.status !== ajaxResponse.status;
      const statusTextChanged = processedResponse.statusText !== ajaxResponse.statusText;
      if (!dataChanged && !statusChanged && !statusTextChanged) {
        // 数据未改：返回原始 response（body 未消费），保留 url/type 等全部属性
        return response;
      }

      const status = processedResponse.status;
      const requiresNullBody = [204, 205, 304].includes(status);
      const raw = processedResponse.data;
      const binary = isBinaryBody(raw);
      const body = requiresNullBody
        ? null
        : (typeof raw === 'string' || binary)
          ? raw as BodyInit
          : JSON.stringify(raw ?? '');

      const newResponse = new Response(body, {
        status,
        statusText: processedResponse.statusText,
        headers: processedResponse.headers ?? response.headers,
      });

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
