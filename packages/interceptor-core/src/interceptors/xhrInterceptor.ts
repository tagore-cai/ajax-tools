/**
 * XHR 拦截引擎。
 *
 * 与 fetch 引擎同构：构造 AjaxRequest → 跑拦截链 → 按 mock 或真实响应写回。
 * 单 XHR 包装模型（wrapper 代理 real 实例），不修改原型，stop() 能干净还原。
 */

import type {
  AjaxRequest,
  AjaxResponse,
  MockResponse,
  InterceptorChain,
  StreamEvent,
} from '../types';
import { parseUrlParams } from '../utils';
import { isBinaryBody, toText } from '../utils/stream';
import { createSseParser } from '../utils/sseParser';
import { headerValue, isSseNetworkRequest } from '../utils/classify';
import { buildMockHeaders, isNoBodyResponse } from '../utils/mock';
import { createEventTarget, type SimpleEventTarget } from '../utils/eventTarget';
import { parseHeaderLines } from '@ajax-tools/common-utils';

let sseXhrSequence = 0;

interface XhrInterceptorState {
  originalXHR: typeof XMLHttpRequest;
}

/** 会被改写的响应属性：改写值需要同时镜像到真实 XHR 上，见 syncToReal */
const RESPONSE_ATTRS = ['status', 'statusText', 'response', 'responseText', 'readyState', 'responseURL'] as const;

/** XHR 规范定义的事件处理器属性；wrapper 自己保存，回调里的 this/target 指向 wrapper */
const XHR_HANDLER_NAMES = [
  'onreadystatechange',
  'onabort',
  'onerror',
  'onload',
  'onloadend',
  'onloadstart',
  'onprogress',
  'ontimeout',
] as const;

const XHR_EVENT_TYPES = ['loadstart', 'progress', 'abort', 'error', 'load', 'timeout', 'loadend'] as const;

type XhrEventInit = { lengthComputable?: boolean; loaded?: number; total?: number };

/** XHR 事件：readystatechange 用 Event，其余用 ProgressEvent（不支持的旧环境退化为带字段的 Event） */
function createXhrEvent(type: string, init: XhrEventInit = {}): Event {
  if (type === 'readystatechange') return new Event('readystatechange');
  const progressInit = {
    lengthComputable: init.lengthComputable ?? false,
    loaded: init.loaded ?? 0,
    total: init.total ?? 0,
  };
  if (typeof ProgressEvent === 'function') return new ProgressEvent(type, progressInit);
  return Object.assign(new Event(type), progressInit);
}

function bodyByteSize(data: unknown): number {
  if (typeof Blob !== 'undefined' && data instanceof Blob) return data.size;
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

/** 被 patch 的 XHR：改写值以 __ 前缀挂在实例上，再镜像到真实 XHR */
interface PatchedXhr extends XMLHttpRequest {
  __status?: number;
  __statusText?: string;
  __response?: unknown;
  __responseText?: string;
  __readyState?: number;
  __responseURL?: string;
  __headers?: Record<string, string>;
  __eventTarget?: SimpleEventTarget;
  __realXhr?: XMLHttpRequest;
  __ctx?: XhrContext;
  [key: string]: unknown;
}

/** 单个 XHR 实例的运行期上下文 */
interface XhrContext {
  method: string;
  url: string;
  async: boolean;
  openArgs: unknown[];
  headers: Record<string, string>;
  processed: AjaxRequest | null;
  originalRequest: AjaxRequest | null;
  /** mock 响应被 abort，避免继续派发合成事件 */
  mockAborted: boolean;
  mockTimer: ReturnType<typeof setTimeout> | null;
  /**
   * mock 生命周期收尾：keepOpen 的长连接或未派发完的 mock 被 abort 时调用，
   * 补发 readystatechange(4)/abort/loadend —— 否则 SSE polyfill 关不掉，页面一直 pending。
   */
  mockAbort: (() => void) | null;
  sseCaptured: boolean;
}

/** 把二进制数据按 XHR 的 responseType 落到 __response；文本模式下没有合法表示，置空 */
function applyBinaryResponse(wrapper: PatchedXhr, data: Blob | ArrayBuffer | ArrayBufferView, responseType: XMLHttpRequestResponseType): void {
  if (responseType === 'blob') {
    wrapper.__response = data instanceof Blob
      ? data
      : new Blob([(data instanceof ArrayBuffer ? data : (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength))]);
    return;
  }
  if (responseType === 'arraybuffer') {
    if (data instanceof ArrayBuffer) {
      wrapper.__response = data;
    } else if (data instanceof Blob) {
      // Blob → ArrayBuffer 需要异步，同步路径无法等待：返回空 ArrayBuffer 而不是非法字符串
      wrapper.__responseText = '';
      wrapper.__response = new ArrayBuffer(0);
    } else {
      wrapper.__response = (data.buffer as ArrayBuffer).slice(data.byteOffset, data.byteOffset + data.byteLength);
    }
    return;
  }
  wrapper.__responseText = '';
  wrapper.__response = '';
}

export class XhrInterceptor {
  private state: XhrInterceptorState | null = null;

  private chain: InterceptorChain;
  private onStreamEvent?: (event: StreamEvent) => void;

  constructor(chain: InterceptorChain, onStreamEvent?: (event: StreamEvent) => void) {
    this.chain = chain;
    this.onStreamEvent = onStreamEvent;
  }

  start(): void {
    if (this.state) return;
    const Original = window.XMLHttpRequest;
    const self = this;
    const { chain } = this;
    this.state = { originalXHR: Original };

    function PatchedXHR(this: PatchedXhr) {
      const real = new Original();
      const wrapper = this;
      const ctx: XhrContext = {
        method: 'GET',
        url: '',
        async: true,
        openArgs: [],
        headers: {},
        processed: null,
        originalRequest: null,
        mockAborted: false,
        mockTimer: null,
        mockAbort: null,
        sseCaptured: false,
      };
      let sseOffset = 0;
      let sseConnectionId = '';
      let sseUrl = '';
      let sseEnded = false;
      let sseReadDone = false;
      const emitSse = (event: Partial<StreamEvent>) => self.onStreamEvent?.({ kind: 'sse', url: sseUrl, connectionId: sseConnectionId, ...event });
      let sseParser = createSseParser((frame) => emitSse({ eventName: frame.event, body: frame.data }));
      const captureSse = () => {
        if (!self.onStreamEvent || ctx.processed?.mock || sseReadDone || real.readyState < 2) return;
        if (real.responseType && real.responseType !== 'text') return;
        if (!ctx.sseCaptured) {
          const responseHeaders = parseHeaderLines(real.getAllResponseHeaders?.() ?? '');
          if (!isSseNetworkRequest({ requestHeaders: ctx.headers, responseHeaders })) return;
          ctx.sseCaptured = true;
          sseConnectionId = `sse-xhr-${++sseXhrSequence}`;
          sseUrl = real.responseURL || ctx.url;
          emitSse({ sseState: 'open' });
        }
        if (real.readyState >= 3) {
          const text = real.responseText;
          sseParser.push(text.slice(sseOffset));
          sseOffset = text.length;
          if (real.readyState === 4) sseReadDone = true;
        }
      };
      real.addEventListener('readystatechange', captureSse);
      real.addEventListener('progress', captureSse);
      for (const name of ['load', 'abort', 'error', 'timeout']) {
        real.addEventListener(name, () => {
          if (!ctx.sseCaptured || sseEnded) return;
          sseEnded = true;
          emitSse({ sseState: name === 'load' || name === 'abort' ? 'closed' : 'error' });
        });
      }

      const define = (attr: string, descriptor: PropertyDescriptor) => {
        Object.defineProperty(wrapper, attr, { configurable: true, enumerable: true, ...descriptor });
      };

      // wrapper 自己的事件派发层：回调 this / event.target 都是页面持有的 xhr（wrapper）
      const eventTarget = createEventTarget(wrapper, { invokeHandlers: true });
      wrapper.__eventTarget = eventTarget;
      const handlers = new Map<string, EventListener>();
      for (const name of XHR_HANDLER_NAMES) {
        define(name, {
          get: () => handlers.get(name) ?? null,
          set: (value: unknown) => {
            if (typeof value === 'function') handlers.set(name, value as EventListener);
            else handlers.delete(name);
          },
        });
      }
      define('addEventListener', { value: eventTarget.addEventListener, writable: true });
      define('removeEventListener', { value: eventTarget.removeEventListener, writable: true });
      define('dispatchEvent', { value: eventTarget.dispatchEvent, writable: true });

      const forwardNativeEvent = (type: string, native?: Event): void => {
        const progress = native as ProgressEvent | undefined;
        const init =
          type === 'readystatechange'
            ? undefined
            : {
                lengthComputable: typeof progress?.lengthComputable === 'boolean' ? progress.lengthComputable : false,
                loaded: typeof progress?.loaded === 'number' ? progress.loaded : 0,
                total: typeof progress?.total === 'number' ? progress.total : 0,
              };
        try { eventTarget.dispatchEvent(createXhrEvent(type, init)); } catch { /* 页面监听器异常不中断原生流程 */ }
      };

      // 真实 XHR 的原生事件统一转发到 wrapper；DONE 时先执行响应拦截链再派发 readystatechange
      real.addEventListener('readystatechange', () => {
        if (real.readyState === 4) {
          try {
            self.applyResponseToXhr(wrapper, real, ctx);
          } catch (error) {
            console.error('[ajaxInterceptor] XHR 响应处理失败:', error);
            chain.error?.(error);
          }
        }
        forwardNativeEvent('readystatechange');
      });
      for (const type of XHR_EVENT_TYPES) {
        real.addEventListener(type, (event) => forwardNativeEvent(type, event));
      }

      for (const attr in real) {
        // 事件处理器与 EventTarget 方法由 wrapper 自己实现，不转发到 real
        if (attr.startsWith('on')) continue;
        if (attr === 'addEventListener' || attr === 'removeEventListener' || attr === 'dispatchEvent') continue;

        if (attr === 'open') {
          define('open', {
            value: (...args: unknown[]) => {
              if (ctx.mockTimer) { clearTimeout(ctx.mockTimer); ctx.mockTimer = null; }
              try { ctx.mockAbort?.(); } catch { /* mock 派发失败不影响新请求 */ }
              ctx.method = String(args[0] || 'GET');
              ctx.url = new URL(String(args[1] || ''), document.baseURI).href;
              ctx.async = args[2] === undefined ? true : Boolean(args[2]);
              ctx.openArgs = args;
              ctx.headers = {};
              ctx.processed = null;
              ctx.originalRequest = null;
              ctx.mockAborted = false;
              ctx.mockAbort = null;
              delete wrapper.__headers;
              ctx.sseCaptured = false;
              sseOffset = 0;
              sseConnectionId = '';
              sseUrl = '';
              sseEnded = false;
              sseReadDone = false;
              sseParser = createSseParser((frame) => emitSse({ eventName: frame.event, body: frame.data }));
              // 同一实例可被复用（abort 后重新 open）：清掉上一次的改写值与镜像属性，
              // 否则第二次请求会读到上一次请求的 status / responseText
              for (const key of RESPONSE_ATTRS) {
                delete (wrapper as Record<string, unknown>)[`__${key}`];
              }
              self.clearMirrored(real);

              const originalRequest: AjaxRequest = {
                url: ctx.url,
                method: ctx.method.toUpperCase(),
                headers: {},
                // XHR 的 open 只有 URL，没有 body：params 必须在这里解析，
                // 否则规则里的 payload.queryStringParameters 永远是空对象
                params: parseUrlParams(ctx.url),
                body: undefined,
                originalRequest: wrapper,
                meta: { transport: 'xhr' },
              };
              ctx.originalRequest = originalRequest;
              ctx.processed = originalRequest;
              return (real.open as unknown as (...params: unknown[]) => void).apply(real, args);
            },
            writable: true,
          });
          continue;
        }

        if (attr === 'setRequestHeader') {
          define('setRequestHeader', {
            value: (...args: unknown[]) => {
              // 真正的请求头在 send 阶段统一写入，以支持拦截器的覆盖
              const name = String(args[0]).toLowerCase();
              const value = String(args[1]);
              ctx.headers[name] = ctx.headers[name] === undefined ? value : `${ctx.headers[name]}, ${value}`;
            },
            writable: true,
          });
          continue;
        }

        if (attr === 'send') {
          define('send', {
            value: (...args: unknown[]) => {
              const original = ctx.originalRequest;
              const method = String(original?.method ?? ctx.method).toUpperCase();
              const hasBodyMethod = !['GET', 'HEAD'].includes(method);
              let final = ctx.processed;
              let finalBody = args[0];

              if (original) {
                try {
                  const refined = chain.request({
                    ...original,
                    headers: { ...ctx.headers },
                    ...(hasBodyMethod && args[0] !== undefined ? { body: args[0] } : {}),
                  });
                  if (refined) {
                    final = refined;
                    ctx.processed = refined;
                    // null = 明确不带请求体（规则把方法改成 GET / HEAD，或脚本返回 null）
                    if (refined.body !== undefined) finalBody = refined.body;
                  }
                } catch (error) {
                  console.error('[ajaxInterceptor] XHR 请求体改写失败:', error);
                }
              }

              // 声明式 mock：重新求值后仍命中才短路（避免 open 阶段命中、send 阶段
              // 因 header/body 条件不满足却继续返回旧 mock）
              if (final?.mock) {
                self.serveMockXhr(wrapper, real, ctx, final.mock);
                return;
              }

              // 先 reopen（open 会清空请求头），再写 header，否则改 URL 时请求头会全部丢失
              if (final && (final.url !== ctx.url || final.method !== ctx.method)) {
                (real.open as unknown as (...params: unknown[]) => void).apply(real, [final.method || method, final.url || ctx.url, ...ctx.openArgs.slice(2)]);
                ctx.method = final.method || method;
                ctx.url = final.url || ctx.url;
              }

              // 拦截链给出的请求头是**完整集合**（规则引擎始终回写整份）：
              // 不能与原请求头合并，否则规则里“删除某个请求头”永远删不掉。
              // 只有拦截器没给请求头时才回落到页面设置的这一份。
              const finalHeaders: Record<string, string> = {
                ...(final?.headers ?? ctx.headers),
              };
              Object.keys(finalHeaders).forEach((key) => {
                (real.setRequestHeader as unknown as (this: XMLHttpRequest, name: string, value: string) => void).call(real, key, finalHeaders[key]);
              });

              if (finalBody !== undefined) args[0] = finalBody;
              return (real.send as unknown as (...params: unknown[]) => void).apply(real, args);
            },
            writable: true,
          });
          continue;
        }

        if (attr === 'abort') {
          define('abort', {
            value: () => {
              ctx.mockAborted = true;
              if (ctx.mockTimer) { clearTimeout(ctx.mockTimer); ctx.mockTimer = null; }
              // mock 未跑完（含 keepOpen 长连接）：补发 abort 生命周期，页面才不会一直 pending
              const abortMock = ctx.mockAbort;
              ctx.mockAbort = null;
              if (abortMock) { try { abortMock(); } catch { /* 派发失败不影响 abort */ } }
              const result = real.abort();
              // 真实 abort 后 status 归零，镜像同步，避免保留上一次的改写值
              wrapper.__status = 0;
              wrapper.__statusText = '';
              self.syncToReal(wrapper, real);
              return result;
            },
            writable: true,
          });
          continue;
        }

        // 响应头读取：mock 时真实请求没发出，透传给 real 只会拿到 null。
        // 这里优先用 mock 合成的 __headers，没有才回落到真实 XHR。
        if (attr === 'getResponseHeader') {
          define('getResponseHeader', {
            value: (name: string) => {
              const headers = wrapper.__headers as Record<string, string> | undefined;
              if (!headers) return real.getResponseHeader(name);
              return headerValue(headers, name) ?? null;
            },
            writable: true,
          });
          continue;
        }
        if (attr === 'getAllResponseHeaders') {
          define('getAllResponseHeaders', {
            value: () => {
              const headers = wrapper.__headers as Record<string, string> | undefined;
              if (!headers) return real.getAllResponseHeaders();
              return Object.entries(headers).map(([k, v]) => k + ': ' + v).join('\r\n');
            },
            writable: true,
          });
          continue;
        }

        const realRecord = real as unknown as Record<string, unknown>;
        if (typeof realRecord[attr] === 'function') {
          define(attr, { value: (...a: unknown[]) => (realRecord[attr] as (...params: unknown[]) => unknown).apply(real, a), writable: true });
        } else if (['responseText', 'response', 'status', 'statusText', 'readyState', 'responseURL'].includes(attr)) {
          define(attr, {
            get: () => wrapper[`__${attr}`] !== undefined ? wrapper[`__${attr}`] : (real as unknown as Record<string, unknown>)[attr],
            set: (v: unknown) => { wrapper[`__${attr}`] = v; },
          });
        } else {
          define(attr, {
            get: () => (real as unknown as Record<string, unknown>)[attr],
            set: (v: unknown) => { (real as unknown as Record<string, unknown>)[attr] = v; },
          });
        }
      }

      wrapper.__realXhr = real;
      wrapper.__ctx = ctx;
    }

    // 保留静态常量（DONE / HEADERS_RECEIVED 等）
    for (const key in Original) {
      try { (PatchedXHR as unknown as Record<string, unknown>)[key] = (Original as unknown as Record<string, unknown>)[key]; } catch { /* 只读常量跳过 */ }
    }
    (window as unknown as { XMLHttpRequest: typeof XMLHttpRequest }).XMLHttpRequest = PatchedXHR as unknown as typeof XMLHttpRequest;
  }

  /**
   * 声明式 mock：不发起真实请求，按真实 XHR 的时序合成完整生命周期
   * （loadstart → readystatechange 2/3 → progress → readystatechange 4 → load → loadend）。
   * keepOpen=true 时停在 LOADING，模拟 SSE 长连接未结束。
   */
  private serveMockXhr(wrapper: PatchedXhr, real: XMLHttpRequest, ctx: XhrContext, mock: MockResponse): void {
    const binary = isBinaryBody(mock.data);
    const status = mock.status ?? 200;
    const noBody = isNoBodyResponse(ctx.processed?.method || ctx.method, status);
    const text = noBody || binary ? '' : toText(mock.data);
    const headers = buildMockHeaders(mock);
    const totalBytes = noBody ? 0 : binary ? bodyByteSize(mock.data) : new TextEncoder().encode(text).byteLength;

    const fire = (type: string, init?: XhrEventInit): void => {
      try {
        wrapper.__eventTarget?.dispatchEvent(createXhrEvent(type, init));
      } catch {
        /* 页面监听器抛错不影响主流程 */
      }
    };
    /** 事件回调里的 this / event.target 是 wrapper；先把改写值镜像到 real 供 originalResponse 读取 */
    const sync = (): void => { this.syncToReal(wrapper, real); };

    let done = false;
    /** mock 生命周期结束（正常发完或被打断），之后 abort 不再派发任何事件 */
    const settle = (): void => { done = true; ctx.mockAbort = null; };

    // 被 abort：按真实 XHR 的语义收尾 —— status 归零、readyState 到 DONE，再发 abort/loadend
    ctx.mockAbort = () => {
      if (done) return;
      settle();
      wrapper.__status = 0;
      wrapper.__statusText = '';
      wrapper.__readyState = 4; // DONE
      sync();
      fire('readystatechange');
      fire('abort', { lengthComputable: false, loaded: 0, total: 0 });
      fire('loadend', { lengthComputable: false, loaded: 0, total: 0 });
    };

    fire('loadstart', { lengthComputable: false, loaded: 0, total: 0 });
    ctx.mockTimer = setTimeout(() => {
      ctx.mockTimer = null;
      if (ctx.mockAborted) return;

      wrapper.__responseURL = ctx.url;
      wrapper.__status = status;
      wrapper.__statusText = mock.statusText ?? 'OK';
      // 记录合成出来的响应头：mock 不发真实请求，真实 XHR 上没有任何响应头可读
      wrapper.__headers = headers;
      const responseType = real.responseType;
      if (noBody) {
        wrapper.__responseText = '';
        wrapper.__response = responseType === 'json' ? null : responseType === 'blob' ? new Blob([]) : responseType === 'arraybuffer' ? new ArrayBuffer(0) : '';
      } else if (binary) {
        applyBinaryResponse(wrapper, mock.data as Blob | ArrayBuffer | ArrayBufferView, responseType);
      } else if (responseType === 'json') {
        if (!text) wrapper.__response = null;
        else try { wrapper.__response = JSON.parse(text); } catch { wrapper.__response = text; }
      } else if (responseType === 'blob') {
        wrapper.__response = new Blob([text], { type: headerValue(headers, 'content-type') || 'text/plain' });
      } else if (responseType === 'arraybuffer') {
        wrapper.__response = new TextEncoder().encode(text).buffer;
      } else {
        wrapper.__responseText = text;
        wrapper.__response = text;
      }

      wrapper.__readyState = 2; // HEADERS_RECEIVED
      sync();
      fire('readystatechange');
      wrapper.__readyState = 3; // LOADING
      sync();
      fire('readystatechange');
      const progressInit = { lengthComputable: true, loaded: totalBytes, total: totalBytes };
      fire('progress', progressInit);

      if (mock.keepOpen === true) return; // 长连接：不结束，保持 LOADING

      settle();
      wrapper.__readyState = 4; // DONE
      sync();
      // Mock 的 DONE 也进入响应链（与真实响应保持一致）
      try {
        this.applyResponseToXhr(wrapper, real, ctx);
      } catch (error) {
        console.error('[ajaxInterceptor] XHR 响应处理失败:', error);
        this.chain.error?.(error);
      }
      fire('readystatechange');
      fire('load', progressInit);
      fire('loadend', progressInit);
    }, mock.delay ?? 0);
  }

  /** 读取原始响应文本：blob/arraybuffer 同步不可读，返回空串（规则仍可用静态文本改写） */
  private readOriginalText(real: XMLHttpRequest): string {
    try {
      const type = real.responseType;
      if (type === '' || type === 'text') return real.responseText ?? '';
      if (type === 'json') return real.response ? JSON.stringify(real.response) : '';
    } catch { /* responseText 在非文本 responseType 下抛 InvalidStateError */ }
    return '';
  }

  private applyResponseToXhr(wrapper: PatchedXhr, real: XMLHttpRequest, ctx: XhrContext): void {
    if (real.status === 0) return;
    const responseType = real.responseType;
    // Mock 响应没有真实发送，real 上没有任何响应头；优先使用 wrapper 上的合成头
    const headers = wrapper.__headers
      ? { ...(wrapper.__headers as Record<string, string>) }
      : parseHeaderLines(real.getAllResponseHeaders?.() ?? '');
    const response: AjaxResponse = {
      url: String(wrapper.__responseURL ?? real.responseURL ?? ctx.openArgs[1] ?? ''),
      status: real.status,
      statusText: real.statusText,
      headers,
      data: this.readOriginalText(real),
      originalResponse: real,
      meta: { request: ctx.processed ?? undefined, responseType, sseCaptured: ctx.sseCaptured },
    };

    const processed = this.chain.response(response);
    const status = processed.status ?? real.status;
    const raw = processed.data;
    const dataChanged = raw !== response.data || processed.meta?.bodyReplaced === true;

    wrapper.__status = status;
    wrapper.__statusText = processed.statusText ?? real.statusText;
    // 规则可以覆写响应头（含原地修改 headers）：真实 XHR 的响应头已经定死改不了，
    // 所以在 wrapper 上放一份合成结果，getResponseHeader 优先读它。
    wrapper.__headers = { ...(processed.headers ?? response.headers) };

    if (isNoBodyResponse(ctx.processed?.method || ctx.method, status)) {
      // 204/205/304 规范上无 body：不清理会让页面读到本不该存在的文本
      wrapper.__responseText = '';
      wrapper.__response = responseType === 'json' ? null : responseType === 'blob' ? new Blob([]) : responseType === 'arraybuffer' ? new ArrayBuffer(0) : '';
    } else if (!dataChanged) {
      // 响应体没被改写：不要覆盖，让 wrapper 回落到 real 的原生值 ——
      // 否则 blob / arraybuffer 这类同步读不出文本的类型会被拼成空 Blob，二进制直接丢光
    } else if (isBinaryBody(raw)) {
      applyBinaryResponse(wrapper, raw, responseType);
    } else {
      const overrideText = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
      if (responseType === 'json') {
        if (!overrideText) wrapper.__response = null;
        else try { wrapper.__response = JSON.parse(overrideText); } catch { wrapper.__response = overrideText; }
        wrapper.__responseText = undefined;
      } else if (responseType === 'blob') {
        // 文本改写结果要按 responseType 落地，否则页面拿到的是 string 而不是 Blob
        wrapper.__response = new Blob([overrideText], { type: headerValue(response.headers, 'content-type') || 'text/plain' });
        wrapper.__responseText = undefined;
      } else if (responseType === 'arraybuffer') {
        wrapper.__response = new TextEncoder().encode(overrideText).buffer;
        wrapper.__responseText = undefined;
      } else {
        wrapper.__responseText = overrideText;
        wrapper.__response = overrideText;
      }
    }

    this.syncToReal(wrapper, real);
  }

  /**
   * 把改写结果镜像到真实 XHR 实例。
   * 事件监听器实际挂在 real 上（addEventListener / onload 都转发过去），
   * 回调里的 this 与 event.target 都是 real —— 不镜像的话页面在回调里读到的是原始响应。
   */
  private syncToReal(wrapper: PatchedXhr, real: XMLHttpRequest): void {
    for (const attr of RESPONSE_ATTRS) {
      const value = wrapper[`__${attr}`];
      if (value === undefined) continue;
      try {
        Object.defineProperty(real, attr, { configurable: true, enumerable: true, get: () => value });
      } catch { /* 宿主限制忽略 */ }
    }
  }

  /** 清理镜像属性（open/stop 时调用），避免同一实例复用时残留上一次的改写值 */
  private clearMirrored(real: XMLHttpRequest): void {
    for (const attr of RESPONSE_ATTRS) {
      try { delete (real as unknown as Record<string, unknown>)[attr]; } catch { /* ignore */ }
    }
  }

  stop(): void {
    if (!this.state) return;
    (window as unknown as { XMLHttpRequest: typeof XMLHttpRequest }).XMLHttpRequest = this.state.originalXHR;
    this.state = null;
  }
}
