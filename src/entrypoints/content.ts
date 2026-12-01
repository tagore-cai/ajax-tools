import { createApp } from 'vue';
import ActionBar from '../components/content/ActionBar.vue';
import { PAGE_SYNC_KEYS, StorageKey, getState } from '../utils/storage';
import { broadcastPageStateFromStorage, postToPageScript } from '../utils/messaging';
import { assetUrl } from '../utils/runtime';

/** 扩展重载后旧 content script 的 runtime 会失效；访问 .id 会抛错，用它探测 */
function isRuntimeAlive(): boolean {
  try { return !!browser.runtime?.id; } catch { return false; }
}

/** 注入到宿主页面的面板样式（迁移自原项目 content 脚本，必须运行时注入而非扩展 CSS） */
const ACTION_BAR_CSS = `
.ajax-interceptor-container {
  display: flex;
  flex-direction: column;
  height: 100% !important;
  width: 580px !important;
  min-width: 1px !important;
  position: fixed !important;
  inset: 0px 0px auto auto !important;
  z-index: 2147483647 !important;
  transform: translateX(0px) !important;
  transition: all 0.4s ease 0s !important;
  box-shadow: rgba(0, 0, 0, 0.12) 0px 0px 15px 2px !important;
  background: #fff;
  overflow: hidden;
}
.ajax-interceptor-action-bar {
  height: 40px;
  min-height: 40px;
  padding: 0 12px 0 8px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.ajax-interceptor-iframe {
  border: none;
  height: calc(100% - 40px);
  width: 100%;
  border-top: 1px solid #d1d3d8;
}
.ajax-interceptor-icon { cursor: pointer; position: relative; }
.ajax-interceptor-new::after {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ff0000;
  position: absolute;
  right: -2px;
  top: -2px;
}
.ajax-interceptor-mr-8 { margin-right: 8px; }
.ajax-interceptor-toggle {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 10px;
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
  user-select: none;
  color: #fff;
  background: #18a058;
}
.ajax-interceptor-toggle.off { background: #9aa0a6; }
`;

/** 读取"仅顶层注入"开关 */
async function isTopLevelOnly(): Promise<boolean> {
  const result = (await browser.storage.local.get(StorageKey.ajaxToolsTopLevelOnly)) as Record<string, unknown>;
  return (result[StorageKey.ajaxToolsTopLevelOnly] as boolean) ?? true;
}

/** 注入 <script src>；返回节点以便监听 load。root 可指定注入到某个 iframe 内 */
async function injectScript(
  path: string,
  root: Document = document,
  win: Window = window,
): Promise<HTMLScriptElement | undefined> {
  if (win.self !== win.top && (await isTopLevelOnly())) return;
  const script = root.createElement('script');
  script.src = assetUrl(path);
  (root.head ?? root.documentElement).appendChild(script);
  return script;
}

async function injectCss(path: string, root: Document = document, win: Window = window): Promise<void> {
  if (win.self !== win.top && (await isTopLevelOnly())) return;
  const link = root.createElement('link');
  link.rel = 'stylesheet';
  link.href = assetUrl(path);
  (root.head ?? root.documentElement).appendChild(link);
}

function injectStyle(css: string, root: Document = document, win: Window = window): void {
  if (win.self !== win.top) return;
  const style = root.createElement('style');
  style.textContent = css;
  (root.head ?? root.documentElement).appendChild(style);
}

/** 页面脚本加载完成后，把当前拦截状态同步给 MAIN world 脚本 */
function onPageScriptLoaded(script: HTMLScriptElement | undefined, target: Window): void {
  if (!script) return;
  script.addEventListener('load', () => {
    if (!isRuntimeAlive()) return; // 扩展已重载，旧 content script 不再工作
    void broadcastPageStateFromStorage(target).catch(() => {});
    // 若 U-Network 面板已连接（面板先开、页面后刷新的场景），主动开启捕获
    try {
      void browser.runtime.sendMessage({ type: 'ajaxTools_capture_query' })
        .then((resp: unknown) => {
          if ((resp as { on?: boolean } | undefined)?.on) {
            postToPageScript('ajaxToolsCaptureOn', true, target);
          }
        })
        .catch(() => {});
    } catch { /* 扩展上下文已失效，忽略 */ }
  });
}

/* ---------------- 面板 DOM 操作（Vue 通过 emit 调用这些函数） ---------------- */

function setContainerTransform(container: HTMLElement, visible: boolean): void {
  container.style.setProperty(
    'transform',
    visible ? 'translateX(0)' : 'translateX(calc(100% + 20px))',
    'important',
  );
  syncIframeVisible(visible);
}

/**
 * 面板可见状态落库：iframeVisible 的唯一语义是「容器当前是否可见（true=可见）」。
 * 所有改动容器显示/隐藏的地方都必须经过 setContainerTransform，别再单独写这个键，
 * 否则又会出现「关闭时写 true」这种与实际状态相反的记录。
 */
function syncIframeVisible(visible: boolean): void {
  void browser.storage.local.set({ [StorageKey.iframeVisible]: visible });
}

function onZoom(container: HTMLElement, small: boolean): void {
  if (small) {
    container.style.setProperty('height', '40px', 'important');
    setTimeout(() => container.style.setProperty('width', '180px', 'important'), 400);
  } else {
    container.style.setProperty('width', '580px', 'important');
    setTimeout(() => container.style.setProperty('height', '100%', 'important'), 400);
  }
}

function onTheme(container: HTMLElement, mode: 'light' | 'dark'): void {
  container.style.setProperty('filter', mode === 'dark' ? 'invert(1)' : 'none');
  browser.storage.local.set({ [StorageKey.ajaxToolsSkin]: mode });
}

/** 画中画：把 iframe 搬移到 Document PiP 窗口，关闭时再搬回容器 */
async function openPictureInPicture(container: HTMLElement, iframe: HTMLIFrameElement): Promise<void> {
  const pip = (window as unknown as {
    documentPictureInPicture?: { requestWindow: (o: object) => Promise<Window> };
  }).documentPictureInPicture;
  if (!pip) {
    alert('Your browser does not currently support documentPictureInPicture. Enable it at chrome://flags/#document-picture-in-picture-api and use HTTPS/localhost.');
    return;
  }
  browser.storage.local.set({ [StorageKey.ajaxToolsPipBtnNewHideFlag]: true });
  const pipWindow = await pip.requestWindow({ width: 580, height: 680 });
  const allCSS = [...document.styleSheets]
    .map((sheet) => {
      try {
        return [...sheet.cssRules].map((r) => r.cssText).join('');
      } catch {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href ?? '';
        pipWindow.document.head.appendChild(link);
        return '';
      }
    })
    .filter(Boolean)
    .join('\n');
  const style = pipWindow.document.createElement('style');
  style.textContent = allCSS;
  pipWindow.document.head.appendChild(style);
  [...document.scripts].forEach((v) => {
    const script = pipWindow.document.createElement('script');
    script.src = v.src;
    script.type = v.type;
    pipWindow.document.head.appendChild(script);
  });
  pipWindow.document.body.append(iframe);
  setContainerTransform(container, false);
  iframe.style.setProperty('height', '100%');
  pipWindow.addEventListener('pagehide', () => {
    setContainerTransform(container, true);
    iframe.style.setProperty('height', 'calc(100% - 40px)');
    container.appendChild(iframe);
  });
}

/** 在容器里挂载 Vue 操作栏 */
function mountActionBar(header: HTMLElement, container: HTMLElement, iframe: HTMLIFrameElement): void {
  createApp(ActionBar, {
    onClose: () => {
      setContainerTransform(container, false);
    },
    onZoom: (small: boolean) => onZoom(container, small),
    onPip: () => void openPictureInPicture(container, iframe),
    onTheme: (mode: 'light' | 'dark') => onTheme(container, mode),
    onDiscussions: () => window.open('https://github.com/PengChen96/ajax-tools/discussions'),
    onCodenet: () => {
      window.open(assetUrl('dnr.html'));
      browser.storage.local.set({ [StorageKey.ajaxToolsCodeNetBtnNewHideFlag]: true });
    },
    onNewtab: () => window.open(assetUrl('main.html')),
  }).mount(header);
}

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_start',
  allFrames: true,
  main() {
    // 注意：iframeVisible 的语义是「右侧面板容器当前是否可见」，不是「是否已注入」。
    // 容器在下面创建时是隐藏的，所以这里不做无条件 true 写入（旧代码写 true，
    // 与容器实际状态相反，任何读取方都会被误导）。

    async function injectContent(): Promise<void> {
      injectStyle(ACTION_BAR_CSS);
      await injectCss('icons/iconfont/iconfont.css');
      await injectScript('mock.js');
      const pageScript = await injectScript('pageScript.js');
      onPageScriptLoaded(pageScript, window);
    }
    void injectContent();

    // 监听动态插入的 iframe，向其中注入拦截脚本
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeName !== 'IFRAME') continue;
          const iframe = node as HTMLIFrameElement;
          const run = () => {
            const doc = iframe.contentDocument;
            const win = iframe.contentWindow;
            if (!doc || !win) return;
            void (async () => {
              try {
                await injectScript('mock.js', doc, win);
                const pageScript = await injectScript('pageScript.js', doc, win);
                if (pageScript) {
                  pageScript.addEventListener('load', () => void broadcastPageStateFromStorage(win));
                }
              } catch (err) {
                console.error('[Ajax Tools] Failed to inject scripts into iframe:', err);
              }
            })();
          };
          if (iframe.contentDocument?.readyState === 'complete') run();
          else iframe.addEventListener('load', run);
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });

    // 仅在顶层页面渲染右侧面板容器
    if (window.self === window.top) {
      document.onreadystatechange = () => {
        if (document.readyState !== 'complete') return;
        void mountPanel();
      };
    }

    /**
     * 挂载右侧面板容器。
     * 初始可见性沿用上次的状态：从 U-Network 打开过侧栏后，刷新 / 换页仍然展开；
     * 用户关掉之后也不会自己弹回来（关闭时 setContainerTransform 会把状态写回去）。
     */
    async function mountPanel(): Promise<void> {
      const { iframeVisible } = await getState(['iframeVisible']);
      const container = document.createElement('div');
      container.className = 'ajax-interceptor-container';
      setContainerTransform(container, iframeVisible);

      const actionBarHost = document.createElement('div');
      container.appendChild(actionBarHost);
      const iframe = document.createElement('iframe');
      iframe.src = assetUrl('main.html');
      iframe.className = 'ajax-interceptor-iframe';
      container.appendChild(iframe);
      document.body?.appendChild(container);

      mountActionBar(actionBarHost, container, iframe);

      browser.runtime.onMessage.addListener((request: unknown, _sender, sendResponse) => {
        const msg = request as { type?: string; iframeVisible?: boolean };
        if (msg.type === 'iframeToggle') {
          const visible = msg.iframeVisible ?? false;
          setContainerTransform(container, visible);
          // 回包给的是「现在是否可见」。老代码回的是 !visible（下次切换的目标值），
          // 调用方误当成当前状态落库，才出现「打开侧栏存 false」这种反的记录。
          sendResponse({ iframeVisible: visible });
          return true;
        }
        return undefined;
      });
    }

    // 接收 background 的捕获开关指令（由 U-Network 面板连接状态驱动），转给 pageScript
    browser.runtime.onMessage.addListener((request: unknown, _sender, sendResponse) => {
      const msg = request as { type?: string; on?: boolean };
      // 面板握手：能收到这条说明本页 hook 已注入（页面类型不支持时这条消息根本到不了）。
      // 必须用 sendResponse 回包并 return true —— Chrome 里「返回值即响应」只在 Firefox 生效。
      if (msg?.type === 'ajaxTools_capability_ping') {
        sendResponse({ ready: true });
        return true;
      }
      if (msg?.type !== 'ajaxTools_capture_control') return undefined;
      postToPageScript('ajaxToolsCaptureOn', !!msg.on);
      return undefined;
    });

    // 转发 pageScript 的捕获事件（SSE/WS/二进制 body）给 background → devtools 面板
    window.addEventListener('message', (event: MessageEvent) => {
      // 扩展重载后 runtime 失效：直接忽略，避免 Extension context invalidated 报错
      if (!isRuntimeAlive()) return;
      const data = event.data;
      // pageScript 主动报就绪 → 同步初始状态（避免 load 事件竞态导致规则丢失）
      if (data?.type === 'ajaxTools' && data?.to === 'content' && data?.action === 'ready') {
        // 扩展重载后旧 content script 的 runtime 上下文失效，必须兜底避免 unhandled rejection
        void broadcastPageStateFromStorage(window).catch(() => {});
        return;
      }
      // pageScript 请求二进制 Blob → 经 background 从 IDB 取，再结构化克隆回传
      if (data?.type === 'ajaxTools_blob_request' && typeof data.key === 'string') {
        // context invalidated 时 sendMessage 会同步抛错，需 try/catch + .catch 双保险
        try {
          void browser.runtime.sendMessage({ type: 'ajaxTools_getBlob', key: data.key })
            .then((resp: unknown) => {
              const r = resp as { base64?: string | null; mime?: string };
              // 二进制走 base64 字符串跨 world（ArrayBuffer/Blob 结构化克隆会丢类型）
              window.postMessage({
                type: 'ajaxTools_blob_response',
                requestId: data.requestId,
                base64: r?.base64 ?? null,
                mime: r?.mime ?? '',
              }, '*');
            })
            .catch(() => {
              window.postMessage({
                type: 'ajaxTools_blob_response',
                requestId: data.requestId,
                base64: null,
                mime: '',
              }, '*');
            });
        } catch { /* 扩展上下文已失效，忽略 */ }
        return;
      }
      if (data?.type !== 'ajaxTools_capture') return;
      try {
        void browser.runtime.sendMessage({
          type: 'ajaxTools_capture_forward',
          tabId: undefined, // background 用 sender.tab.id 补齐
          event: data,
        }).catch(() => {});
      } catch { /* 扩展上下文已失效，忽略 */ }
    });

    browser.storage.onChanged.addListener((changes, namespace) => {
      if (namespace !== 'local') return;
      for (const key of PAGE_SYNC_KEYS) {
        if (changes[key]) postToPageScript(key, changes[key].newValue);
      }
    });
  },
});
