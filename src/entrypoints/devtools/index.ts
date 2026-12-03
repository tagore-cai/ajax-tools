import { assetUrl } from '../../utils/storage/runtime';

/**
 * 创建 DevTools 面板 —— U-Network。
 * Chromium/Edge 会忽略第三方面板的 iconPath（连内置 CSS 面板也无图标），
 * 因此在标题里用波浪符号 〰 做视觉标识（社区验证有效的方案）。
 * iconPath 仍保留，Firefox 会渲染它。
 */
const tabId = browser.devtools.inspectedWindow.tabId;
const panelUrl = `${assetUrl('unetwork.html')}?tabId=${tabId}`;
browser.devtools.panels.create('〰 U-Network', assetUrl('icons/unetwork16.png'), panelUrl);
