/**
 * 创建 DevTools 面板 —— U-Network。
 * Chromium/Edge 会忽略第三方面板的 iconPath（连内置 CSS 面板也无图标），
 * 因此在标题里用波浪符号 〰 做视觉标识（社区验证有效的方案）。
 * iconPath 仍保留，Firefox 会渲染它。
 *
 * pagePath / iconPath 必须是「相对扩展根目录的路径」，不能传 runtime.getURL()
 * 拼出的完整 chrome-extension:// URL。老版本 Chrome（如 102）会把完整 URL 当作
 * 路径字面量再拼一次，面板页加载失败并显示「资源不存在」。
 *
 * 但 `?tabId=` 必须保留：background 的捕获总线靠面板 URL 上的 tabId 把事件路由回面板
 * （见 utils/capture/bus.ts 的 onConnect）。去掉它，端口不会注册，SSE/WS/HTTP 捕获
 * 整条链路静默失效 —— 面板能打开、devtools.network 仍能出普通请求，唯独捕获全空。
 * 相对路径 + query 是合法写法，与「不能传完整 URL」并不冲突。
 */
const tabId = browser.devtools.inspectedWindow.tabId;
browser.devtools.panels.create('〰 U-Network', 'icons/unetwork16.png', `unetwork.html?tabId=${tabId}`);
