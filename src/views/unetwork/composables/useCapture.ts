/** U-Network 面板的捕获事件管理：连接 background port，接收 WS/SSE/HTTP 捕获事件 */
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { browser } from 'wxt/browser';
import type { RuleFailure, RulePhase } from '../../../types';
import type { CaptureEvent, NetObservedRecord } from '../../../utils/capture/types';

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
  bodyAvailability: 'available' | 'empty' | 'unavailable' | 'truncated';
  /** 这条响应来自规则引擎的静态 Mock：没有经过真实网络 */
  mock?: boolean;
}

/** 捕获面板里的一条规则执行失败记录（pageScript 经 background 转发） */
export interface RuleFailureLine {
  id: string;
  url: string;
  pageUrl?: string;
  ruleKey: string;
  schemeId?: string;
  phase: RulePhase;
  outcome: RuleFailure['outcome'];
  message: string;
  timestamp: number;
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
  /**
   * 组内所有帧的 URL 是否都等于 group.url。
   * 为 true 时筛选只需按组判断，不必逐帧 matchesUrl —— 那是每帧 O(n) 的浪费。
   * 一旦出现不同 URL 的帧就置 false，退回逐帧过滤，保证语义不丢。
   */
  uniformUrl: boolean;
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

/**
 * SSE 事件保留上限，按 body 字节数而非条数 —— 大帧流按条数限制会吃掉几十 MB。
 * 拼接结果需要完整事件序列，所以不能太小；32MB 足以容纳常见长流。
 */
const SSE_BYTE_LIMIT = 32 * 1024 * 1024;
/** 连接数上限，超出丢弃最早的连接 */
const SSE_GROUP_LIMIT = 100;

/**
 * WS 帧保留上限，同样按字节数。旧实现按 500 条裁剪且 wsGroups 每帧全量重建 Map，
 * 放宽上限会直接放大 O(n²)：实测 50000 帧在 500 条上限下 398ms，放到 10000 条要 6069ms。
 */
const WS_BYTE_LIMIT = 32 * 1024 * 1024;
/** WS 连接数上限，超出丢弃最早的连接 */
const WS_GROUP_LIMIT = 100;

/** HTTP 捕获保留上限：devtoolsRows / netRecords / httpCaptures 三者共用 */
const HTTP_ROW_LIMIT = 1000;
const NET_RECORD_LIMIT = 1000;
const HTTP_BODY_CHAR_LIMIT = 8 * 1024 * 1024;
const HTTP_BODY_TOTAL_CHAR_LIMIT = 32 * 1024 * 1024;
/** 规则执行失败记录保留上限：一个出错的选择器脚本可能每个请求失败一次 */
const RULE_FAILURE_LIMIT = 50;

export function useCapture() {
  /**
   * WS 分组增量维护：每来一帧只 push 到所属分组，不做全量重建。
   * 早先用 computed 从扁平 wsFrames 重建 Map，每帧 O(n) → 累计 O(n²)。
   */
  const wsGroups = ref<WsGroup[]>([]);
  /** 分组键 → 分组对象（非响应式查找表） */
  const wsIndex = new Map<string, WsGroup>();
  let wsBytes = 0;
  /**
   * SSE 分组增量维护：每来一帧只 push 到所属分组，不做全量重建。
   * 早先用 computed 从扁平 sseEvents 重建 Map，每帧 O(n) → 累计 O(n²)，
   * 5000 帧实测主线程累计 7s。
   */
  const sseGroups = ref<SseGroup[]>([]);
  /** 分组键 → 分组对象（非响应式查找表） */
  const sseIndex = new Map<string, SseGroup>();
  let sseBytes = 0;
  const httpCaptures = ref<HttpCapture[]>([]);
  /** webRequest 观察到的请求（background 提供，面板不在 DevTools 时的元数据来源） */
  const netRecords = ref<NetObservedRecord[]>([]);
  /** 规则执行失败记录：最新的在最后 */
  const ruleFailures = ref<RuleFailureLine[]>([]);

  /**
   * 批量 flush：把同一时间窗内到达的 HTTP 记录攒起来，一次性推进响应式数组。
   *
   * 病因：每个捕获事件是独立宏任务，Vue 每个任务后各 flush 一次，
   * 而消费方（`captureRows` / `netRows` → `uNetwork`）是全量合并，
   * 于是「每来一条 → 一次全量重算」→ 累计 O(n²)~O(n³)。
   *
   * 不用 requestAnimationFrame：DevTools 面板不可见时 rAF 不触发，捕获会无限期停摆。
   */
  const FLUSH_DELAY_MS = 16;
  /** 待 flush 记录数超过它就立即 flush，防止定时器被节流时内存无限增长 */
  const FLUSH_BATCH_LIMIT = 200;
  const pendingHttp: HttpCapture[] = [];
  const pendingNet: NetObservedRecord[] = [];
  let httpBodyChars = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  function flushPending(): void {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (pendingNet.length) {
      for (const record of pendingNet) netRecords.value.push(record);
      pendingNet.length = 0;
      if (netRecords.value.length > NET_RECORD_LIMIT) {
        netRecords.value.splice(0, netRecords.value.length - NET_RECORD_LIMIT);
      }
    }
    if (pendingHttp.length) {
      for (const capture of pendingHttp) httpCaptures.value.push(capture);
      pendingHttp.length = 0;
      if (httpCaptures.value.length > HTTP_ROW_LIMIT) {
        const dropped = httpCaptures.value.splice(0, httpCaptures.value.length - HTTP_ROW_LIMIT);
        for (const capture of dropped) httpBodyChars -= capture.body.length;
      }
    }
  }

  function scheduleFlush(): void {
    if (pendingHttp.length + pendingNet.length >= FLUSH_BATCH_LIMIT) {
      flushPending();
      return;
    }
    if (flushTimer !== undefined) return;
    flushTimer = setTimeout(flushPending, FLUSH_DELAY_MS);
  }

  function trimHttpBodies(): void {
    while (httpBodyChars > HTTP_BODY_TOTAL_CHAR_LIMIT) {
      const stored = httpCaptures.value.find((capture) => capture.body.length > 0);
      const pending = pendingHttp.find((capture) => capture.body.length > 0);
      if (!stored && !pending) break;
      const oldest = !stored ? pending! : !pending || stored.timestamp <= pending.timestamp ? stored : pending;
      httpBodyChars -= oldest.body.length;
      oldest.body = '';
      oldest.bodyAvailability = 'truncated';
    }
  }
  const capabilities = ref<PanelCapabilities>({ webRequest: false, capture: false });
  const connected = ref(false);
  const captureState = ref<boolean>();
  let port: ReturnType<typeof browser.runtime.connect> | null = null;
  let portDisconnectHandler: (() => void) | undefined;
  let captureWanted: boolean | undefined;
  let disposed = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  function onMessage(event: unknown) {
    if (disposed) return;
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
        pendingNet.push(net.record);
        scheduleFlush();
      }
      return;
    }
    const e = event as CaptureEvent;
    if (!e?.type || !e.kind) return;
    // 规则执行失败：不进表格，单独列在工具栏的失败记录里
    if (e.kind === 'rule') {
      ruleFailures.value.push({
        id: `r-${++seq}`,
        url: e.url,
        pageUrl: e.pageUrl,
        ruleKey: e.ruleKey ?? '',
        schemeId: e.schemeId,
        phase: e.phase === 'mock' || e.phase === 'transform' ? e.phase : 'request',
        outcome: e.outcome === 'skipped' ? 'skipped' : 'rolled-back',
        message: e.message ?? '',
        timestamp: e.timestamp,
      });
      if (ruleFailures.value.length > RULE_FAILURE_LIMIT) {
        ruleFailures.value.splice(0, ruleFailures.value.length - RULE_FAILURE_LIMIT);
      }
      return;
    }
    if (e.kind === 'ws' || e.kind === 'ws-state') {
      const key = e.connectionId ?? 'unknown';
      let group = wsIndex.get(key);
      if (!group) {
        const created: WsGroup = {
          id: key,
          url: e.url,
          pageUrl: e.pageUrl,
          frames: [],
          startedAt: e.timestamp,
          closed: false,
          sent: 0,
          received: 0,
          mock: false,
          uniformUrl: true,
        };
        wsGroups.value.push(created);
        // 必须回取数组里的响应式代理再入索引：直接存原始对象的话，
        // 后续 group.frames.push 不触发 Vue 更新，面板会完全不刷新。
        group = wsGroups.value[wsGroups.value.length - 1]!;
        wsIndex.set(key, group);
        if (wsGroups.value.length > WS_GROUP_LIMIT) {
          const oldest = wsGroups.value.shift()!;
          wsIndex.delete(oldest.id);
          for (const item of oldest.frames) wsBytes -= item.body.length;
        }
      }
      const body = e.body ?? '';
      wsBytes += body.length;
      group.frames.push({
        id: `f-${++seq}`,
        connectionId: key,
        url: e.url,
        pageUrl: e.pageUrl,
        direction: e.direction ?? 'recv',
        body,
        isBase64: e.isBase64 ?? false,
        timestamp: e.timestamp,
        mock: e.mock === true,
      });
      if (e.mock) {
        group.mock = true;
      }
      if (e.url !== group.url) {
        group.uniformUrl = false;
      }
      if (e.direction === 'send') {
        group.sent += 1;
      } else if (e.direction === 'recv') {
        group.received += 1;
      } else if (e.direction === 'close') {
        group.closed = true;
      }
      // 往返计数表示连接生命周期累计帧数，不随历史正文裁剪回退。
      // 按字节数裁剪：从最早的连接开始丢最旧的帧
      while (wsBytes > WS_BYTE_LIMIT) {
        const target = wsGroups.value.find((g) => g.frames.length > 0);
        if (!target) break;
        const dropped = target.frames.shift()!;
        wsBytes -= dropped.body.length;
      }
    } else if (e.kind === 'sse') {
      const key = e.connectionId ? `${e.url}::${e.connectionId}` : e.url;
      let group = sseIndex.get(key);
      if (!group) {
        const created: SseGroup = {
          id: key,
          url: e.url,
          pageUrl: e.pageUrl,
          connectionId: e.connectionId,
          events: [],
          startedAt: e.timestamp,
          lastAt: e.timestamp,
          ordinal: 1,
          duplicated: false,
          totalEvents: 0,
        };
        sseGroups.value.push(created);
        // 必须回取数组里的响应式代理再入索引：直接存原始对象的话，
        // 后续 group.events.push 不触发 Vue 更新，面板会完全不刷新。
        group = sseGroups.value[sseGroups.value.length - 1]!;
        sseIndex.set(key, group);
        if (sseGroups.value.length > SSE_GROUP_LIMIT) {
          // 丢弃最早的连接（连同其事件与字节计数）
          const oldest = sseGroups.value.shift()!;
          sseIndex.delete(oldest.id);
          for (const item of oldest.events) sseBytes -= item.body.length;
        }
        refreshDuplicates();
      }
      group.lastAt = e.timestamp;
      if (e.sseState) {
        group.state = e.sseState;
      } else {
        // totalEvents 是连接累计事件数，events 只保留当前窗口内的正文。
        group.totalEvents += 1;
        if (!group.state || group.state === 'connecting') {
          group.state = 'open';
        }
        const body = e.body ?? '';
        sseBytes += body.length;
        group.events.push({
          id: `s-${++seq}`,
          url: e.url,
          pageUrl: e.pageUrl,
          connectionId: e.connectionId,
          eventName: e.eventName ?? 'message',
          body,
          timestamp: e.timestamp,
        });
        // 按字节数裁剪：从最早的连接开始丢最旧的事件
        while (sseBytes > SSE_BYTE_LIMIT) {
          const target = sseGroups.value.find((g) => g.events.length > 0);
          if (!target) break;
          const dropped = target.events.shift()!;
          sseBytes -= dropped.body.length;
        }
      }
    } else if (e.kind === 'http') {
      const receivedBody = e.body ?? '';
      const body = receivedBody.slice(0, HTTP_BODY_CHAR_LIMIT);
      pendingHttp.push({
        id: `h-${++seq}`,
        url: e.url,
        method: (e.method ?? 'GET').toUpperCase(),
        transport: e.transport ?? '',
        status: e.status ?? 0,
        body,
        isBase64: e.isBase64 ?? false,
        mime: e.mime ?? '',
        timestamp: e.timestamp,
        pageUrl: e.pageUrl,
        bodyAvailability:
          typeof e.body !== 'string'
            ? 'unavailable'
            : receivedBody.length > HTTP_BODY_CHAR_LIMIT
              ? 'truncated'
              : receivedBody.length
                ? 'available'
                : 'empty',
        mock: e.mock === true,
      });
      httpBodyChars += body.length;
      trimHttpBodies();
      scheduleFlush();
    }
  }

  /**
   * 重算「同一 URL 的多条连接」标记。只在连接数变化时跑（O(连接数)），
   * 不再每帧重跑。
   */
  function refreshDuplicates(): void {
    const counts = new Map<string, number>();
    for (const g of sseGroups.value) counts.set(g.url, (counts.get(g.url) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const g of sseGroups.value) {
      g.duplicated = (counts.get(g.url) ?? 1) > 1;
      const next = (seen.get(g.url) ?? 0) + 1;
      seen.set(g.url, next);
      g.ordinal = next;
    }
  }

  function connect() {
    clearTimeout(reconnectTimer);
    if (disposed || port) return;
    try {
      const nextPort = browser.runtime.connect({ name: 'ajax-tools-devtools' });
      port = nextPort;
      nextPort.onMessage.addListener(onMessage);
      const onDisconnect = () => {
        if (port !== nextPort) return;
        nextPort.onMessage.removeListener(onMessage);
        nextPort.onDisconnect.removeListener(onDisconnect);
        portDisconnectHandler = undefined;
        connected.value = false;
        port = null;
        clearTimeout(reconnectTimer);
        if (!disposed) {
          reconnectTimer = setTimeout(connect, 500);
        }
      };
      portDisconnectHandler = onDisconnect;
      nextPort.onDisconnect.addListener(onDisconnect);
      if (captureWanted !== undefined) {
        nextPort.postMessage({ type: 'ajaxTools_capture_toggle', on: captureWanted });
      }
      connected.value = true;
    } catch {
      const failedPort = port;
      port = null;
      try {
        failedPort?.disconnect();
      } catch {
        /* noop */
      }
      connected.value = false;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 1000);
    }
  }
  onMounted(connect);

  onBeforeUnmount(() => {
    disposed = true;
    clearTimeout(reconnectTimer);
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    pendingHttp.length = 0;
    pendingNet.length = 0;
    httpCaptures.value = [];
    netRecords.value = [];
    ruleFailures.value = [];
    wsGroups.value = [];
    wsIndex.clear();
    wsBytes = 0;
    sseGroups.value = [];
    sseIndex.clear();
    sseBytes = 0;
    if (port) {
      port.onMessage.removeListener(onMessage);
      if (portDisconnectHandler) {
        port.onDisconnect.removeListener(portDisconnectHandler);
      }
    }
    try {
      port?.disconnect();
    } catch {
      /* noop */
    }
    port = null;
    portDisconnectHandler = undefined;
  });

  /**
   * 按 URL 找最近的 HTTP 捕获。
   * 以前用 url.includes() 双向模糊匹配，同域相似接口（/api/user 与 /api/user/list）会串 body，
   * 这里改成精确匹配 + 可选 method。
   */
  function findHttpBody(url: string, method?: string): HttpCapture | undefined {
    const wantMethod = method?.toUpperCase();
    const matches = (capture: HttpCapture): boolean =>
      capture.url === url && (!wantMethod || capture.method === wantMethod);
    // 先查还没 flush 的新记录（它们比已落库的更新），再查已落库的
    for (let i = pendingHttp.length - 1; i >= 0; i -= 1) {
      if (matches(pendingHttp[i]!)) return pendingHttp[i];
    }
    for (let i = httpCaptures.value.length - 1; i >= 0; i -= 1) {
      if (matches(httpCaptures.value[i]!)) return httpCaptures.value[i];
    }
    return undefined;
  }

  function clearAll() {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    pendingHttp.length = 0;
    pendingNet.length = 0;
    httpBodyChars = 0;
    wsGroups.value = [];
    wsIndex.clear();
    wsBytes = 0;
    sseGroups.value = [];
    sseIndex.clear();
    sseBytes = 0;
    httpCaptures.value = [];
    netRecords.value = [];
    ruleFailures.value = [];
  }

  function clearRuleFailures(): void {
    ruleFailures.value = [];
  }

  /** 通知 background 开/关该 tab 的捕获（叠加在面板连接状态之上） */
  function setCapture(on: boolean) {
    captureWanted = on;
    try {
      port?.postMessage({ type: 'ajaxTools_capture_toggle', on });
    } catch {
      /* noop */
    }
  }

  return {
    sseGroups,
    httpCaptures,
    netRecords,
    ruleFailures,
    capabilities,
    wsGroups,
    connected,
    captureState,
    findHttpBody,
    clearAll,
    clearRuleFailures,
    setCapture,
  };
}
