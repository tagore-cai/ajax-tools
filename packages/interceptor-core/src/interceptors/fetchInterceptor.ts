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
import { acceptsEventStream, headerValue, isEventStreamMime } from '../utils/classify';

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

/** 页面 abort 后，读取合成响应正文应拿到与真实 fetch 相同的 AbortError（合成流只会得到 TypeError） */
function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

const BODY_READERS = new Set(['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text']);

/**
 * 给合成响应补上 abort 语义：正文读取方法在 signal 中止时以 AbortError 收尾。
 * 浏览器对「自定义 ReadableStream 报错」一律转成 TypeError: Failed to fetch，无法直接透出 AbortError。
 */
function makeAbortableReader(target: Response, name: string, signal: AbortSignal): (...args: unknown[]) => Promise<unknown> {
  return (...args: unknown[]) => new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = (): void => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    const settle = <T>(callback: (value: T) => void) => (value: T): void => {
      signal.removeEventListener('abort', onAbort);
      callback(value);
    };
    (target[name as keyof Response] as unknown as (...params: unknown[]) => Promise<unknown>).apply(target, args).then(
      settle(resolve),
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(signal.aborted ? abortReason(signal) : error);
      },
    );
  });
}

function makeFetchResponse(body: BodyInit | null, status: number, statusText: string, headers: HeadersInit, url?: string, type?: ResponseType, signal?: AbortSignal | null): Response {
  const response = new Response(body, { status, statusText, headers });
  return new Proxy(response, {
    get(target, name) {
      if (name === 'url' && url !== undefined) return url;
      if (name === 'type' && type !== undefined) return type;
      if (name === 'clone') return () => makeFetchResponse(target.clone().body, status, statusText, target.headers, url, type, signal);
      if (name === 'constructor') return Response;
      if (signal && typeof name === 'string' && BODY_READERS.has(name) && typeof target[name as keyof Response] === 'function') return makeAbortableReader(target, name, signal);
      const value = (target as unknown as Record<string, unknown>)[name as string];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * mock 响应的 type：没有真实响应可抄，按 Fetch 规范从请求模式和目标 URL 推导。
 * 真实响应里同源是 basic、跨域是 cors；页面代码常拿 type 做判断，合成响应不能一律是 default。
 */
function mockResponseType(url: string, mode?: string): ResponseType {
  try {
    if (new URL(url, document.baseURI).origin === location.origin) return 'basic';
    return mode === 'no-cors' ? 'opaque' : 'cors';
  } catch {
    return 'basic';
  }
}

/**
 * no-cors 请求的 mock：按浏览器呈现 opaque 响应的方式交给页面（status=0、不暴露响应头、url 为空）。
 * 页面脚本本来就读不到 no-cors 响应的任何内容；mock 若返回可读的 200，
 * 页面对跨域隔离的判断（type / status）会凭空失效。
 * 以空正文的 Response 为底：text() 得到空串、arrayBuffer() 得到 0 字节，与真实 opaque 响应读正文的结果一致。
 */
function createOpaqueResponse(): Response {
  const base = new Response(null);
  return new Proxy(base, {
    get(target, name) {
      if (name === 'headers') return new Headers();
      if (name === 'clone') return () => createOpaqueResponse();
      const opaque: Record<string, unknown> = { type: 'opaque', status: 0, ok: false, statusText: '', url: '', redirected: false, body: null, bodyUsed: false };
      if (typeof name === 'string' && Object.hasOwn(opaque, name)) return opaque[name];
      if (name === 'constructor') return Response;
      const value = (target as unknown as Record<string, unknown>)[name as string];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Response;
}

/** 由 mock 声明构造 Response：不发真实请求，可选保持长连接 */
function createMockResponse(mock: MockResponse, url: string, init?: RequestInit, method?: string, mode?: string): Response {
  const status = mock.status ?? 200;
  const signal = init?.signal;
  if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
  if (mockResponseType(url, mode) === 'opaque') return createOpaqueResponse();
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
    // 先将任意载荷变成字节流，再统一挂 abort：文本 / 二进制 / SSE 都保持 Fetch 的中止语义。
    const source = new Response(binary ? mock.data as BodyInit : toText(mock.data)).body;
    if (source) {
      const reader = source.getReader();
      let onAbort: (() => void) | undefined;
      const detach = () => { if (onAbort) signal?.removeEventListener('abort', onAbort); };
      body = new ReadableStream<Uint8Array>({
        start(controller) {
          onAbort = () => {
            controller.error(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
            detach();
            void reader.cancel().catch(() => undefined);
          };
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, { once: true });
        },
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (signal?.aborted) return;
            if (!done) controller.enqueue(value);
            else if (!mock.keepOpen) {
              controller.close();
              detach();
            }
          } catch (error) {
            detach();
            controller.error(error);
          }
        },
        cancel(reason) {
          detach();
          return reader.cancel(reason);
        },
      });
    }
  }

  return makeFetchResponse(body, status, mock.statusText ?? 'OK', headers, url, mockResponseType(url, mode), signal);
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
    // 按字节搬运（text() 会把二进制 body 按 UTF-8 解成乱码）。
    // 计数器式的流不能作为新 Request 的 body 再次发送（会被判定为 Failed to fetch），
    // 因此克隆失败时只能放弃 body，而不是直接把 source.body 挂上去。
    try {
      const buffer = await source.clone().arrayBuffer();
      if (buffer.byteLength) body = buffer;
    } catch { /* 流式 / 已消费的 body 无法克隆 */ }
  }
  return new Request(url, {
    method,
    headers: init.headers ?? source.headers,
    body,
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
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

  private chain: InterceptorChain;

  /** 流式响应上报：引擎不缓冲这类响应，但要告诉宿主它存在（捕获面板靠它） */
  private onStreamResponse?: (info: StreamResponseInfo) => void;

  constructor(chain: InterceptorChain, onStreamResponse?: (info: StreamResponseInfo) => void) {
    this.chain = chain;
    this.onStreamResponse = onStreamResponse;
  }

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
      const signal = init?.signal ?? (requestUrl instanceof Request ? requestUrl.signal : undefined);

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
        if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
        if (processed.mock.delay) await sleep(processed.mock.delay);
        if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
        // 请求模式：入参是 Request 时取实例上的（已与 init 合并），否则看 init.mode
        const mode = requestUrl instanceof Request ? requestUrl.mode : init?.mode;
        return createMockResponse(processed.mock, processed.url || url, { ...init, signal }, processed.method || method, mode);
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

      const before = { data: ajaxResponse.data, status: ajaxResponse.status, statusText: ajaxResponse.statusText, headers: JSON.stringify(ajaxResponse.headers) };
      const processedResponse = chain.response(ajaxResponse);

      const dataChanged = processedResponse.data !== before.data || processedResponse.meta?.bodyReplaced === true;
      const statusChanged = processedResponse.status !== before.status;
      const statusTextChanged = processedResponse.statusText !== before.statusText;
      const headersChanged = JSON.stringify(processedResponse.headers) !== before.headers;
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

      const newResponse = makeFetchResponse(body, status, processedResponse.statusText, processedResponse.headers ?? response.headers, response.url, undefined, signal);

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
