/**
 * EventSource / WebSocket 拦截引擎（库内统一实现）。
 *
 * 这两个协议不走 fetch/XHR，必须各自包装构造器；但与 fetch/XHR 一样，
 * 它们只做两件事，业务语义一律交给同一条 request 拦截器链：
 *   1) 跑 request 拦截链 → 若返回 request.mock 就用 mock 数据合成事件流（不发真实连接）
 *   2) 未命中：建立真实连接，并把帧/事件通过 onEvent 上报（供捕获面板）
 *
 * 因此新增规则类型时，只需在请求拦截器里声明 mock，无需再单独给某个引擎打补丁。
 */

import type { AjaxRequest, MockConnectionController, MockResponse, StreamEvent } from '../types';
import { parseSseEvents, parseWsFrames, toText } from '../utils/stream';
import { encodeBody, encodeBodyAsync } from '../utils/encoding';
import { createEventTarget, type SimpleEventTarget } from '../utils/eventTarget';

export interface StreamInterceptorDeps {
  /** 同步跑 request 拦截器链（与 fetch/XHR 共用同一套拦截器） */
  resolve(request: AjaxRequest): AjaxRequest;
  /** 帧/事件上报 */
  onEvent?: (event: StreamEvent) => void;
  /** mock 连接建立：把控制句柄交给宿主（真实连接不回调） */
  onMockConnection?: (connectionId: string, controller: MockConnectionController) => void;
}

/** 简易事件派发器：mock 实例与真实连接捕获共用（EventTarget 行为来自公共工具） */
function createEmitter(): { emitter: SimpleEventTarget; dispatch: (evt: Event) => void } {
  const emitter = {} as SimpleEventTarget;
  const target = createEventTarget(emitter, { invokeHandlers: true });
  emitter.addEventListener = target.addEventListener;
  emitter.removeEventListener = target.removeEventListener;
  emitter.dispatchEvent = target.dispatchEvent;
  return { emitter, dispatch: (evt: Event) => { target.dispatchEvent(evt); } };
}

/** Blob 走公共的异步编码；非 Blob 保持同步上报，避免额外微任务改变捕获时序 */
function reportPayload(
  emit: (encoded: { body: string; isBase64: boolean }) => void,
  data: unknown,
): Promise<void> {
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return encodeBodyAsync(data).then(emit);
  }
  emit(encodeBody(data));
  return Promise.resolve();
}

/** 定时器集合：close()/stop() 时统一清理，避免事件在关闭后继续派发 */
function createScheduler() {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  return {
    later(fn: () => void, delay = 0): void {
      const timer = setTimeout(() => { timers.delete(timer); fn(); }, delay);
      timers.add(timer);
    },
    clear(): void {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}

/* ---------------- mock 实例的 instanceof 支持 ---------------- */

/**
 * mock 出来的 EventSource / WebSocket 是普通对象，直接 `instanceof` 会判否，
 * 而页面/第三方库常用它做类型判断。
 * 这里用 Symbol.hasInstance + 标记位解决，**不把对象挂到原生原型链上**：
 * 挂原型链后读取未赋值的 `es.onmessage` 会命中原生 getter 抛 Illegal invocation。
 */
const MOCK_MARK = Symbol.for('ajaxInterceptor.mockStream');

function markMock<T extends object>(target: T): T {
  try {
    Object.defineProperty(target, MOCK_MARK, { value: true, enumerable: false, configurable: true });
  } catch { /* 不可扩展对象忽略 */ }
  return target;
}

function installHasInstance(wrapped: unknown, original: { prototype: object }): void {
  try {
    Object.defineProperty(wrapped, Symbol.hasInstance, {
      value: (value: unknown): boolean => {
        if (!value || typeof value !== 'object') return false;
        if ((value as Record<symbol, unknown>)[MOCK_MARK] === true) return true;
        return original.prototype.isPrototypeOf(value);
      },
      configurable: true,
    });
  } catch { /* 宿主限制忽略 */ }
}

/** 把常量写到实例 / 包装构造器上（可能遇到只读属性，失败忽略） */
function copyConstants(target: unknown, source: Record<string, unknown>, keys: readonly string[]): void {
  const record = target as Record<string, unknown>;
  for (const key of keys) {
    const value = source[key];
    if (value === undefined) continue;
    try { record[key] = value; } catch { /* 只读常量跳过 */ }
  }
}

/** EventSource / WebSocket 包装构造器共用的原型、instanceof 与静态常量装配 */
function installWrappedConstructor(original: unknown, wrapped: unknown, keys: readonly string[]): void {
  const source = original as { prototype: object } & Record<string, unknown>;
  const target = wrapped as unknown as Record<string, unknown>;
  target.prototype = source.prototype;
  installHasInstance(wrapped, source);
  copyConstants(wrapped, source, keys);
}

/* ---------------- EventSource ---------------- */

/** 用 mock 数据构造 EventSource：不开真实连接，按 SSE 帧依次派发，默认发完即关闭 */
function createMockEventSource(url: string, mock: MockResponse, deps: StreamInterceptorDeps): EventSource {
  const { emitter, dispatch } = createEmitter();
  const scheduler = createScheduler();
  const state = { readyState: 0, closed: false };
  // 一次 EventSource 实例 = 一条连接：帧上报必须带 connectionId，
  // 否则面板会把「同一 URL 的多次连接」合并成一组
  const connectionId = `sse-${++wsSeq}`;

  const mockEs = emitter as unknown as EventSource & { readyState: number; url: string; withCredentials: boolean; close(): void };
  mockEs.url = url;
  mockEs.withCredentials = false;
  copyConstants(mockEs, { CONNECTING: 0, OPEN: 1, CLOSED: 2 }, ['CONNECTING', 'OPEN', 'CLOSED']);
  Object.defineProperty(mockEs, 'readyState', {
    get: () => state.readyState,
    configurable: true,
    enumerable: true,
  });

  const setState = (next: number): void => { state.readyState = next; };

  /** 派发一个 SSE 事件：规则帧与面板手动推送共用 */
  const emitEvent = (eventName: string, data: string): void => {
    if (state.closed || state.readyState !== 1) return;
    deps.onEvent?.({ kind: 'sse', url, eventName, connectionId, body: data, mock: true });
    dispatch(new MessageEvent(eventName, { data }));
  };

  mockEs.close = () => {
    if (state.closed) return;
    state.closed = true;
    setState(2);
    scheduler.clear();
    deps.onEvent?.({ kind: 'sse', url, connectionId, sseState: 'closed', mock: true });
  };

  // SSE 是单向的：没有“客户端发送”，但支持从外部注入一条服务端事件
  deps.onMockConnection?.(connectionId, {
    url,
    kind: 'sse',
    send() { return false; },
    push(data: string) {
      if (state.closed || state.readyState !== 1) return false;
      // 允许直接贴标准 SSE 文本（event:/data:），也允许贴裸 payload
      const frames = parseSseEvents(data);
      const list = frames.length ? frames : [{ event: 'message', data }];
      for (const frame of list) emitEvent(frame.event, frame.data);
      return true;
    },
    close() { mockEs.close(); },
  });

  scheduler.later(() => {
    if (state.closed) return;
    setState(1);
    deps.onEvent?.({ kind: 'sse', url, connectionId, sseState: 'open', mock: true });
    dispatch(new Event('open'));
    const events = parseSseEvents(toText(mock.data));
    events.forEach((item, index) => {
      scheduler.later(() => emitEvent(item.event, item.data), (mock.delay ?? 0) * index);
    });
    // 默认「发完即结束」，避免页面一直 loading；keepOpen=true 才保持 OPEN
    if (mock.keepOpen !== true) {
      scheduler.later(() => {
        if (state.closed || state.readyState !== 1) return;
        state.closed = true;
        setState(2);
        deps.onEvent?.({ kind: 'sse', url, connectionId, sseState: 'closed', mock: true });
        dispatch(new Event('close'));
      }, (mock.delay ?? 0) * events.length + 1);
    }
  }, 0);

  return markMock(mockEs);
}

export class EventSourceInterceptor {
  private original: typeof EventSource | null = null;

  private deps: StreamInterceptorDeps;

  constructor(deps: StreamInterceptorDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.original) return;
    const Original = window.EventSource as typeof EventSource | undefined;
    if (!Original) return;
    this.original = Original;
    const deps = this.deps;

    const Wrapped = function (this: unknown, url: string | URL, config?: EventSourceInit) {
      const urlStr = new URL(String(url), document.baseURI).href;
      const request = deps.resolve({
        url: urlStr,
        method: 'GET',
        headers: {},
        originalRequest: urlStr,
        meta: { transport: 'eventsource' },
      });
      if (request.mock) return createMockEventSource(urlStr, request.mock, deps);

      // 未命中：真实连接 + 捕获
      const es = new Original(request.url || urlStr, config);
      // 一条 EventSource 实例（含浏览器自动重连）就是一条连接，帧带同一个 id 归组
      const connectionId = `sse-${++wsSeq}`;
      deps.onEvent?.({ kind: 'sse', url: urlStr, connectionId, sseState: 'connecting' });
      const seen = new Set<string>();
      const forward = (name: string): void => {
        if (seen.has(name)) return;
        seen.add(name);
        es.addEventListener(name, (event: Event) => {
          const data = (event as MessageEvent).data;
          if (!(event instanceof MessageEvent) && (name === 'open' || name === 'error')) {
            deps.onEvent?.({ kind: 'sse', url: urlStr, connectionId, sseState: name === 'open' ? 'open' : es.readyState === 2 ? 'closed' : 'error' });
          } else deps.onEvent?.({ kind: 'sse', url: urlStr, eventName: name, connectionId, body: typeof data === 'string' ? data : String(data ?? '') });
        });
      };
      ['message', 'open', 'error', 'update', 'data', 'notification'].forEach(forward);
      const originalAdd = es.addEventListener.bind(es);
      es.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
        forward(type);
        return originalAdd(type, listener, options);
      }) as typeof es.addEventListener;
      const originalClose = es.close.bind(es);
      es.close = () => {
        originalClose();
        deps.onEvent?.({ kind: 'sse', url: urlStr, connectionId, sseState: 'closed' });
      };
      return es;
    } as unknown as typeof EventSource;

    installWrappedConstructor(Original, Wrapped, ['CONNECTING', 'OPEN', 'CLOSED']);
    window.EventSource = Wrapped;
  }

  stop(): void {
    if (!this.original) return;
    window.EventSource = this.original;
    this.original = null;
  }
}

/* ---------------- WebSocket ---------------- */

let wsSeq = 0;

/** 用 mock 数据构造 WebSocket：open 后推下行帧，send 后按 onSend 回帧 */
function createMockWebSocket(url: string, mock: MockResponse, deps: StreamInterceptorDeps): WebSocket {
  const id = `ws-${++wsSeq}`;
  const { emitter, dispatch } = createEmitter();
  const scheduler = createScheduler();
  const state = { readyState: 0, closed: false };

  const mockWs = emitter as unknown as WebSocket & { readyState: number; url: string; close(): void; send(data: unknown): void };
  mockWs.url = url;
  Object.defineProperty(mockWs, 'readyState', {
    get: () => state.readyState,
    configurable: true,
    enumerable: true,
  });
  (mockWs as unknown as Record<string, unknown>).bufferedAmount = 0;
  (mockWs as unknown as Record<string, unknown>).binaryType = 'blob';
  (mockWs as unknown as Record<string, unknown>).protocol = '';
  copyConstants(mockWs, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }, ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']);

  /** 派发一条下行帧（服务端 → 页面）：规则里的 `<` 帧与面板手动推送共用这一条通路 */
  const emitRecv = (data: string): void => {
    if (state.closed || state.readyState !== 1) return;
    deps.onEvent?.({ kind: 'ws', url, connectionId: id, direction: 'recv', body: data, isBase64: false, mock: true });
    dispatch(new MessageEvent('message', { data }));
  };

  const pushFrames = (text: string): void => {
    parseWsFrames(text)
      .filter((frame) => frame.direction === 'recv')
      .forEach((frame, index) => {
        scheduler.later(() => emitRecv(frame.data), (mock.delay ?? 0) * index);
      });
  };

  const finishSend = (encoded: { body: string; isBase64: boolean }): void => {
    if (state.closed) return;
    deps.onEvent?.({ kind: 'ws', url, connectionId: id, direction: 'send', body: encoded.body, isBase64: encoded.isBase64, mock: true });
    const replies = mock.onSend?.(encoded.body);
    const frames = [...(replies ? parseWsFrames(replies) : [])]
      .filter((frame) => frame.direction === 'send')
      .map((frame) => frame.data);
    for (const frame of frames) {
      scheduler.later(() => emitRecv(frame), 0);
    }
  };

  mockWs.send = (data: unknown) => {
    if (state.readyState !== 1) throw new DOMException('WebSocket is not open', 'InvalidStateError');
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      void encodeBodyAsync(data).then((encoded) => {
        if (state.readyState === 1) finishSend(encoded);
      }).catch(() => {});
      return;
    }
    finishSend(encodeBody(data));
  };

  mockWs.close = () => {
    if (state.closed) return;
    state.closed = true;
    state.readyState = 3;
    scheduler.clear();
    deps.onEvent?.({ kind: 'ws-state', url, connectionId: id, direction: 'close', mock: true });
    const closeEvent = typeof CloseEvent === 'function'
      ? new CloseEvent('close', { code: 1000, reason: '', wasClean: true })
      : new Event('close');
    dispatch(closeEvent);
  };

  // 把控制句柄交给宿主：面板可据此手动发送 / 推送帧（真实连接没有这个能力）
  deps.onMockConnection?.(id, {
    url,
    kind: 'ws',
    send(data: string) {
      if (state.closed || state.readyState !== 1) return false;
      mockWs.send(data);
      return true;
    },
    push(data: string) {
      if (state.closed || state.readyState !== 1) return false;
      emitRecv(data);
      return true;
    },
    close() { mockWs.close(); },
  });

  scheduler.later(() => {
    if (state.closed) return;
    state.readyState = 1;
    deps.onEvent?.({ kind: 'ws-state', url, connectionId: id, direction: 'open', mock: true });
    dispatch(new Event('open'));
    pushFrames(toText(mock.data));
  }, 0);

  return markMock(mockWs);
}

export class WebSocketInterceptor {
  private original: typeof WebSocket | null = null;

  private deps: StreamInterceptorDeps;

  constructor(deps: StreamInterceptorDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.original) return;
    const Original = window.WebSocket as typeof WebSocket | undefined;
    if (!Original) return;
    this.original = Original;
    const deps = this.deps;

    const Wrapped = function (this: unknown, url: string | URL, protocols?: string | string[]) {
      const urlStr = String(url);
      const request = deps.resolve({
        url: urlStr,
        method: 'GET',
        headers: {},
        originalRequest: urlStr,
        meta: { transport: 'websocket' },
      });
      if (request.mock) return createMockWebSocket(urlStr, request.mock, deps);

      // 未命中：真实连接 + 捕获
      const target = request.url || urlStr;
      const ws = protocols === undefined ? new Original(target) : new Original(target, protocols);
      const id = `ws-${++wsSeq}`;
      deps.onEvent?.({ kind: 'ws-state', url: urlStr, connectionId: id, direction: 'open' });
      // Blob 需要异步读取；按连接串行上报，避免二进制/文本帧顺序错乱
      let reportQueue = Promise.resolve();
      const reportFrame = (direction: 'send' | 'recv', payload: unknown): void => {
        reportQueue = reportQueue
          .then(() =>
            reportPayload((encoded) => {
              deps.onEvent?.({ kind: 'ws', url: urlStr, connectionId: id, direction, body: encoded.body, isBase64: encoded.isBase64 });
            }, payload),
          )
          .catch(() => {});
      };
      const originalSend = ws.send.bind(ws);
      ws.send = ((data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
        reportFrame('send', data);
        return originalSend(data as Parameters<typeof originalSend>[0]);
      }) as typeof ws.send;
      ws.addEventListener('message', (event: MessageEvent) => {
        reportFrame('recv', event.data);
      });
      ws.addEventListener('close', () => deps.onEvent?.({ kind: 'ws-state', url: urlStr, connectionId: id, direction: 'close' }));
      ws.addEventListener('error', () => deps.onEvent?.({ kind: 'ws-state', url: urlStr, connectionId: id, direction: 'error' }));
      return ws;
    } as unknown as typeof WebSocket;

    installWrappedConstructor(Original, Wrapped, ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']);
    window.WebSocket = Wrapped;
  }

  stop(): void {
    if (!this.original) return;
    window.WebSocket = this.original;
    this.original = null;
  }
}
