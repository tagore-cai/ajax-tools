/**
 * 创建 DevTools 面板 —— U-Network。
 * Chromium/Edge 会忽略第三方面板的 iconPath（连内置 CSS 面板也无图标），
 * 因此在标题里用波浪符号 〰 做视觉标识（社区验证有效的方案）。
 * iconPath 仍保留，Firefox 会渲染它。
 *
 * pagePath / iconPath 必须是「相对扩展根目录的路径」，不能传 runtime.getURL()
 * 拼出的完整 chrome-extension:// URL，也不能带 ?query。老版本 Chrome（如 102）
 * 会把完整 URL 当作路径字面量再拼一次，面板页加载失败并显示「资源不存在」。
 * tabId 无需从 URL 传：面板本身就在 DevTools 上下文，inspectedTabId() 会优先取
 * browser.devtools.inspectedWindow.tabId（见 components/unetwork/App.vue）。
 */
browser.devtools.panels.create('〰 U-Network', 'icons/unetwork16.png', 'unetwork.html');
