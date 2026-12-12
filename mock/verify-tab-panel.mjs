import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const extension = path.resolve('.output/chrome-mv3');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-panel-'));
const server = http.createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end('<!doctype html><title>Tab isolation</title><h1>Tab isolation</h1>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    headless: true,
    args: ['--no-first-run', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await worker.evaluate(() => chrome.storage.local.set({ iframeVisible: true, ajaxToolsLocale: 'zh' }));
  const first = await context.newPage();
  const second = await context.newPage();
  await first.goto(`http://127.0.0.1:${port}/first`);
  await second.goto(`http://127.0.0.1:${port}/second`);
  await first.locator('.ajax-interceptor-container').waitFor();
  await second.locator('.ajax-interceptor-container').waitFor();
  const isVisible = async (page) =>
    page
      .locator('.ajax-interceptor-container')
      .evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).m41 === 0);
  const settle = async (page, visible) =>
    page.waitForFunction((expected) => {
      const element = document.querySelector('.ajax-interceptor-container');
      return element && (new DOMMatrix(getComputedStyle(element).transform).m41 === 0) === expected;
    }, visible);
  assert.equal(await isVisible(first), false);
  assert.equal(await isVisible(second), false);
  console.log('✔ old global visibility never opens new tabs');
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    first.url(),
  );
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
  await settle(first, true);
  await first.reload();
  await settle(first, true);
  await second.reload();
  await settle(second, false);
  console.log('✔ first tab refresh retains its sidebar, second tab stays closed');
  assert((await first.locator('.ajax-interceptor-iframe').getAttribute('src'))?.includes(`tabId=${tabId}`));
  const secondTabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    second.url(),
  );
  await worker.evaluate(
    async (ids) =>
      Promise.all(ids.map((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }))),
    [tabId, secondTabId],
  );
  await settle(first, true);
  await settle(second, true);
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: false }), tabId);
  await settle(first, false);
  assert.equal(await isVisible(second), true);
  await second.reload();
  await settle(second, true);
  console.log('✔ concurrent changes and closing one sidebar preserve the other tab');
  await worker.evaluate(async () =>
    chrome.storage.local.set({
      ajaxToolsShowUnmatchedGroups: false,
      ajaxDataList: [
        {
          id: 'first',
          summaryText: 'First page',
          pageUrlFilter: '/first',
          interfaceList: [],
          collapseActiveKeys: [],
          headerClass: '',
        },
        {
          id: 'second',
          summaryText: 'Second page',
          pageUrlFilter: '/second',
          interfaceList: [],
          collapseActiveKeys: [],
          headerClass: '',
        },
      ],
    }),
  );
  const extensionId = new URL(worker.url()).host;
  const scoped = await context.newPage();
  await scoped.goto(`chrome-extension://${extensionId}/main.html?tabId=${tabId}`);
  await scoped.locator('.at-group-name input').first().waitFor();
  assert.deepEqual(
    await scoped.locator('.at-group-name input').evaluateAll((elements) => elements.map((element) => element.value)),
    ['First page'],
  );
  await first.evaluate(() => history.pushState({}, '', '/second?spa=1'));
  await scoped.waitForFunction(() =>
    [...document.querySelectorAll('.at-group-name input')].some((element) => element.value === 'Second page'),
  );
  assert.deepEqual(
    await scoped.locator('.at-group-name input').evaluateAll((elements) => elements.map((element) => element.value)),
    ['Second page'],
  );
  console.log('✔ SPA pushState refreshes only the owning sidebar page range');
  await first.evaluate(() => history.replaceState({}, '', '/first'));
  await scoped.waitForFunction(() =>
    [...document.querySelectorAll('.at-group-name input')].some((element) => element.value === 'First page'),
  );
  await second.goto(`http://127.0.0.1:${port}/second?changed=1`);
  await second.locator('.ajax-interceptor-container').waitFor();
  await scoped.reload();
  await scoped.locator('.at-group-name input').first().waitFor();
  assert.deepEqual(
    await scoped.locator('.at-group-name input').evaluateAll((elements) => elements.map((element) => element.value)),
    ['First page'],
  );
  await scoped.goto(`chrome-extension://${extensionId}/main.html`);
  await scoped.locator('.at-group-name input').first().waitFor();
  assert.deepEqual(
    await scoped.locator('.at-group-name input').evaluateAll((elements) => elements.map((element) => element.value)),
    ['First page', 'Second page'],
  );
  console.log('✔ page range belongs to the inspected tab; standalone settings show all groups');
  await scoped.close();
  await first.goto(`http://localhost:${port}/another-origin`);
  await settle(first, false);
  console.log('✔ cross-origin navigation closes the sidebar');
  await first.close();
  await worker.evaluate(async (id) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const state = (await chrome.storage.session.get('ajaxToolsPanelContext')).ajaxToolsPanelContext;
      if (!state?.[String(id)]) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }, tabId);
  const stored = await worker.evaluate(
    async () => (await chrome.storage.session.get('ajaxToolsPanelContext')).ajaxToolsPanelContext,
  );
  assert.equal(stored?.[String(tabId)], undefined);
  console.log('✔ closing a tab cleans its session state');
  console.log('全部通过（7 项）');
} finally {
  await context?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(profile, { recursive: true, force: true });
}
