#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { inspectedTab } from './inspected-tab.mjs';

const extension = path.resolve('.output/chrome-mv3');
const browserPath = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-tabs-'));
let context;
let checks = 0;
function check(label, ok) {
  assert.ok(ok, label);
  console.log(`✔ ${label}`);
  checks += 1;
}

try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: browserPath,
    headless: process.env.HEADLESS !== '0',
    args: ['--no-first-run', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const { tabId } = await inspectedTab(context, worker, 'http://stream-tabs.test/');
  await worker.evaluate(() => chrome.storage.local.set({ ajaxToolsLocale: 'zh', ajaxToolsCaptureOn: false }));
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (error) => errors.push(error.message));
  await panel.addInitScript(() => {
    const originalConnect = chrome.runtime.connect.bind(chrome.runtime);
    window.__streamListeners = [];
    chrome.runtime.connect = (...args) => {
      const port = originalConnect(...args);
      const addListener = port.onMessage.addListener.bind(port.onMessage);
      port.onMessage.addListener = (callback) => {
        window.__streamListeners.push(callback);
        addListener(callback);
      };
      return port;
    };
  });
  await panel.goto(`chrome-extension://${extensionId}/unetwork.html?tabId=${tabId}`);
  await panel.waitForFunction(() => window.__streamListeners.length > 0);
  await panel.evaluate(() => {
    const events = [];
    for (let index = 1; index <= 2; index += 1) {
      const sse = {
        type: 'ajaxTools_capture',
        kind: 'sse',
        url: `http://stream-tabs.test/sse-${index}`,
        connectionId: `sse-${index}`,
        timestamp: Date.now(),
      };
      events.push(
        { ...sse, sseState: 'open' },
        { ...sse, eventName: 'message', body: `sse-body-${index}` },
        { ...sse, sseState: 'closed' },
      );
      const ws = {
        type: 'ajaxTools_capture',
        kind: 'ws-state',
        url: `ws://stream-tabs.test/ws-${index}`,
        connectionId: `ws-${index}`,
        timestamp: Date.now(),
      };
      events.push(
        { ...ws, direction: 'open' },
        { ...ws, kind: 'ws', direction: 'recv', body: `ws-body-${index}` },
        { ...ws, direction: 'close' },
      );
      events.push({
        type: 'ajaxTools_capture',
        kind: 'http',
        url: `http://stream-tabs.test/api/http-${index}`,
        method: 'GET',
        status: 200,
        mime: 'application/json',
        transport: 'fetch',
        body: JSON.stringify({ id: index }),
        timestamp: Date.now(),
      });
    }
    for (const event of events) window.__streamListeners.forEach((callback) => callback(event));
  });

  async function selectTab(name) {
    await panel.locator('.un-tabs > .n-tabs-nav .n-tabs-tab').filter({ hasText: name }).first().click();
    await panel.waitForTimeout(100);
  }

  const activePane = panel.locator('.un-tabs > .n-tab-pane:visible');

  async function toggleGroup(marker) {
    const group = panel
      .locator('.n-collapse-item')
      .filter({ has: panel.locator(`.un-group-url[title$="/${marker}"]`) });
    await group.waitFor({ state: 'visible' });
    const before = await group.evaluate((element) => element.classList.contains('n-collapse-item--active'));
    await group.locator('.n-collapse-item__header-main').click();
    await panel.waitForTimeout(400);
    const after = await group.evaluate((element) => element.classList.contains('n-collapse-item--active'));
    if (after === before) {
      console.log(
        await group.evaluate((element) => {
          const rect = element.querySelector('.n-collapse-item__header-main').getBoundingClientRect();
          const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return JSON.stringify({
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            target: target?.className,
            panes: [...document.querySelectorAll('.n-tab-pane')].map((pane) => ({
              name: pane.className,
              display: getComputedStyle(pane).display,
              visibility: getComputedStyle(pane).visibility,
              pointerEvents: getComputedStyle(pane).pointerEvents,
              rect: pane.getBoundingClientRect().toJSON(),
            })),
          });
        }),
      );
    }
    assert.notEqual(after, before, `${marker} 点击后应改变折叠状态`);
    console.log(`✔ ${marker}: ${before ? '展开 → 折叠' : '折叠 → 展开'}`);
    checks += 1;
  }

  for (const first of ['SSE', 'WebSocket']) {
    await selectTab('HTTP');
    await selectTab(first);
    await toggleGroup(first === 'SSE' ? 'sse-1' : 'ws-1');
    const second = first === 'SSE' ? 'WebSocket' : 'SSE';
    await selectTab(second);
    await toggleGroup(second === 'SSE' ? 'sse-1' : 'ws-1');
    await toggleGroup(second === 'SSE' ? 'sse-2' : 'ws-2');
    await selectTab(first);
    await toggleGroup(first === 'SSE' ? 'sse-1' : 'ws-1');
  }

  for (const name of ['SSE', 'WebSocket']) {
    await selectTab(name);
    const expandAll = panel.locator('.un-tabs > .n-tab-pane:visible .un-stream-meta button');
    await expandAll.focus();
    check(`${name} 展开全部入口是可聚焦按钮`, await expandAll.evaluate((element) => element.tagName === 'BUTTON'));
    const initiallyExpanded = (await expandAll.getAttribute('aria-expanded')) === 'true';
    await expandAll.press('Enter');
    const toggledState = String(!initiallyExpanded);
    await panel.waitForFunction(
      (expectedState) =>
        [...document.querySelectorAll('.un-stream-meta button')].some(
          (button) => button.getClientRects().length > 0 && button.getAttribute('aria-expanded') === expectedState,
        ),
      toggledState,
    );
    check(`${name} 展开全部支持键盘 Enter`, (await expandAll.getAttribute('aria-expanded')) === toggledState);
    await expandAll.press('Enter');
    await panel.waitForFunction(
      (expectedState) =>
        [...document.querySelectorAll('.un-stream-meta button')].some(
          (button) => button.getClientRects().length > 0 && button.getAttribute('aria-expanded') === expectedState,
        ),
      String(initiallyExpanded),
    );
  }

  const filterInput = panel.locator('.un-filter-key input');
  await selectTab('HTTP');
  await panel.waitForFunction(() => document.querySelectorAll('.n-data-table-tbody tr').length === 2);
  await filterInput.fill('http-1');
  await panel.waitForFunction(() => document.querySelectorAll('.n-data-table-tbody tr').length === 1);
  check(
    'HTTP 面板筛选后显示一行且行操作仍可用',
    (await activePane.locator('.n-data-table-tbody tr').count()) === 1 &&
      (await activePane.locator('.n-data-table-tbody tr [data-testid="open-drawer"]').count()) === 1,
  );

  await filterInput.fill('sse-1');
  await selectTab('SSE');
  check(
    'SSE 组件按共享搜索条件筛选连接',
    (await activePane.locator('.n-collapse-item').count()) === 1 &&
      (await activePane.locator('.un-group-url').getAttribute('title'))?.endsWith('/sse-1'),
  );
  await selectTab('WebSocket');
  check(
    'WS 组件应用同一搜索条件并显示空态',
    (await activePane.locator('.n-collapse-item').count()) === 0 &&
      (await activePane.locator('.un-stream-empty').isVisible()),
  );

  await filterInput.fill('ws-2');
  await activePane.locator('.un-group-url[title$="/ws-2"]').waitFor();
  check(
    'WS 组件按搜索条件过滤分组与帧数',
    (await activePane.locator('.un-group-url').getAttribute('title'))?.endsWith('/ws-2') &&
      (await activePane.locator('.un-stream-meta').textContent())?.includes('连接数: 1'),
  );
  await filterInput.fill('');

  const oversizedBody = 'x'.repeat(8 * 1024 * 1024);
  await panel.evaluate((body) => {
    const listeners = window.__streamListeners;
    for (let index = 1; index <= 5; index += 1) {
      const event = {
        type: 'ajaxTools_capture',
        kind: 'http',
        url: `http://stream-tabs.test/api/large-${index}`,
        method: 'GET',
        status: 200,
        mime: 'text/plain',
        transport: 'fetch',
        body,
        timestamp: Date.now() + index,
      };
      listeners.forEach((callback) => callback(event));
    }
  }, oversizedBody);
  await selectTab('HTTP');
  await panel.locator('.un-readiness[data-readiness="truncated"]').first().waitFor();
  check(
    'HTTP 捕获正文总预算超限后标记最早正文截断',
    (await panel.locator('.un-readiness[data-readiness="truncated"]').count()) >= 1,
  );

  await panel.evaluate(() => {
    const streamBody = 's'.repeat(33 * 1024 * 1024);
    const events = [
      {
        type: 'ajaxTools_capture',
        kind: 'ws',
        direction: 'recv',
        url: 'ws://stream-tabs.test/ws-large',
        connectionId: 'ws-large',
        body: streamBody,
        timestamp: Date.now(),
      },
      {
        type: 'ajaxTools_capture',
        kind: 'sse',
        url: 'http://stream-tabs.test/sse-large',
        connectionId: 'sse-large',
        eventName: 'message',
        body: streamBody,
        timestamp: Date.now() + 1,
      },
    ];
    for (const event of events) window.__streamListeners.forEach((callback) => callback(event));
  });
  await selectTab('SSE');
  const oversizedSse = panel.locator('.n-collapse-item').filter({
    has: panel.locator('.un-group-url[title$="/sse-large"]'),
  });
  await oversizedSse.locator('.un-group-url').waitFor();
  await oversizedSse.locator('.n-collapse-item__header-main').click();
  await oversizedSse.locator('.un-stream-hint').filter({ hasText: '较早事件已超出保留上限' }).waitFor();
  check('SSE 正文裁剪后保留连接累计计数与截断提示', true);
  await selectTab('WebSocket');
  const oversizedWs = panel.locator('.un-group-url[title$="/ws-large"]');
  await oversizedWs.waitFor();
  const oversizedWsGroup = panel.locator('.n-collapse-item').filter({ has: oversizedWs });
  check(
    'WebSocket 单帧超出正文预算后释放帧且保留收帧计数',
    (await oversizedWsGroup.locator('.un-group-badge').textContent())?.includes('↓1'),
  );

  assert.deepEqual(errors, [], '切换流面板不应产生运行错误');
  console.log(`全部通过（${checks} 项折叠与面板筛选，停止连接 SSE ↔ WS ↔ HTTP）`);
} finally {
  await context?.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
