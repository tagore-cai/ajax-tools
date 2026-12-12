import { createApp } from 'vue';
import type { RuleFailure } from '../types';
import ActionBar from '../views/content/ActionBar.vue';
import { PAGE_SYNC_KEYS, StorageKey } from '../utils/storage';
import { broadcastPageStateFromStorage, postCaptureControl, postToPageScript } from '../utils/pageMessaging';
import { assetUrl } from '../utils/runtime';

/** 扩展重载后旧 content script 的 runtime 会失效；访问 .id 会抛错，用它探测 */
function isRuntimeAlive(): boolean {
  try {
    return !!browser.runtime?.id;
  } catch {
    return false;
  }
}

/**
 * 规则执行失败的转发（pageScript → background）。
 * 一个出错的选择器脚本可能让每个请求都失败一次，所以按「规则 + 方案 + 阶段」合并，最多每秒发一条消息。
 */
const pendingRuleFailures = new Map<string, RuleFailure>();
let ruleFailureTimer: ReturnType<typeof setTimeout> | null = null;

function forwardRuleFailure(failure: RuleFailure): void {
  if (!failure || typeof failure.ruleKey !== 'string' || !failure.ruleKey) return;
  const url = typeof failure.url === 'string' ? failure.url : '';
  pendingRuleFailures.set(`${failure.ruleKey}:${failure.schemeId ?? ''}:${failure.phase}`, {
    ruleKey: failure.ruleKey,
    schemeId: typeof failure.schemeId === 'string' ? failure.schemeId : undefined,
    phase: failure.phase === 'mock' || failure.phase === 'transform' ? failure.phase : 'request',
    outcome: failure.outcome === 'skipped' ? 'skipped' : 'rolled-back',
    message: String(failure.message ?? '').slice(0, 300),
    url: url.slice(0, 500),
    at: Date.now(),
  });
  if (ruleFailureTimer) return;
  ruleFailureTimer = setTimeout(() => {
    ruleFailureTimer = null;
    const failures = [...pendingRuleFailures.values()];
    pendingRuleFailures.clear();
    if (!failures.length || !isRuntimeAlive()) return;
    try {
      void browser.runtime.sendMessage({ type: 'ajaxTools_rule_failures', failures }).catch(() => undefined);
    } catch {
      /* 扩展上下文已失效，忽略 */
    }
  }, 1000);
}

/** 注入到宿主页面的面板样式（迁移自原项目 content 脚本，必须运行时注入而非扩展 CSS） */
const ACTION_BAR_CSS = `
/* 宿主页面上的右侧拦截面板：动作条 + iframe。
   配色由容器上的 data-at-skin 驱动，iframe 内部自己渲染主题；不再对容器做 filter: invert()。 */
.ajax-interceptor-container {
  --abar-bg: #ffffff;
  --abar-border: #e6e9ef;
  --abar-text: #1b2330;
  --abar-muted: #8a92a3;
  --abar-hover: #f4f6f9;
  --abar-green: #0f9d58;
  --abar-green-soft: #eafaf1;
  --abar-green-border: #b7ebd0;
  display: flex;
  flex-direction: column;
  height: 100% !important;
  width: min(580px, 100vw) !important;
  min-width: 1px !important;
  position: fixed !important;
  inset: 0px 0px auto auto !important;
  z-index: 2147483647 !important;
  transform: translateX(0px) !important;
  transition: transform .28s ease, width .3s ease, height .3s ease !important;
  box-shadow: rgba(15, 23, 42, .16) 0 0 0 1px, rgba(15, 23, 42, .18) 0 8px 32px !important;
  background: var(--abar-bg);
  color: var(--abar-text);
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  font-size: 12px;
  line-height: 1.5;
  overflow: hidden;
}
.ajax-interceptor-container.is-mini {
  border-radius: 8px;
}
.ajax-interceptor-container.is-mini .ajax-interceptor-iframe {
  display: none !important;
}
.ajax-interceptor-container.is-mini .ajax-interceptor-action-bar {
  border-bottom: 0;
  cursor: grab;
  touch-action: none;
}
.ajax-interceptor-container.is-mini .abar-icon,
.ajax-interceptor-container.is-mini .abar-toggle {
  cursor: pointer;
}
.ajax-interceptor-container.is-mini.is-mini-dragging .ajax-interceptor-action-bar {
  cursor: grabbing;
}
.ajax-interceptor-container.is-mini-dragging,
.ajax-interceptor-container.is-mini-dragging * {
  user-select: none !important;
}
.ajax-interceptor-resize {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 4;
  width: 7px;
  cursor: col-resize;
  touch-action: none;
}
.ajax-interceptor-resize::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 2px;
  width: 2px;
  height: 36px;
  margin-top: -18px;
  border-radius: 999px;
  background: var(--abar-border);
  opacity: .65;
  transition: background-color .15s, opacity .15s;
}
.ajax-interceptor-resize:hover::after,
.ajax-interceptor-container.is-resizing .ajax-interceptor-resize::after {
  background: var(--abar-green);
  opacity: 1;
}
.ajax-interceptor-container.is-left-anchor .ajax-interceptor-resize {
  right: 0;
  left: auto;
}
.ajax-interceptor-container.is-left-anchor .ajax-interceptor-resize::after {
  right: 2px;
  left: auto;
}
.ajax-interceptor-container.is-mini .ajax-interceptor-resize {
  display: none;
}
.ajax-interceptor-container.is-resizing,
.ajax-interceptor-container.is-resizing * {
  cursor: col-resize !important;
  user-select: none !important;
}
.ajax-interceptor-container.is-resizing {
  transition: none !important;
}
.ajax-interceptor-container.is-resizing .ajax-interceptor-iframe {
  pointer-events: none;
}
.ajax-interceptor-container[data-at-skin='dark'] {
  --abar-bg: #161a21;
  --abar-border: #272e39;
  --abar-text: #e9ecf2;
  --abar-muted: #8b94a4;
  --abar-hover: #1c2531;
  --abar-green: #4ade80;
  --abar-green-soft: #10261a;
  --abar-green-border: #1f5138;
  box-shadow: rgba(0, 0, 0, .55) 0 0 0 1px, rgba(0, 0, 0, .6) 0 12px 40px !important;
}
.ajax-interceptor-action-bar {
  box-sizing: border-box;
  flex: none;
  height: 38px;
  min-height: 38px;
  padding: 0 8px 0 10px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  background: var(--abar-bg);
  border-bottom: 1px solid var(--abar-border);
  color: var(--abar-text);
}
.abar-left, .abar-right { display: flex; align-items: center; gap: 2px; min-width: 0; }
.abar-left { flex: 1 1 auto; overflow: hidden; }
.abar-right { flex: none; }
.abar-brand { display: inline-flex; align-items: center; gap: 7px; margin-right: 6px; min-width: 0; }
.abar-logo {
  display: inline-flex; align-items: center; justify-content: center;
  flex: none; width: 22px; height: 22px; border-radius: 6px;
  background: #1266d8; color: #fff;
}
.abar-title {
  overflow: hidden; color: var(--abar-text); font-size: 12px; font-weight: 650;
  white-space: nowrap; text-overflow: ellipsis;
}
.abar-toggle {
  display: inline-flex; align-items: center; gap: 5px;
  height: 22px; padding: 0 8px; border: 1px solid var(--abar-green-border); border-radius: 999px;
  background: var(--abar-green-soft); color: var(--abar-green);
  font-size: 10px; font-weight: 700; letter-spacing: .04em; white-space: nowrap; cursor: pointer;
  transition: background-color .15s, border-color .15s, color .15s;
}
.abar-toggle:hover { border-color: var(--abar-green); }
.abar-toggle.off { border-color: var(--abar-border); background: var(--abar-hover); color: var(--abar-muted); }
.abar-toggle-dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.abar-icon {
  position: relative;
  display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px;
  background: transparent; color: var(--abar-muted); cursor: pointer;
  transition: background-color .15s, color .15s;
}
.abar-icon:hover { background: var(--abar-hover); color: var(--abar-text); }
.abar-close:hover { background: rgba(208, 48, 80, .12); color: #d03050; }
.ajax-interceptor-new::after {
  content: '';
  position: absolute; top: 3px; right: 3px;
  width: 5px; height: 5px; border-radius: 50%; background: #f5222d;
  box-shadow: 0 0 0 1px var(--abar-bg);
}
.ajax-interceptor-iframe {
  display: block;
  flex: 1 1 auto;
  border: 0;
  width: 100%;
  height: calc(100% - 38px);
  min-height: 0;
  background: var(--abar-bg);
}
.at-icon { display: inline-block; vertical-align: -.15em; }
.ajax-interceptor-action-bar.is-mini .ajax-interceptor-hide-mini { display: none !important; }
.ajax-interceptor-action-bar.is-mini .abar-secondary { display: none !important; }
.ajax-interceptor-action-bar.is-mini .abar-brand { margin-right: 0; }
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
  });
}

/* ---------------- 面板 DOM 操作（Vue 通过 emit 调用这些函数） ---------------- */

type PanelAnchor = 'left' | 'right';

interface PanelLayout {
  mini: boolean;
  /** 展开态宽度；迷你态仍保留，展开时恢复 */
  width: number;
  /** 迷你态在视口内的位置；展开时用它决定贴左还是贴右 */
  miniX: number;
  miniY: number;
}

const MINI_WIDTH = 180;
const MINI_HEIGHT = 38;
const MIN_WIDTH = 360;

function viewportWidth(): number {
  return Math.max(1, document.documentElement.clientWidth || window.innerWidth || 1);
}

function viewportHeight(): number {
  return Math.max(1, document.documentElement.clientHeight || window.innerHeight || 1);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeWidth(width?: number): number {
  const viewport = viewportWidth();
  const min = Math.min(MIN_WIDTH, viewport);
  return Math.round(clampNumber(width ?? Math.min(580, viewport), min, viewport));
}

function normalizeMiniX(x?: number): number {
  return Math.round(clampNumber(x ?? viewportWidth() - MINI_WIDTH - 12, 0, Math.max(0, viewportWidth() - MINI_WIDTH)));
}

function normalizeMiniY(y?: number): number {
  return Math.round(clampNumber(y ?? 12, 0, Math.max(0, viewportHeight() - MINI_HEIGHT)));
}

function panelAnchor(layout: PanelLayout): PanelAnchor {
  return layout.miniX + MINI_WIDTH / 2 < viewportWidth() / 2 ? 'left' : 'right';
}

function applyPanelGeometry(container: HTMLElement, layout: PanelLayout): void {
  container.classList.toggle('is-mini', layout.mini);
  container.classList.toggle('is-left-anchor', !layout.mini && panelAnchor(layout) === 'left');
  container.style.setProperty('inset', 'auto', 'important');
  if (layout.mini) {
    container.style.setProperty('left', `${layout.miniX}px`, 'important');
    container.style.setProperty('top', `${layout.miniY}px`, 'important');
    container.style.setProperty('right', 'auto', 'important');
    container.style.setProperty('bottom', 'auto', 'important');
    container.style.setProperty('width', `${MINI_WIDTH}px`, 'important');
    container.style.setProperty('height', `${MINI_HEIGHT}px`, 'important');
    return;
  }
  const anchor = panelAnchor(layout);
  container.style.setProperty('left', anchor === 'left' ? '0px' : 'auto', 'important');
  container.style.setProperty('right', anchor === 'right' ? '0px' : 'auto', 'important');
  container.style.setProperty('top', '0px', 'important');
  container.style.setProperty('bottom', 'auto', 'important');
  container.style.setProperty('width', `${layout.width}px`, 'important');
  container.style.setProperty('height', '100%', 'important');
}

function renderContainerTransform(container: HTMLElement, visible: boolean, layout: PanelLayout): void {
  // 展开态贴着视口边缘，按自身宽度移出即可；
  // 迷你态可以停在屏幕任意位置，必须按当前坐标算到最近边的完整距离，
  // 否则在屏幕中间关闭时只会平移 180px，仍然留在视口里（看起来像“没关掉、只动了一点”）。
  let hidden: string;
  if (layout.mini) {
    // 迷你条的实际宽度是 MINI_WIDTH（180），不能用展开态的 layout.width
    const miniWidth = MINI_WIDTH;
    // 往左移出：把右边缘推到视口左侧，距离 = 左边位置 + 迷你宽度 + 20
    // 往右移出：把左边缘推到视口右侧，距离 = 视口宽度 - 左边位置 + 20
    const leftDistance = layout.miniX + miniWidth + 20;
    const rightDistance = viewportWidth() - layout.miniX + 20;
    hidden = leftDistance <= rightDistance ? `translateX(-${leftDistance}px)` : `translateX(${rightDistance}px)`;
  } else {
    // 展开态始终贴左/右边缘，按实际宽度移出即可；这部分沿用原逻辑，不做改动
    hidden = panelAnchor(layout) === 'left' ? 'translateX(calc(-100% - 20px))' : 'translateX(calc(100% + 20px))';
  }
  container.style.setProperty('transform', visible ? 'translateX(0)' : hidden, 'important');
}

function persistPanelContext(patch: {
  visible?: boolean;
  mini?: boolean;
  width?: number;
  miniX?: number;
  miniY?: number;
}): void {
  if (!isRuntimeAlive()) return;
  void browser.runtime
    .sendMessage({
      type: 'ajaxTools_panel_context',
      action: 'set',
      pageUrl: location.href,
      ...patch,
    })
    .catch(() => undefined);
}

function setPanelMini(container: HTMLElement, layout: PanelLayout, visible: boolean, small: boolean): void {
  layout.mini = small;
  layout.width = normalizeWidth(layout.width);
  layout.miniX = normalizeMiniX(layout.miniX);
  layout.miniY = normalizeMiniY(layout.miniY);
  applyPanelGeometry(container, layout);
  renderContainerTransform(container, visible, layout);
  persistPanelContext({
    mini: layout.mini,
    width: layout.width,
    miniX: layout.miniX,
    miniY: layout.miniY,
  });
}

/**
 * 主题只写 data-at-skin，由 CSS 变量切换动作条配色。
 * iframe 里的主面板自己监听 storage 换主题 —— 不能在这里对容器做 filter: invert()，
 * 否则等于把已经反过一次色的面板再翻回去（深色变成"反相浅色"）。
 */
function onTheme(container: HTMLElement, mode: 'light' | 'dark'): void {
  // 落库由 ActionBar 负责；这里只把皮肤挂到宿主容器上，避免一次切换写两次 storage
  container.dataset.atSkin = mode;
}

/**
 * 画中画（独立窗口）：把规则面板搬到 Document PiP 窗口，关闭时搬回宿主页。
 *
 * 两个坑（都踩过）：
 *  1. **不要复制宿主页面的样式表**。过去为了"让 iframe 还是那个 iframe"把 document.styleSheets
 *     全抄进 PiP，结果把站点自己的 html/body 规则（min-width: 980px 之类）也搬了进去：
 *     PiP 窗口只有 580px，iframe 却被拉到 980px，右对齐的工具栏按钮、组头开关、暂停条按钮
 *     全被裁到可视区外，看起来就是"按钮消失了 / 内容高度不对"。
 *     iframe 自己的面板自带完整样式，PiP 文档只需要"撑满 + 不滚动"这几条。
 *  2. iframe 跨文档移动会**重新加载**，postMessage 通知 PiP 形态必然抢跑。改成给 URL 带上
 *     `?pip=1`，重新加载后主面板自己就能判定"我是独立窗口"，不依赖消息时序。
 */
async function openPictureInPicture(
  container: HTMLElement,
  iframe: HTMLIFrameElement,
  renderVisible: (visible: boolean) => void,
): Promise<void> {
  const pip = (
    window as unknown as {
      documentPictureInPicture?: { requestWindow: (o: object) => Promise<Window> };
    }
  ).documentPictureInPicture;
  if (!pip) {
    // 不支持就不该走到这里（动作条按钮已按 supportsDocumentPip 隐藏）。
    // 留这道兜底只防御性返回：过去这里弹 alert 阻塞整个页面脚本，用户只能点「知道了」。
    return;
  }
  let pipWindow: Window;
  try {
    pipWindow = await pip.requestWindow({ width: 580, height: 680 });
  } catch (error) {
    // requestWindow 需要用户手势，也可能被窗口策略拒绝；不接住就是一条无人认领的 rejection
    console.warn('[Ajax Tools] documentPictureInPicture.requestWindow failed:', error);
    return;
  }
  const doc = pipWindow.document;

  // PiP 文档只负责铺满：不注入宿主样式，也不引用宿主脚本
  const style = doc.createElement('style');
  style.textContent = `
    html, body { margin: 0 !important; padding: 0 !important; width: 100%; height: 100%; overflow: hidden !important; }
    body { background: #fff; }
    iframe { display: block !important; width: 100% !important; height: 100% !important; border: 0 !important; }
  `;
  doc.head.appendChild(style);

  // 先带 pip=1 再搬过去：跨文档移动会重载，重载后主面板按查询参数切到"独立窗口"形态
  const current = new URL(iframe.src);
  current.searchParams.set('pip', '1');
  iframe.src = current.toString();
  doc.body.append(iframe);
  renderVisible(false);

  pipWindow.addEventListener('pagehide', () => {
    renderVisible(true);
    // 搬回宿主页：去掉 pip 标记并恢复"动作条 + 内容"的高度
    const restored = new URL(iframe.src);
    restored.searchParams.delete('pip');
    iframe.src = restored.toString();
    iframe.style.removeProperty('height');
    container.appendChild(iframe);
  });
}

/** 在容器里挂载 Vue 操作栏；迷你态由顶栏自己维护，宿主只接收 zoom 事件调整几何 */
function mountActionBar(header: HTMLElement, props: Record<string, unknown>): void {
  createApp(ActionBar, props).mount(header);
}

/**
 * 当前页面 URL 落库：主面板按它判定「组规则是否匹配当前页面」。
 * 只在顶层页面写（iframe 里的 URL 会让分组显示错乱），SPA 路由变化也要更新。
 */
function syncPageUrl(): void {
  if (window.self !== window.top) return;
  if (!isRuntimeAlive()) return;
  const url = location.href;
  void browser.runtime.sendMessage({ type: 'ajaxTools_panel_context', action: 'set', pageUrl: url }).catch(() => {
    /* 扩展上下文失效，忽略 */
  });
}

/** 监听 SPA 路由（pushState / replaceState / popstate / hashchange） */
function watchPageUrl(): void {
  if (window.self !== window.top) return;
  syncPageUrl();
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method];
    if (typeof original !== 'function') continue;
    history[method] = function patched(this: History, ...args: Parameters<History['pushState']>) {
      const result = original.apply(this, args);
      syncPageUrl();
      return result;
    } as History['pushState'];
  }
  window.addEventListener('popstate', syncPageUrl);
  window.addEventListener('hashchange', syncPageUrl);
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
      await injectScript('mock.js');
      const pageScript = await injectScript('pageScript.js');
      onPageScriptLoaded(pageScript, window);
    }
    void injectContent();
    watchPageUrl();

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
          if (iframe.contentDocument?.readyState === 'complete') {
            run();
          } else {
            iframe.addEventListener('load', run);
          }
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

    /** 按当前标签页恢复侧栏；新标签页默认收起，不继承全局状态。 */
    async function mountPanel(): Promise<void> {
      const context = (await browser.runtime.sendMessage({ type: 'ajaxTools_panel_context', action: 'get' })) as
        | {
            tabId?: number;
            visible?: boolean;
            pageUrl?: string;
            mini?: boolean;
            width?: number;
            miniX?: number;
            miniY?: number;
          }
        | undefined;
      const layout: PanelLayout = {
        mini: context?.mini === true,
        width: normalizeWidth(context?.width),
        miniX: normalizeMiniX(context?.miniX),
        miniY: normalizeMiniY(context?.miniY),
      };
      let panelVisible = context?.visible === true;

      const container = document.createElement('div');
      container.className = 'ajax-interceptor-container';
      applyPanelGeometry(container, layout);
      renderContainerTransform(container, panelVisible, layout);

      const actionBarHost = document.createElement('div');
      container.appendChild(actionBarHost);
      const resizeHandle = document.createElement('div');
      resizeHandle.className = 'ajax-interceptor-resize';
      resizeHandle.setAttribute('role', 'separator');
      resizeHandle.setAttribute('aria-orientation', 'vertical');
      resizeHandle.setAttribute('aria-label', '拖动调整侧栏宽度');
      container.appendChild(resizeHandle);

      const iframe = document.createElement('iframe');
      iframe.src =
        context?.tabId === undefined ? assetUrl('main.html') : `${assetUrl('main.html')}?tabId=${context.tabId}`;
      iframe.className = 'ajax-interceptor-iframe';
      container.appendChild(iframe);
      document.body?.appendChild(container);

      function renderVisible(visible: boolean): void {
        panelVisible = visible;
        renderContainerTransform(container, visible, layout);
      }
      function setVisible(visible: boolean): void {
        renderVisible(visible);
        persistPanelContext({ visible });
      }
      function setMini(small: boolean): void {
        setPanelMini(container, layout, panelVisible, small);
      }

      const barProps = {
        initialMini: layout.mini,
        initialAnchor: panelAnchor(layout),
        onClose: () => setVisible(false),
        onZoom: (small: boolean) => setMini(small),
        onDock: (anchor: PanelAnchor) => {
          layout.miniX = normalizeMiniX(anchor === 'left' ? 12 : viewportWidth() - MINI_WIDTH - 12);
          applyPanelGeometry(container, layout);
          renderContainerTransform(container, panelVisible, layout);
          persistPanelContext({ miniX: layout.miniX });
        },
        onPip: () => void openPictureInPicture(container, iframe, renderVisible),
        onTheme: (mode: 'light' | 'dark') => onTheme(container, mode),
        onDiscussions: () => window.open('https://github.com/PengChen96/ajax-tools/discussions'),
        onCodenet: () => {
          window.open(assetUrl('dnr.html'));
        },
        onNewtab: () => window.open(assetUrl('main.html')),
      };
      mountActionBar(actionBarHost, barProps);

      // 展开态：拖内边缘调整宽度；左贴边时内边缘在右侧
      resizeHandle.addEventListener('pointerdown', (event: PointerEvent) => {
        if (layout.mini || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startWidth = layout.width;
        const anchor = panelAnchor(layout);
        container.classList.add('is-resizing');
        resizeHandle.setPointerCapture(event.pointerId);

        const onMove = (move: PointerEvent) => {
          if (move.pointerId !== event.pointerId) return;
          const delta = anchor === 'right' ? startX - move.clientX : move.clientX - startX;
          layout.width = normalizeWidth(startWidth + delta);
          applyPanelGeometry(container, layout);
          renderContainerTransform(container, panelVisible, layout);
        };
        const finish = (up: PointerEvent) => {
          if (up.pointerId !== event.pointerId) return;
          resizeHandle.removeEventListener('pointermove', onMove);
          resizeHandle.removeEventListener('pointerup', finish);
          resizeHandle.removeEventListener('pointercancel', finish);
          if (resizeHandle.hasPointerCapture(event.pointerId)) {
            resizeHandle.releasePointerCapture(event.pointerId);
          }
          container.classList.remove('is-resizing');
          layout.width = normalizeWidth(layout.width);
          applyPanelGeometry(container, layout);
          renderContainerTransform(container, panelVisible, layout);
          persistPanelContext({ width: layout.width });
        };
        resizeHandle.addEventListener('pointermove', onMove);
        resizeHandle.addEventListener('pointerup', finish);
        resizeHandle.addEventListener('pointercancel', finish);
      });

      // 迷你态：整条入口可拖动；移动超过阈值才算拖动，轻点（非按钮区）展开
      let miniDrag: {
        pointerId: number;
        startX: number;
        startY: number;
        originX: number;
        originY: number;
        moved: boolean;
      } | null = null;
      let suppressMiniClick = false;

      actionBarHost.addEventListener(
        'pointerdown',
        (event: PointerEvent) => {
          if (!layout.mini || event.button !== 0) return;
          // 迷你条整体可拖，但从按钮开始的指针必须留给按钮自己：
          // 否则按住关闭/展开按钮时几像素的抖动会被判成拖动，pointerup 后
          // suppressMiniClick 会把真正的 click 吞掉，表现就是“点关闭没反应”。
          if ((event.target as Element | null)?.closest('button, a, input, select, textarea, [role="button"]')) return;
          miniDrag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            originX: layout.miniX,
            originY: layout.miniY,
            moved: false,
          };
        },
        true,
      );

      const onMiniPointerMove = (event: PointerEvent) => {
        const drag = miniDrag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        if (!drag.moved) {
          drag.moved = true;
          container.classList.add('is-mini-dragging');
        }
        event.preventDefault();
        layout.miniX = normalizeMiniX(drag.originX + dx);
        layout.miniY = normalizeMiniY(drag.originY + dy);
        applyPanelGeometry(container, layout);
        renderContainerTransform(container, panelVisible, layout);
      };
      const finishMiniDrag = (event: PointerEvent) => {
        const drag = miniDrag;
        if (!drag || event.pointerId !== drag.pointerId) return;
        miniDrag = null;
        container.classList.remove('is-mini-dragging');
        if (!drag.moved) return;
        layout.miniX = normalizeMiniX(layout.miniX);
        layout.miniY = normalizeMiniY(layout.miniY);
        applyPanelGeometry(container, layout);
        renderContainerTransform(container, panelVisible, layout);
        persistPanelContext({ miniX: layout.miniX, miniY: layout.miniY });
        // pointerup 之后浏览器还会补一个 click：抑制它，避免拖完误触按钮
        suppressMiniClick = true;
        window.setTimeout(() => {
          suppressMiniClick = false;
        }, 0);
      };
      window.addEventListener('pointermove', onMiniPointerMove, true);
      window.addEventListener('pointerup', finishMiniDrag, true);
      window.addEventListener('pointercancel', finishMiniDrag, true);

      actionBarHost.addEventListener(
        'click',
        (event: MouseEvent) => {
          if (suppressMiniClick) {
            event.preventDefault();
            event.stopPropagation();
            suppressMiniClick = false;
            return;
          }
          if (!layout.mini) return;
          const target = event.target as HTMLElement | null;
          if (target?.closest('button')) return;
          // 轻点入口非按钮区域时，转发一次放大按钮的点击：
          // 顶栏自己维护 mini 状态，宿主不能直接改，否则又会回到"双主状态"。
          const zoomButton = actionBarHost.querySelector<HTMLButtonElement>('.abar-right button');
          zoomButton?.click();
        },
        true,
      );

      // 视口变化：宽度与迷你位置都必须收回可见区
      let viewportTimer: number | null = null;
      window.addEventListener('resize', () => {
        if (viewportTimer !== null) {
          window.clearTimeout(viewportTimer);
        }
        viewportTimer = window.setTimeout(() => {
          viewportTimer = null;
          const previous = { width: layout.width, miniX: layout.miniX, miniY: layout.miniY };
          layout.width = normalizeWidth(layout.width);
          layout.miniX = normalizeMiniX(layout.miniX);
          layout.miniY = normalizeMiniY(layout.miniY);
          applyPanelGeometry(container, layout);
          renderContainerTransform(container, panelVisible, layout);
          if (previous.width !== layout.width || previous.miniX !== layout.miniX || previous.miniY !== layout.miniY) {
            persistPanelContext({ width: layout.width, miniX: layout.miniX, miniY: layout.miniY });
          }
        }, 120);
      });

      browser.runtime.onMessage.addListener((request: unknown, _sender, sendResponse) => {
        const msg = request as { type?: string; iframeVisible?: boolean };
        if (msg.type === 'iframeToggle') {
          const visible = msg.iframeVisible ?? false;
          setVisible(visible);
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
      postCaptureControl(!!msg.on);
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
          void browser.runtime
            .sendMessage({ type: 'ajaxTools_getBlob', key: data.key })
            .then((resp: unknown) => {
              const r = resp as { base64?: string | null; mime?: string };
              // 二进制走 base64 字符串跨 world（ArrayBuffer/Blob 结构化克隆会丢类型）
              window.postMessage(
                {
                  type: 'ajaxTools_blob_response',
                  requestId: data.requestId,
                  base64: r?.base64 ?? null,
                  mime: r?.mime ?? '',
                },
                '*',
              );
            })
            .catch(() => {
              window.postMessage(
                {
                  type: 'ajaxTools_blob_response',
                  requestId: data.requestId,
                  base64: null,
                  mime: '',
                },
                '*',
              );
            });
        } catch {
          /* 扩展上下文已失效，忽略 */
        }
        return;
      }
      // 规则执行失败：旁路转发给 background 汇总（不依赖捕获开关）
      if (data?.type === 'ajaxTools' && data?.to === 'content' && data?.action === 'ruleFailure') {
        forwardRuleFailure(data as RuleFailure);
        return;
      }
      if (data?.type !== 'ajaxTools_capture') return;
      try {
        void browser.runtime
          .sendMessage({
            type: 'ajaxTools_capture_forward',
            tabId: undefined, // background 用 sender.tab.id 补齐
            event: data,
          })
          .catch(() => {});
      } catch {
        /* 扩展上下文已失效，忽略 */
      }
    });

    browser.storage.onChanged.addListener((changes, namespace) => {
      if (namespace !== 'local') return;
      for (const key of PAGE_SYNC_KEYS) {
        if (changes[key]) {
          postToPageScript(key, changes[key].newValue);
        }
      }
    });
  },
});
