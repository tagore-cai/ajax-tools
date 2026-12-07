/** U-Network 面板的捕获事件管理：连接 background port，接收 WS/SSE/HTTP 捕获事件 */
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { browser } from 'wxt/browser';
import type { CaptureEvent, NetObservedRecord } from '../../utils/capture/types';

export interface WsFrame {
  id: string;
  connectionId: string;
  url: string;
  pageUrl?: string;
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
  pageUrl?: string;
  /** 连接 ID：同一 URL 的多次 EventSource / 多次 fetch 流靠它区分 */
  connectionId?: string;
  eventName: string;
  body: string;
  timestamp: number;
}

/** HTTP 捕获：devtools 记录缺失时（面板不在 DevTools 里、或它已释放 body）作为数据来源与 body 补充 */
export interface HttpCapture {
  id: string;
  url: string;
  method: string;
  /** 发起方：面板没有 devtools 记录时用它填 Type 列 */
  transport: 'fetch' | 'xhr' | '';
  status: number;
  body: string;
  isBase64: boolean;
  mime: string;
  timestamp: number;
  pageUrl?: string;
  bodyAvailability: 'available' | 'empty' | 'unavailable';
}

export interface WsGroup {
  id: string;
  url: string;
  pageUrl?: string;
  frames: WsFrame[];
  startedAt: number;
  closed: boolean;
  sent: number;
  received: number;
  /** 组内任一条帧标记为 mock，则该连接是 mock 连接 */
  mock: boolean;
}

export interface SseGroup {
  /** 分组唯一键：有 connectionId 时是 `url::connectionId`，否则退回 url */
  id: string;
  url: string;
  pageUrl?: string;
  connectionId?: string;
  events: SseEvent[];
  startedAt: number;
  lastAt: number;
  /** 同一 URL 的第几条连接（从 1 开始；只有一个连接时不展示） */
  ordinal: number;
  /** 该 URL 是否有多条连接 */
  duplicated: boolean;
  state?: CaptureEvent['sseState'];
  totalEvents: number;
}

/** 面板握手拿到的运行期能力：这套环境实际能用哪些数据源 */
export interface PanelCapabilities {
  /** background 是否装上了 webRequest 观察者（含权限） */
  webRequest: boolean;
  /** 当前 tab 是否注入了页面 hook */
  capture: boolean;
}

let seq = 0;

export function useCapture() {
  const wsFrames = ref<WsFrame[]>([]);
  const sseEvents = ref<SseEvent[]>([]);
  const sseConnections = ref(new Map<string, SseGroup>());
  const httpCaptures = ref<HttpCapture[]>([]);
  /** webRequest 观察到的请求（background 提供，面板不在 DevTools 时的元数据来源） */
  const netRecords = ref<NetObservedRecord[]>([]);
  const capabilities = ref<PanelCapabilities>({ webRequest: false, capture: false });
  const connected = ref(false);
  const captureState = ref<boolean>();
  let port: ReturnType<typeof browser.runtime.connect> | null = null;
  let captureWanted: boolean | undefined;
  let disposed = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  function onMessage(event: unknown) {
    const control = event as { type?: string; on?: boolean };
    if (control?.type === 'ajaxTools_capture_state') {
      captureWanted = control.on === true;
      captureState.value = captureWanted;
      return;
    }
    // 握手：background 告知这套环境能用哪些数据源
    const cap = event as { type?: string; capabilities?: Partial<PanelCapabilities> };
    if (cap?.type === 'ajaxTools_capabilities') {
      capabilities.value = { webRequest: !!cap.capabilities?.webRequest, capture: !!cap.capabilities?.capture };
      return;
    }
    // webRequest 观察记录走独立信封：{ type: 'ajaxTools_net', record }
    const net = event as { type?: string; record?: NetObservedRecord };
    if (net?.type === 'ajaxTools_net') {
      if (net.record) {
        netRecords.value.push(net.record);
        if (netRecords.value.length > 400) netRecords.value.splice(0, netRecords.value.length - 400);
      }
      return;
    }
    const e = event as CaptureEvent;
    if (!e?.type || !e.kind) return;
    if (e.kind === 'ws' || e.kind === 'ws-state') {
      wsFrames.value.push({
        id: `f-${++seq}`,
        connectionId: e.connectionId ?? 'unknown',
        url: e.url,
        pageUrl: e.pageUrl,
        direction: e.direction ?? 'recv',
        body: e.body ?? '',
        isBase64: e.isBase64 ?? false,
        timestamp: e.timestamp,
        mock: e.mock === true,
      });
      if (wsFrames.value.length > 500) wsFrames.value.splice(0, wsFrames.value.length - 500);
    } else if (e.kind === 'sse') {
      const key = e.connectionId ? `${e.url}::${e.connectionId}` : e.url;
      let group = sseConnections.value.get(key);
      if (!group) {
        group = { id: key, url: e.url, pageUrl: e.pageUrl, connectionId: e.connectionId, events: [], startedAt: e.timestamp, lastAt: e.timestamp, ordinal: 1, duplicated: false, totalEvents: 0 };
        sseConnections.value.set(key, group);
      }
      group.lastAt = e.timestamp;
      if (e.sseState) group.state = e.sseState;
      else {
        group.totalEvents += 1;
        if (!group.state || group.state === 'connecting') group.state = 'open';
        sseEvents.value.push({
          id: `s-${++seq}`,
          url: e.url,
          pageUrl: e.pageUrl,
          connectionId: e.connectionId,
          eventName: e.eventName ?? 'message',
          body: e.body ?? '',
          timestamp: e.timestamp,
        });
      }
      if (sseEvents.value.length > 500) sseEvents.value.splice(0, sseEvents.value.length - 500);
      if (sseConnections.value.size > 100) {
        const oldest = sseConnections.value.keys().next().value!;
        sseConnections.value.delete(oldest);
        sseEvents.value = sseEvents.value.filter((item) => (item.connectionId ? `${item.url}::${item.connectionId}` : item.url) !== oldest);
      }
    } else if (e.kind === 'http') {
      httpCaptures.value.push({
        id: `h-${++seq}`,
        url: e.url,
        method: (e.method ?? 'GET').toUpperCase(),
        transport: e.transport ?? '',
        status: e.status ?? 0,
        body: e.body ?? '',
        isBase64: e.isBase64 ?? false,
        mime: e.mime ?? '',
        timestamp: e.timestamp,
        pageUrl: e.pageUrl,
        bodyAvailability: typeof e.body === 'string' ? (e.body.length ? 'available' : 'empty') : 'unavailable',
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
        g = { id: f.connectionId, url: f.url, pageUrl: f.pageUrl, frames: [], startedAt: f.timestamp, closed: false, sent: 0, received: 0, mock: false };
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

  /**
   * SSE 分组：优先按「URL + connectionId」分组。
   * 之前只按 URL 聚合，同一接口开两条连接（或同一接口被 fetch 流式请求多次）会被并成一组，
   * 帧交错在一起、连接数也永远显示 1。没有 connectionId 的旧事件退回按 URL 分组。
   */
  const sseGroups = computed<SseGroup[]>(() => {
    const map = new Map<string, SseGroup>([...sseConnections.value].map(([key, group]) => [key, { ...group, events: [] }]));
    for (const e of sseEvents.value) {
      const key = e.connectionId ? `${e.url}::${e.connectionId}` : e.url;
      map.get(key)?.events.push(e);
    }
    const groups = [...map.values()];
    const counts = new Map<string, number>();
    for (const g of groups) counts.set(g.url, (counts.get(g.url) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const g of groups) {
      g.duplicated = (counts.get(g.url) ?? 1) > 1;
      if (!g.duplicated) continue;
      const next = (seen.get(g.url) ?? 0) + 1;
      seen.set(g.url, next);
      g.ordinal = next;
    }
    return groups;
  });

  function connect() {
    clearTimeout(reconnectTimer);
    if (disposed || port) return;
    try {
      const nextPort = browser.runtime.connect({ name: 'ajax-tools-devtools' });
      port = nextPort;
      nextPort.onMessage.addListener(onMessage);
      nextPort.onDisconnect.addListener(() => {
        if (port !== nextPort) return;
        connected.value = false;
        port = null;
        clearTimeout(reconnectTimer);
        if (!disposed) reconnectTimer = setTimeout(connect, 500);
      });
      if (captureWanted !== undefined) nextPort.postMessage({ type: 'ajaxTools_capture_toggle', on: captureWanted });
      connected.value = true;
    } catch {
      const failedPort = port;
      port = null;
      try { failedPort?.disconnect(); } catch { /* noop */ }
      connected.value = false;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 1000);
    }
  }
  onMounted(connect);

  onBeforeUnmount(() => {
    disposed = true;
    clearTimeout(reconnectTimer);
    try { port?.disconnect(); } catch { /* noop */ }
  });

  /**
   * 按 URL 找最近的 HTTP 捕获。
   * 以前用 url.includes() 双向模糊匹配，同域相似接口（/api/user 与 /api/user/list）会串 body，
   * 这里改成精确匹配 + 可选 method。
   */
  function findHttpBody(url: string, method?: string): HttpCapture | undefined {
    const wantMethod = method?.toUpperCase();
    for (let i = httpCaptures.value.length - 1; i >= 0; i -= 1) {
      const capture = httpCaptures.value[i]!;
      if (capture.url !== url) continue;
      if (wantMethod && capture.method !== wantMethod) continue;
      return capture;
    }
    return undefined;
  }

  function clearAll() {
    wsFrames.value = [];
    sseEvents.value = [];
    sseConnections.value.clear();
    httpCaptures.value = [];
    netRecords.value = [];
  }

  /** 通知 background 开/关该 tab 的捕获（叠加在面板连接状态之上） */
  function setCapture(on: boolean) {
    captureWanted = on;
    try { port?.postMessage({ type: 'ajaxTools_capture_toggle', on }); } catch { /* noop */ }
  }

  return { wsFrames, sseEvents, httpCaptures, netRecords, capabilities, wsGroups, sseGroups, connected, captureState, findHttpBody, clearAll, setCapture };
}
