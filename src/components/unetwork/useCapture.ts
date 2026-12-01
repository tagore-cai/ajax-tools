/** U-Network 面板的捕获事件管理：连接 background port，接收 WS/SSE/HTTP 捕获事件 */
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { browser } from 'wxt/browser';
import type { CaptureEvent } from '../../utils/captureTypes';

export interface WsFrame {
  id: string;
  connectionId: string;
  url: string;
  direction: 'send' | 'recv' | 'open' | 'close' | 'error';
  body: string;
  isBase64: boolean;
  timestamp: number;
  /** 该帧来自 mock 连接（面板可对其手动发/推帧） */
  mock?: boolean;
}

export interface SseEvent {
  id: string;
  url: string;
  eventName: string;
  body: string;
  timestamp: number;
}

/** HTTP 捕获：按 URL+status 匹配 devtools 请求，补充 body */
export interface HttpCapture {
  url: string;
  body: string;
  isBase64: boolean;
  mime: string;
  timestamp: number;
}

export interface WsGroup {
  id: string;
  url: string;
  frames: WsFrame[];
  startedAt: number;
  closed: boolean;
  sent: number;
  received: number;
  /** 组内任一条帧标记为 mock，则该连接是 mock 连接 */
  mock: boolean;
}

export interface SseGroup {
  url: string;
  events: SseEvent[];
  startedAt: number;
  lastAt: number;
}

let seq = 0;

export function useCapture() {
  const wsFrames = ref<WsFrame[]>([]);
  const sseEvents = ref<SseEvent[]>([]);
  const httpCaptures = ref<HttpCapture[]>([]);
  const connected = ref(false);
  let port: ReturnType<typeof browser.runtime.connect> | null = null;

  function onMessage(event: unknown) {
    const e = event as CaptureEvent;
    if (!e?.type || !e.kind) return;
    if (e.kind === 'ws' || e.kind === 'ws-state') {
      wsFrames.value.push({
        id: `f-${++seq}`,
        connectionId: e.connectionId ?? 'unknown',
        url: e.url,
        direction: e.direction ?? 'recv',
        body: e.body ?? '',
        isBase64: e.isBase64 ?? false,
        timestamp: e.timestamp,
        mock: e.mock === true,
      });
      if (wsFrames.value.length > 500) wsFrames.value.splice(0, wsFrames.value.length - 500);
    } else if (e.kind === 'sse') {
      sseEvents.value.push({
        id: `s-${++seq}`,
        url: e.url,
        eventName: e.eventName ?? 'message',
        body: e.body ?? '',
        timestamp: e.timestamp,
      });
      if (sseEvents.value.length > 500) sseEvents.value.splice(0, sseEvents.value.length - 500);
    } else if (e.kind === 'http') {
      httpCaptures.value.push({
        url: e.url,
        body: e.body ?? '',
        isBase64: e.isBase64 ?? false,
        mime: e.mime ?? '',
        timestamp: e.timestamp,
      });
      if (httpCaptures.value.length > 300) httpCaptures.value.splice(0, httpCaptures.value.length - 300);
    }
  }

  /** WS 按 connectionId 分组（保留连接首次出现顺序，组内帧按时序） */
  const wsGroups = computed<WsGroup[]>(() => {
    const map = new Map<string, WsGroup>();
    for (const f of wsFrames.value) {
      let g = map.get(f.connectionId);
      if (!g) {
        g = { id: f.connectionId, url: f.url, frames: [], startedAt: f.timestamp, closed: false, sent: 0, received: 0, mock: false };
        map.set(f.connectionId, g);
      }
      g.frames.push(f);
      if (f.mock) g.mock = true;
      if (f.direction === 'send') g.sent += 1;
      else if (f.direction === 'recv') g.received += 1;
      else if (f.direction === 'close') g.closed = true;
    }
    return [...map.values()];
  });

  /** SSE 按 URL 分组（同一 EventSource 连接的所有事件放一起） */
  const sseGroups = computed<SseGroup[]>(() => {
    const map = new Map<string, SseGroup>();
    for (const e of sseEvents.value) {
      let g = map.get(e.url);
      if (!g) {
        g = { url: e.url, events: [], startedAt: e.timestamp, lastAt: e.timestamp };
        map.set(e.url, g);
      }
      // 过滤掉 open/error 这类空 body 的控制事件，只保留真实消息
      if (e.body || e.eventName === 'message') g.events.push(e);
      g.lastAt = e.timestamp;
    }
    return [...map.values()];
  });

  onMounted(() => {
    try {
      port = browser.runtime.connect({ name: 'ajax-tools-devtools' });
      port.onMessage.addListener(onMessage);
      port.onDisconnect.addListener(() => { connected.value = false; });
      connected.value = true;
    } catch { connected.value = false; }
  });

  onBeforeUnmount(() => {
    try { port?.disconnect(); } catch { /* noop */ }
  });

  /** 按 URL 找最近的 HTTP 捕获 body（补充 devtools 请求详情） */
  function findHttpBody(url: string): HttpCapture | undefined {
    return [...httpCaptures.value].reverse().find(c => url.includes(c.url) || c.url.includes(url));
  }

  function clearAll() {
    wsFrames.value = [];
    sseEvents.value = [];
    httpCaptures.value = [];
  }

  /** 通知 background 开/关该 tab 的捕获（叠加在面板连接状态之上） */
  function setCapture(on: boolean) {
    try { port?.postMessage({ type: 'ajaxTools_capture_toggle', on }); } catch { /* noop */ }
  }

  return { wsFrames, sseEvents, httpCaptures, wsGroups, sseGroups, connected, findHttpBody, clearAll, setCapture };
}
