/**
 * 捕获事件总线（background 侧）：把 content script 上报的捕获事件
 * 按 tabId 路由给已连接的 devtools 面板（通过 runtime.connect port）。
 */
import { browser } from 'wxt/browser';
import type { CaptureEvent, NetObservedRecord } from './types';
import { pruneExpired } from '../storage/responseCache';
import { isNetObserverAvailable } from './capabilities';
import { StorageKey } from '../storage';

interface CaptureMessage {
  type: 'ajaxTools_capture_forward';
  tabId: number;
  event: CaptureEvent;
}
interface CaptureQuery {
  type: 'ajaxTools_capture_query';
}

type DevtoolsPort = ReturnType<typeof browser.runtime.connect>;
/** tabId → devtools 面板端口集合 */
const panelPorts = new Map<number, Set<DevtoolsPort>>();
/** tabId → 用户是否想捕获（录制开关；缺省视为 false，即打开面板默认暂停） */
const captureWanted = new Map<number, boolean>();
/**
 * 网络元数据来源偏好：'capture' 表示用户主动关掉了 webRequest 观察
 * （MV3 下它每条 xhr 都会唤醒 service worker，重站点上这是实打实的开销）。
 */
let metaSource: 'auto' | 'capture' = 'auto';

/** 重新计算某 tab 是否应捕获：面板连接 且 用户显式开启了录制 */
function syncCapture(tabId: number): void {
  const connected = !!panelPorts.get(tabId)?.size;
  const wanted = captureWanted.get(tabId) === true;
  const on = connected && wanted;
  for (const port of panelPorts.get(tabId) ?? []) {
    try {
      port.postMessage({ type: 'ajaxTools_capture_state', on });
    } catch {
      /* 面板已关闭 */
    }
  }
  void browser.tabs.sendMessage(tabId, { type: 'ajaxTools_capture_control', on }).catch(() => {});
}

/**
 * 该 tab 当前是否处于「录制中且面板在线」。
 * webRequest 观察者每收到一条请求都会查一次，避免关掉录制后还在后台攒数据。
 */
export function isObserving(tabId: number): boolean {
  if (tabId === undefined || tabId < 0) return false;
  if (metaSource === 'capture') return false;
  return !!panelPorts.get(tabId)?.size && captureWanted.get(tabId) === true;
}

/** 读取并持续跟踪「网络元数据来源」偏好（background 侧） */
function bindMetaSource(): void {
  void browser.storage.local
    .get(StorageKey.unetworkMetaSource)
    .then((value) => {
      metaSource = value[StorageKey.unetworkMetaSource] === 'capture' ? 'capture' : 'auto';
    })
    .catch(() => {
      /* 读不到就用默认 */
    });
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    const change = changes[StorageKey.unetworkMetaSource];
    if (change) {
      metaSource = change.newValue === 'capture' ? 'capture' : 'auto';
    }
  });
}

/** 把一条网络观察记录广播给该 tab 的所有面板（webRequest 观察者调用） */
export function broadcastNetRecord(tabId: number, record: NetObservedRecord): void {
  if (!isObserving(tabId)) return;
  const ports = panelPorts.get(tabId);
  if (!ports?.size) return;
  for (const port of ports) {
    try {
      port.postMessage({ type: 'ajaxTools_net', record });
    } catch {
      /* 面板已关闭 */
    }
  }
}

/**
 * 面板握手：告诉它这套环境实际能用哪些数据源。
 * webRequest 由 background 自己判定；页面 hook 要问一下 content script（同 tab 的其它页面类型会失败）。
 */
async function reportCapabilities(tabId: number, port: DevtoolsPort): Promise<void> {
  let capture = false;
  try {
    const reply = (await browser.tabs.sendMessage(tabId, { type: 'ajaxTools_capability_ping' })) as
      { ready?: boolean } | undefined;
    capture = reply?.ready === true;
  } catch {
    capture = false;
  }
  try {
    port.postMessage({
      type: 'ajaxTools_capabilities',
      capabilities: { webRequest: isNetObserverAvailable(), capture },
    });
  } catch {
    /* 面板已关闭 */
  }
}

/** 在 background 启动时调用 */
export function setupCaptureBus(): void {
  bindMetaSource();
  // 持久化 body 的 TTL 兜底清理
  void pruneExpired().catch(() => {});

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const msg = message as CaptureMessage | CaptureQuery;
    // 页面加载后查询：该 tab 是否已有 U-Network 面板连接（面板先开、页面后刷新的场景）
    if ((msg as CaptureQuery)?.type === 'ajaxTools_capture_query') {
      const tabId = sender.tab?.id;
      const on = tabId !== undefined && !!panelPorts.get(tabId)?.size && captureWanted.get(tabId) === true;
      sendResponse({ on });
      return undefined;
    }
    // 接收 content script 上报，转发给对应 tab 的 devtools 面板
    if ((msg as CaptureMessage)?.type !== 'ajaxTools_capture_forward') return;
    const forward = msg as CaptureMessage;
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    if (captureWanted.get(tabId) !== true) return;
    const ports = panelPorts.get(tabId);
    if (!ports?.size) return;
    for (const port of ports) {
      try {
        port.postMessage(forward.event);
      } catch {
        /* 面板已关闭 */
      }
    }
    return undefined;
  });

  // devtools 面板连接（URL 带 tabId 参数）
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'ajax-tools-devtools') return;
    let tabId: number | undefined;
    try {
      const parsed = Number(new URL(port.sender?.url ?? '').searchParams.get('tabId'));
      if (Number.isFinite(parsed) && parsed > 0) {
        tabId = parsed;
      }
    } catch {
      /* noop */
    }
    if (tabId === undefined) return;
    if (!panelPorts.has(tabId)) {
      panelPorts.set(tabId, new Set());
    }
    const set = panelPorts.get(tabId)!;
    set.add(port);
    // 面板连上 → 按当前录制意愿决定是否开启捕获
    syncCapture(tabId);
    void reportCapabilities(tabId, port);

    // 面板内录制开关：更新意愿并重新计算
    port.onMessage.addListener((message: unknown) => {
      const m = message as { type?: string; on?: boolean };
      if (m?.type !== 'ajaxTools_capture_toggle') return;
      captureWanted.set(tabId, !!m.on);
      syncCapture(tabId);
    });

    port.onDisconnect.addListener(() => {
      set.delete(port);
      // 最后一个面板断开 → 关闭该 tab 的捕获（不再无谓监听）
      if (!set.size) {
        panelPorts.delete(tabId);
        captureWanted.delete(tabId);
        syncCapture(tabId);
      }
    });
  });
}
