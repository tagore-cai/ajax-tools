#!/usr/bin/env node
/**
 * 侧栏布局回归：宽度拖动 / 迷你态二维拖动 / 轻点展开 / 刷新恢复 / 关闭再打开 / 视口收敛 / 标签页隔离。
 *
 * 真实扩展 + 真实页面；所有断言落在 DOM 几何与 session storage 上。
 * 用法：BROWSER_BIN=/usr/bin/chromium node mock/verify-panel-layout.mjs
 * 前置：pnpm build
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
let failed = 0;
const check = (label, ok, detail = '') => {
  if (!ok) {
    failed += 1;
  }
  console.log((ok ? '✔' : '✘') + ' ' + label + (detail ? '：' + detail : ''));
};
const near = (actual, expected, tolerance = 6) => Math.abs(actual - expected) <= tolerance;

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><meta charset="utf-8"><title>panel layout</title><h1>panel layout</h1>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-layout-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});

try {
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  await worker.evaluate(() => chrome.storage.local.set({ ajaxToolsLocale: 'zh', ajaxToolsSkin: 'light' }));

  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.addInitScript(() => {
    window.__originalPushState = history.pushState;
    window.__originalReplaceState = history.replaceState;
  });
  await page.goto(`http://127.0.0.1:${port}/page`);
  await page.locator('.ajax-interceptor-container').waitFor();
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  if (tabId === undefined) throw new Error('missing inspected tab');

  const container = page.locator('.ajax-interceptor-container');
  const waitVisible = async (expected) =>
    page.waitForFunction((want) => {
      const el = document.querySelector('.ajax-interceptor-container');
      return !!el && (new DOMMatrix(getComputedStyle(el).transform).m41 === 0) === want;
    }, expected);
  const readContext = () =>
    worker.evaluate(async (id) => {
      const all = (await chrome.storage.session.get('ajaxToolsPanelContext')).ajaxToolsPanelContext ?? {};
      return all[String(id)];
    }, tabId);
  const waitForContext = async (predicate, timeout = 4000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const current = await readContext();
      if (current && predicate(current)) return current;
      await page.waitForTimeout(60);
    }
    throw new Error('panel context timeout');
  };
  const box = () => container.boundingBox();

  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
  await waitVisible(true);
  await page.waitForTimeout(350);
  const initial = await box();
  check('默认展开宽度 580px', near(initial.width, 580, 2), String(initial.width));

  // 展开态直接切换停靠：不能要求先最小化、拖动、再展开
  await page.getByRole('button', { name: '停靠到左侧' }).click();
  await page.waitForTimeout(400);
  const dockedLeft = await container.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { leftAnchor: el.classList.contains('is-left-anchor'), left: rect.left, right: rect.right };
  });
  check('停靠按钮切到左侧', dockedLeft.leftAnchor && near(dockedLeft.left, 0, 2), JSON.stringify(dockedLeft));
  const dockedLeftContext = await waitForContext((state) => state.miniX <= 12);
  check('左侧停靠坐标落库', dockedLeftContext.miniX <= 12, String(dockedLeftContext.miniX));

  await page.getByRole('button', { name: '停靠到右侧' }).click();
  await page.waitForTimeout(400);
  const dockedRight = await container.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { leftAnchor: el.classList.contains('is-left-anchor'), left: rect.left, right: rect.right };
  });
  check('停靠按钮切回右侧', !dockedRight.leftAnchor && near(dockedRight.right, 1100, 2), JSON.stringify(dockedRight));

  const handle = await page.locator('.ajax-interceptor-resize').boundingBox();
  if (!handle) throw new Error('missing resize handle');
  await page.mouse.move(handle.x + 3, handle.y + 180);
  await page.mouse.down();
  await page.mouse.move(handle.x - 117, handle.y + 180, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const resized = await box();
  check('拖动内边缘加宽', near(resized.width, 700, 12), String(resized.width));
  const widthContext = await waitForContext((state) => state.width >= 690);
  check('宽度按标签页落库', near(widthContext.width, resized.width, 12), String(widthContext.width));

  // 展开态关闭：必须按展开宽度（700）移出，不能误用迷你宽度
  await page.locator('.abar-close').click();
  await waitVisible(false);
  await page.waitForTimeout(450);
  const expandedCloseRect = await container.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: rect.width };
  });
  check(
    '展开态关闭按展开宽度完整移出视口',
    expandedCloseRect.right <= 0 || expandedCloseRect.left >= 1100,
    JSON.stringify(expandedCloseRect),
  );
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
  await waitVisible(true);
  await page.waitForTimeout(350);
  const reopenedExpanded = await box();
  check(
    '展开态关闭再打开恢复展开宽度',
    !(await container.evaluate((el) => el.classList.contains('is-mini'))) &&
      near(reopenedExpanded.width, resized.width, 12),
    JSON.stringify(reopenedExpanded),
  );

  await page.locator('.abar-right button').first().click();
  await page.waitForTimeout(420);
  const mini = await box();
  const miniState = await container.evaluate((el) => ({
    mini: el.classList.contains('is-mini'),
    width: Math.round(el.getBoundingClientRect().width),
    height: Math.round(el.getBoundingClientRect().height),
  }));
  check(
    '最小化为 180×38 入口',
    miniState.mini && miniState.width === 180 && miniState.height === 38,
    JSON.stringify(miniState),
  );
  await waitForContext((state) => state.mini === true);

  const brand = await page.locator('.abar-brand').boundingBox();
  if (!brand) throw new Error('missing mini brand');
  await page.mouse.move(brand.x + brand.width / 2, brand.y + brand.height / 2);
  await page.mouse.down();
  await page.mouse.move(brand.x + brand.width / 2 - 780, brand.y + brand.height / 2 + 180, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const moved = await box();
  check(
    '迷你入口支持二维拖动',
    near(moved.x, mini.x - 780, 14) && near(moved.y, mini.y + 180, 14),
    JSON.stringify({ from: [mini.x, mini.y], to: [moved.x, moved.y] }),
  );
  const movedContext = await waitForContext((state) => state.mini === true && near(state.miniX, moved.x, 14));
  check(
    '拖动位置落库',
    near(movedContext.miniY, moved.y, 14),
    JSON.stringify({ x: movedContext.miniX, y: movedContext.miniY }),
  );

  await page.locator('.abar-brand').click();
  await page.waitForTimeout(420);
  const expanded = await box();
  const leftAnchor = await container.evaluate((el) => ({
    mini: el.classList.contains('is-mini'),
    left: getComputedStyle(el).left,
  }));
  check(
    '轻点入口展开且贴左侧',
    !leftAnchor.mini && near(expanded.x, 0, 2) && leftAnchor.left === '0px',
    JSON.stringify({ x: expanded.x, ...leftAnchor }),
  );
  check('展开恢复拖动后的宽度', near(expanded.width, resized.width, 12), String(expanded.width));
  const barState = await page.locator('.ajax-interceptor-action-bar').evaluate((el) => ({
    mini: el.classList.contains('is-mini'),
    titleVisible: getComputedStyle(el.querySelector('.abar-title')).display !== 'none',
  }));
  const zoomLabel = await page.locator('.abar-right button').first().getAttribute('aria-label');
  check(
    '展开后顶栏立即恢复，无需刷新',
    !barState.mini && barState.titleVisible && zoomLabel === '收起为迷你条',
    JSON.stringify({ ...barState, zoomLabel }),
  );

  await page.locator('.abar-right button').first().click();
  await page.waitForTimeout(420);
  const miniBarState = await page.locator('.ajax-interceptor-action-bar').evaluate((el) => ({
    mini: el.classList.contains('is-mini'),
  }));
  const miniZoomLabel = await page.locator('.abar-right button').first().getAttribute('aria-label');
  check(
    '收起后顶栏立即切换为迷你条，无需刷新',
    miniBarState.mini && miniZoomLabel === '展开',
    JSON.stringify({ ...miniBarState, zoomLabel: miniZoomLabel }),
  );
  const reBrand = await page.locator('.abar-brand').boundingBox();
  await page.mouse.move(reBrand.x + reBrand.width / 2, reBrand.y + reBrand.height / 2);
  await page.mouse.down();
  await page.mouse.move(reBrand.x + reBrand.width / 2 - 68, reBrand.y + reBrand.height / 2 - 112, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const parked = await box();
  await waitForContext((state) => state.mini === true && near(state.miniX, parked.x, 14));

  await page.reload();
  await container.waitFor();
  await waitVisible(true);
  await page.waitForTimeout(350);
  const restored = await box();
  const restoredMini = await container.evaluate((el) => el.classList.contains('is-mini'));
  check(
    '刷新恢复迷你态与位置',
    restoredMini && near(restored.x, parked.x, 8) && near(restored.y, parked.y, 8),
    JSON.stringify({ expect: [parked.x, parked.y], actual: [restored.x, restored.y] }),
  );
  const restoredContext = await waitForContext((state) => state.width >= 690 && state.mini === true);
  check('刷新后宽度仍保留', near(restoredContext.width, resized.width, 12), String(restoredContext.width));

  const parkedBrand = await page.locator('.abar-brand').boundingBox();
  await page.mouse.move(parkedBrand.x + parkedBrand.width / 2, parkedBrand.y + parkedBrand.height / 2);
  await page.mouse.down();
  await page.mouse.move(700, 650, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await waitForContext((state) => state.miniX >= 650);

  // 迷你条停在屏幕中间时，关闭必须按当前坐标完整移出视口；
  // 旧逻辑只平移自身宽度，会在中间留下一条“动了一点”的迷你条。
  await page.locator('.abar-close').click();
  await waitVisible(false);
  await page.waitForTimeout(450);
  const midCloseRect = await container.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: rect.width };
  });
  check(
    '迷你态从屏幕中间关闭后完全移出视口',
    midCloseRect.right <= 0 || midCloseRect.left >= 1100,
    JSON.stringify(midCloseRect),
  );
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
  await waitVisible(true);
  await page.waitForTimeout(350);
  check('从屏幕中间关闭后再打开仍恢复迷你态', await container.evaluate((el) => el.classList.contains('is-mini')));

  await page.setViewportSize({ width: 500, height: 400 });
  await page.waitForTimeout(500);
  const clamped = await box();
  check(
    '视口缩小时入口收回可见区',
    clamped.x + clamped.width <= 500 && clamped.y + clamped.height <= 400,
    JSON.stringify({ x: clamped.x, y: clamped.y, w: clamped.width, h: clamped.height }),
  );
  const clampedContext = await waitForContext((state) => state.miniX <= 320 && state.miniY <= 362);
  check(
    '收敛后的位置落库',
    clampedContext.miniX <= 320 && clampedContext.miniY <= 362,
    JSON.stringify({ x: clampedContext.miniX, y: clampedContext.miniY }),
  );

  // 迷你态关闭：按住时允许几像素的真实手抖，不能被拖动状态机吞掉 click
  const closeBox = await page.locator('.abar-close').boundingBox();
  if (!closeBox) throw new Error('missing mini close button');
  const closeX = closeBox.x + closeBox.width / 2;
  const closeY = closeBox.y + closeBox.height / 2;
  await page.mouse.move(closeX, closeY);
  await page.mouse.down();
  await page.mouse.move(closeX + 5, closeY, { steps: 2 });
  await page.mouse.up();
  await waitVisible(false);
  check('迷你态轻微手抖仍能点击关闭', true);
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
  await waitVisible(true);
  await page.waitForTimeout(250);
  const reopenedMini = await container.evaluate((el) => el.classList.contains('is-mini'));
  check('关闭再打开仍恢复迷你态', reopenedMini === true);

  const second = await ctx.newPage();
  await second.setViewportSize({ width: 500, height: 400 });
  await second.goto(`http://127.0.0.1:${port}/second`);
  const secondContainer = second.locator('.ajax-interceptor-container');
  await secondContainer.waitFor();
  const secondState = await secondContainer.evaluate((el) => ({
    mini: el.classList.contains('is-mini'),
    width: Math.round(el.getBoundingClientRect().width),
  }));
  check('新标签页不继承布局', !secondState.mini && secondState.width === 500, JSON.stringify(secondState));

  await second.close();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })));
  await page.waitForFunction(() => !document.querySelector('.ajax-interceptor-container'));
  check(
    'pagehide 回收面板 DOM 并还原 history 包装',
    await page.evaluate(
      () => history.pushState === window.__originalPushState && history.replaceState === window.__originalReplaceState,
    ),
  );
  const lateIframe = await page.evaluate(() => {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    return new Promise((resolve) =>
      setTimeout(() => resolve(iframe.contentDocument?.querySelectorAll('script').length ?? -1), 250),
    );
  });
  check('pagehide 后 MutationObserver 不再向新 iframe 注入', lateIframe === 0, String(lateIframe));
  await page.close();
  const tabContextRemoved = await worker.evaluate(async (id) => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const contexts = (await chrome.storage.session.get('ajaxToolsPanelContext')).ajaxToolsPanelContext ?? {};
      if (contexts[String(id)] === undefined) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }, tabId);
  check('关闭标签页后 background 清除侧栏上下文', tabContextRemoved);

  const reloadPage = await ctx.newPage();
  const reloadPageErrors = [];
  reloadPage.on('pageerror', (error) => reloadPageErrors.push(error.stack ?? error.message));
  await reloadPage.goto(`http://127.0.0.1:${port}/extension-reload`);
  await reloadPage.locator('.ajax-interceptor-container').waitFor();
  await worker.evaluate(() => chrome.runtime.reload());
  await reloadPage.waitForTimeout(1200);
  await reloadPage.evaluate(() =>
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'ajaxTools_capture', kind: 'http', url: '/reload-check', timestamp: Date.now() },
        origin: location.origin,
      }),
    ),
  );
  await reloadPage.waitForTimeout(200);
  check('扩展重载后旧 content script 不抛上下文失效异常', reloadPageErrors.length === 0, reloadPageErrors.join('; '));
  await reloadPage.close();
} finally {
  await ctx.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
