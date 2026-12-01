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
} from '../types';
import { isBinaryBody, toText } from '../utils/stream';

interface XhrInterceptorState {
  originalXHR: typeof XMLHttpRequest;
}

/** 单个 XHR 实例的运行期上下文 */
interface XhrContext {
  method: string;
  url: string;
  async: boolean;
  openArgs: any[];
  headers: Record<string, string>;
  processed: AjaxRequest | null;
  /** mock 响应被 abort，避免继续派发合成事件 */
  mockAborted: boolean;
  mockTimer: ReturnType<typeof setTimeout> | null;
  /**
   * mock 生命周期收尾：keepOpen 的长连接或未派发完的 mock 被 abort 时调用，
   * 补发 readystatechange(4)/abort/loadend —— 否则 SSE polyfill 关不掉，页面一直 pending。
   */
  mockAbort: (() => void) | null;
}

function parseHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw) return headers;
  raw.split(/\r?\n/).forEach((line) => {
    const index = line.indexOf(':');
    if (index > 0) headers[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  });
  return headers;
}

/** 把二进制数据按 XHR 的 responseType 落到 __response；文本模式下没有合法表示，置空 */
function applyBinaryResponse(wrapper: any, data: Blob | ArrayBuffer | ArrayBufferView, responseType: XMLHttpRequestResponseType): void {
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
      // Blob → ArrayBuffer 需要异步，同步路径无法等待；与真实 XHR 一致置空
      wrapper.__responseText = '';
      wrapper.__response = '';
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

  constructor(private chain: InterceptorChain) {}

  start(): void {
    if (this.state) return;
    const Original = window.XMLHttpRequest;
    const self = this;
    const { chain } = this;
    this.state = { originalXHR: Original };

    function PatchedXHR(this: any) {
      const real = new Original();
      const wrapper = this;
      const ctx: XhrContext = {
        method: 'GET',
        url: '',
        async: true,
        openArgs: [],
        headers: {},
        processed: null,
        mockAborted: false,
        mockTimer: null,
        mockAbort: null,
      };

      const define = (attr: string, descriptor: PropertyDescriptor) => {
        Object.defineProperty(wrapper, attr, { configurable: true, enumerable: true, ...descriptor });
      };

      for (const attr in real) {
        if (attr === 'onreadystatechange') {
          // 用户设置的 onreadystatechange 存在 wrapper 上；真正的监听器挂在 real 上。
          real.onreadystatechange = (...args: any[]) => {
            if ((real as any).readyState === (real as any).DONE) {
              try { self.applyResponseToXhr(wrapper, real, ctx); } catch (error) {
                console.error('[ajaxInterceptor] XHR 响应处理失败:', error);
                chain.error?.(error);
              }
            }
            const handler = wrapper.__onreadystatechange;
            if (typeof handler === 'function') handler.apply(wrapper, args);
          };
          define('onreadystatechange', {
            get: () => wrapper.__onreadystatechange,
            set: (v) => { wrapper.__onreadystatechange = v; },
          });
          continue;
        }

        if (attr === 'open') {
          define('open', {
            value: (...args: any[]) => {
              ctx.method = String(args[0] || 'GET');
              ctx.url = String(args[1] || '');
              ctx.async = args[2] === undefined ? true : Boolean(args[2]);
              ctx.openArgs = args;
              ctx.headers = {};
              ctx.processed = null;
              ctx.mockAborted = false;
              ctx.mockAbort = null;

              const processed = chain.request({
                url: ctx.url,
                method: ctx.method.toUpperCase(),
                headers: {},
                params: {},
                body: undefined,
                originalRequest: wrapper,
                meta: { transport: 'xhr' },
              });
              ctx.processed = processed;
              if (processed.url && processed.url !== ctx.url) {
                ctx.url = processed.url;
                args[1] = processed.url;
              }
              if (processed.method && processed.method !== ctx.method) {
                ctx.method = processed.method;
                args[0] = processed.method;
              }
              return (real.open as any).apply(real, args);
            },
            writable: true,
          });
          continue;
        }

        if (attr === 'setRequestHeader') {
          define('setRequestHeader', {
            value: (...args: any[]) => {
              // 真正的请求头在 send 阶段统一写入，以支持拦截器的覆盖
              ctx.headers[String(args[0])] = String(args[1]);
            },
            writable: true,
          });
          continue;
        }

        if (attr === 'send') {
          define('send', {
            value: (...args: any[]) => {
              const processed = ctx.processed;
              // 声明式 mock：不发真实请求，直接合成完整响应生命周期
              if (processed?.mock) {
                self.serveMockXhr(wrapper, real, ctx, processed.mock);
                return;
              }
              const finalHeaders: Record<string, string> = {
                ...ctx.headers,
                ...(processed?.headers ?? {}),
              };
              Object.keys(finalHeaders).forEach((key) => {
                (real.setRequestHeader as any).call(real, key, finalHeaders[key]);
              });
              if (processed && processed.body !== undefined) args[0] = processed.body;
              if (processed && processed.url && processed.url !== ctx.url) {
                // 拦截器在 send 时可能再次改写 URL（例如 GET payload 场景）
                (real.open as any).call(real, ctx.method, processed.url, ctx.async);
                ctx.url = processed.url;
              }
              return (real.send as any).apply(real, args);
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
              return (real.abort as any).call(real);
            },
            writable: true,
          });
          continue;
        }

        if (typeof (real as any)[attr] === 'function') {
          define(attr, { value: (...a: any[]) => (real as any)[attr].apply(real, a), writable: true });
        } else if (['responseText', 'response', 'status', 'statusText', 'readyState', 'responseURL'].includes(attr)) {
          define(attr, {
            get: () => wrapper[`__${attr}`] !== undefined ? wrapper[`__${attr}`] : (real as any)[attr],
            set: (v: any) => { wrapper[`__${attr}`] = v; },
          });
        } else {
          define(attr, {
            get: () => (real as any)[attr],
            set: (v: any) => { (real as any)[attr] = v; },
          });
        }
      }

      (wrapper as any).__realXhr = real;
      (wrapper as any).__ctx = ctx;
    }

    // 保留静态常量（DONE / HEADERS_RECEIVED 等）
    for (const key in Original) {
      try { (PatchedXHR as any)[key] = (Original as any)[key]; } catch { /* 只读常量跳过 */ }
    }
    (window as any).XMLHttpRequest = PatchedXHR;
  }

  /**
   * 声明式 mock：不发起真实请求，按真实 XHR 的时序合成完整生命周期
   * （loadstart → readystatechange 2/3 → progress → readystatechange 4 → load → loadend）。
   * keepOpen=true 时停在 LOADING，模拟 SSE 长连接未结束。
   */
  private serveMockXhr(wrapper: any, real: XMLHttpRequest, ctx: XhrContext, mock: MockResponse): void {
    const binary = isBinaryBody(mock.data);
    const text = binary ? '' : toText(mock.data);
    const status = mock.status ?? 200;
    const headers: Record<string, string> = { ...(mock.headers ?? {}) };
    const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
    if (!hasContentType) {
      headers['content-type'] = mock.kind === 'sse'
        ? 'text/event-stream'
        : binary && mock.data instanceof Blob && mock.data.type
          ? mock.data.type
          : 'text/plain';
    }

    const fire = (type: string): void => {
      try { real.dispatchEvent(new Event(type)); } catch { /* 页面监听器抛错不影响主流程 */ }
    };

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
      fire('readystatechange');
      fire('abort');
      fire('loadend');
    };

    fire('loadstart');
    ctx.mockTimer = setTimeout(() => {
      ctx.mockTimer = null;
      if (ctx.mockAborted) return;

      wrapper.__responseURL = ctx.url;
      wrapper.__status = status;
      wrapper.__statusText = mock.statusText ?? 'OK';
      const responseType = real.responseType;
      if (binary) {
        applyBinaryResponse(wrapper, mock.data as Blob | ArrayBuffer | ArrayBufferView, responseType);
      } else if (responseType === 'json') {
        try { wrapper.__response = JSON.parse(text); } catch { wrapper.__response = text; }
      } else if (responseType === 'blob') {
        wrapper.__response = new Blob([text], { type: headers['content-type'] || 'text/plain' });
      } else if (responseType === 'arraybuffer') {
        wrapper.__response = new TextEncoder().encode(text).buffer;
      } else {
        wrapper.__responseText = text;
        wrapper.__response = text;
      }

      wrapper.__readyState = 2; // HEADERS_RECEIVED
      fire('readystatechange');
      wrapper.__readyState = 3; // LOADING
      fire('readystatechange');
      fire('progress');

      if (mock.keepOpen === true) return; // 长连接：不结束，保持 LOADING

      settle();
      wrapper.__readyState = 4; // DONE
      fire('readystatechange');
      fire('load');
      fire('loadend');
    }, mock.delay ?? 0);
  }

  private applyResponseToXhr(wrapper: any, real: XMLHttpRequest, ctx: XhrContext): void {
    const originalResponse = real.responseType === 'json'
      ? (real.response ? JSON.stringify(real.response) : '')
      : (real.responseText ?? '');

    const response: AjaxResponse = {
      url: real.responseURL || ctx.openArgs[1] || '',
      status: real.status,
      statusText: real.statusText,
      headers: parseHeaders(real.getAllResponseHeaders?.() ?? ''),
      data: originalResponse,
      originalResponse: real,
      meta: { request: ctx.processed, responseType: real.responseType },
    };

    const processed = this.chain.response(response);
    const raw = processed.data;

    if (isBinaryBody(raw)) {
      applyBinaryResponse(wrapper, raw, real.responseType);
    } else {
      const overrideText = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
      if (real.responseType === 'json') {
        try { wrapper.__response = JSON.parse(overrideText); } catch { wrapper.__response = overrideText; }
      } else {
        wrapper.__responseText = overrideText;
        wrapper.__response = overrideText;
      }
    }
    if (processed.status !== undefined) wrapper.__status = processed.status;
    if (processed.statusText !== undefined) wrapper.__statusText = processed.statusText;
  }

  stop(): void {
    if (!this.state) return;
    (window as any).XMLHttpRequest = this.state.originalXHR;
    this.state = null;
  }
}
