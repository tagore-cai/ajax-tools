/**
 * 轻量 EventTarget 派发层：Mock EventSource / WebSocket 与 XHR wrapper 共用。
 *
 * 原生 EventTarget 要求对象继承 EventTarget 原型；Mock 实例是普通对象，
 * XHR wrapper 也代理真实 XHR，不能直接继承。这里提供统一实现：
 * - 支持 addEventListener / removeEventListener / { once } / handleEvent
 * - 派发时把 event.target / currentTarget / srcElement 绑定到 owner，
 *   回调里的 this 也是 owner
 * - 可选同时调用 owner 上的 `on<type>` 事件处理器属性
 */

export interface SimpleEventTarget {
  addEventListener(
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions | null,
  ): void;
  removeEventListener(type: string, fn: EventListenerOrEventListenerObject): void;
  dispatchEvent(evt: Event): boolean;
}

export interface SimpleEventTargetOptions {
  /** 是否同时调用 owner 上的 `on<type>` 属性处理器 */
  invokeHandlers?: boolean;
}

interface ListenerEntry {
  fn: EventListenerOrEventListenerObject;
  once: boolean;
}

function defineEventField(evt: Event, key: string, value: unknown): void {
  try {
    Object.defineProperty(evt, key, { value, configurable: true, enumerable: false });
  } catch {
    /* 某些环境事件属性不可覆盖，忽略 */
  }
}

export function bindEventTarget(evt: Event, target: object): void {
  defineEventField(evt, 'target', target);
  defineEventField(evt, 'currentTarget', target);
  defineEventField(evt, 'srcElement', target);
}

export function createEventTarget(owner: object, options: SimpleEventTargetOptions = {}): SimpleEventTarget {
  const listeners = new Map<string, Set<ListenerEntry>>();
  const invoke = (fn: EventListenerOrEventListenerObject, evt: Event): void => {
    try {
      if (typeof fn === 'function') fn.call(owner, evt);
      else fn.handleEvent.call(owner, evt);
    } catch (error) {
      console.error('[ajaxInterceptor] 事件监听器出错:', error);
    }
  };

  return {
    addEventListener(type, fn, addOptions) {
      if (!fn) return;
      let entries = listeners.get(type);
      if (!entries) {
        entries = new Set();
        listeners.set(type, entries);
      }
      for (const existing of entries) {
        if (existing.fn === fn) return;
      }
      const once = typeof addOptions === 'object' && addOptions !== null && addOptions.once === true;
      entries.add({ fn, once });
    },
    removeEventListener(type, fn) {
      const entries = listeners.get(type);
      if (!entries) return;
      for (const entry of entries) {
        if (entry.fn === fn) entries.delete(entry);
      }
    },
    dispatchEvent(evt) {
      bindEventTarget(evt, owner);
      const entries = listeners.get(evt.type);
      if (entries) {
        for (const entry of [...entries]) {
          if (entry.once) entries.delete(entry);
          invoke(entry.fn, evt);
        }
      }
      if (options.invokeHandlers) {
        const inline = (owner as Record<string, unknown>)[`on${evt.type}`];
        if (typeof inline === 'function') {
          try {
            (inline as (event: Event) => unknown).call(owner, evt);
          } catch (error) {
            console.error('[ajaxInterceptor] 事件处理器出错:', error);
          }
        }
      }
      return !evt.defaultPrevented;
    },
  };
}