import { StorageKey, getState, migrateLegacyStorage } from '../utils/storage';
import { setupCaptureBus } from '../utils/capture/bus';
import { setupNetObserver } from '../utils/capture/netObserver';
import { bytesToBase64 } from '../lib/ajaxInterceptor/utils/encoding';
import { nextIframeVisible } from '../utils/ui/sidePanel';

/** 设置工具栏徽标（ON/OFF） */
function setSwitchBadge(on: boolean): void {
  browser.action.setBadgeText({ text: on ? 'ON' : 'OFF' });
  browser.action.setBadgeTextColor?.({ color: on ? '#ffffff' : '#333333' });
  browser.action.setBadgeBackgroundColor({ color: on ? '#4480f7' : '#bfbfbf' });
}

export default defineBackground(() => {
  // 启动时迁移旧版被 Vue Proxy 写坏的规则数据（{"0":...} → 数组），不依赖页面刷新
  void migrateLegacyStorage();

  setupCaptureBus();
  // webRequest 观察者：给 U-Network 的 HTTP 表格提供元数据（面板不在 DevTools 时也能有数据）
  setupNetObserver();

  // 按需提供二进制文件：content → pageScript 拦截时请求，从 IDB 读 Blob 转 ArrayBuffer 返回
  browser.runtime.onMessage.addListener((message: unknown) => {
    const msg = message as { type?: string; key?: string };
    if (msg?.type !== 'ajaxTools_getBlob' || !msg.key) return undefined;
    const key = msg.key;
    // 用原生 IDB 直读，避免 responseCache 缓存的 dbPromise 跨上下文失效
    return new Promise((resolve) => {
      const req = indexedDB.open('ajax-tools-response-cache');
      req.onerror = () => resolve({ base64: null, mime: '' });
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('entries')) { db.close(); resolve({ base64: null, mime: '' }); return; }
        const get = db.transaction('entries', 'readonly').objectStore('entries').get(key);
        get.onerror = () => { db.close(); resolve({ base64: null, mime: '' }); };
        get.onsuccess = () => {
          const entry = get.result as { blob?: Blob; mime?: string } | undefined;
          if (!entry?.blob) { db.close(); resolve({ base64: null, mime: '' }); return; }
          // 读取为 ArrayBuffer → base64 字符串跨 world 传输（二进制结构化克隆在 content→MAIN 会丢类型）
          entry.blob.arrayBuffer().then((buffer) => {
            db.close();
            resolve({ base64: bytesToBase64(buffer), mime: entry.mime ?? '' });
          }).catch(() => { db.close(); resolve({ base64: null, mime: '' }); });
        };
      };
    });
  });

  // 点击图标：切换右侧规则侧栏（需求 #4：点开、再点关）。
  // 可见性以 storage.iframeVisible 为准（content 每次开合都会写），
  // 页面不接受注入（chrome://、扩展商店、PDF 阅读器、content script 尚未注入等）时，
  // 退回打开完整配置页 —— 侧栏里的「打开新标签页」图标也仍然指向 main.html。
  browser.action.onClicked.addListener((tab) => {
    const tabId = tab.id;
    if (tabId === undefined) return;
    void (async () => {
      const current = (await browser.storage.local.get(StorageKey.iframeVisible)) as { iframeVisible?: boolean };
      const next = nextIframeVisible(current.iframeVisible);
      try {
        await browser.tabs.sendMessage(tabId, { type: 'iframeToggle', iframeVisible: next });
      } catch {
        void browser.tabs.create({ url: browser.runtime.getURL('/main.html') });
      }
    })();
  });

  // 初始化徽标
  void getState(['ajaxToolsSwitchOn']).then((state) => setSwitchBadge(state.ajaxToolsSwitchOn));

  // 开关变化时更新徽标
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    const change = changes[StorageKey.ajaxToolsSwitchOn];
    if (change) setSwitchBadge(change.newValue as boolean);
  });
});
