#!/usr/bin/env node
/**
 * UI 截图台：用真实扩展 + 真实 Chromium 截出各个界面，供视觉回归 / 设计评审用。
 *
 * 用法：
 *   node mock/capture-ui.mjs                 # 全部界面
 *   node mock/capture-ui.mjs --only main     # main | unetwork | dnr | side | modal
 *   HEADLESS=0 node mock/capture-ui.mjs      # 有头浏览器
 *
 * 前置：pnpm build（产物在 .output/chrome-mv3）；side 需要 mock 服务（pnpm mock）。
 * 产物：.shots/*.png
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { upgradeGroups } from './ruleFixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, '.output/chrome-mv3');
const OUT_DIR = path.join(ROOT, '.shots');
const BROWSER_BIN = process.env.BROWSER_BIN || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const MOCK_URL = process.env.MOCK_URL || 'http://localhost:5178/';

const argv = process.argv.slice(2);
const argValue = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const only = argValue('--only');
const want = (name) => !only || only.split(',').includes(name);

function mockRules() {
  const rule = (key, method, url, des, body, extra = {}) => ({
    key,
    open: true,
    matchType: 'normal',
    matchMethod: method,
    request: url,
    requestDes: des,
    replacementMethod: '',
    replacementUrl: '',
    replacementStatusCode: '',
    headers: '',
    requestPayloadText: '',
    language: 'json',
    responseText: body,
    ...extra,
  });
  return [
    {
      summaryText: '订单 / Checkout',
      collapseActiveKeys: ['r1'],
      headerClass: 'ajax-tools-color-blue',
      pageUrlFilter: '',
      interfaceList: [
        rule(
          'r1',
          'POST',
          '/api/order/create',
          '创建订单：返回固定成功体',
          JSON.stringify(
            { code: 0, data: { orderId: 'MOCK-20261202', payUrl: 'https://pay.example.com/x' }, msg: 'ok' },
            null,
            2,
          ),
        ),
        rule(
          'r2',
          'GET',
          '/api/order/detail',
          '订单详情：改状态码为 200',
          JSON.stringify({ code: 0, data: { status: 'PAID', total: 12900 } }, null, 2),
          { replacementStatusCode: '200' },
        ),
        rule('r3', 'GET', '/api/cart/list', '购物车列表', JSON.stringify({ items: [], count: 0 }, null, 2)),
      ],
    },
    {
      summaryText: 'SSE / 实时消息',
      collapseActiveKeys: [],
      headerClass: 'ajax-tools-color-cyan',
      pageUrlFilter: '^https://example\\.com/',
      interfaceList: [
        rule(
          'r4',
          'GET',
          '/api/stream/notify',
          '通知流：发完保持长连接',
          'event: message\ndata: {"type":"notify","text":"hello"}\n',
          { language: 'sse', streamKind: 'sse', sseKeepOpen: true },
        ),
        rule('r5', 'GET', '/api/stream/mock', 'SSE 默认：发完即断开', 'event: message\ndata: {"n":1}\n', {
          language: 'sse',
          streamKind: 'sse',
        }),
      ],
    },
    {
      summaryText: '兼容 / 其他',
      collapseActiveKeys: [],
      headerClass: 'ajax-tools-color-orange',
      pageUrlFilter: '',
      interfaceList: [
        rule('r6', '', '/api/legacy/*', '老接口兜底（任意方法）', '{"ok":true}', { open: false }),
        rule('r7', 'DELETE', '/api/user/:id', '删除用户', '{"ok":true}'),
      ],
    },
  ];
}

async function launch() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajax-tools-shot-'));
  return chromium.launchPersistentContext(userDataDir, {
    executablePath: BROWSER_BIN,
    headless: process.env.HEADLESS !== '0',
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 2,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      '--enable-unsafe-extension-debugging',
    ],
  });
}

async function extensionId(context) {
  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 8000 });
  }
  return new URL(worker.url()).host;
}

const UN_STUB = `
  window.__UN_LISTENERS__ = [];
  const stub = {
    inspectedWindow: { tabId: Number(new URL(location.href).searchParams.get('tabId')) || 1 },
    network: {
      onRequestFinished: {
        addListener(cb) { window.__UN_LISTENERS__.push(cb); },
        removeListener(cb) {
          const i = window.__UN_LISTENERS__.indexOf(cb);
          if (i >= 0) window.__UN_LISTENERS__.splice(i, 1);
        },
      },
    },
  };
  for (const target of [globalThis.chrome, globalThis.browser]) {
    if (!target) continue;
    try {
      Object.defineProperty(target, 'devtools', { configurable: true, enumerable: true, writable: true, value: stub });
    } catch (e) { /* ignore */ }
  }
`;

const UN_RECORDS = [
  {
    url: 'https://api.shop.example.com/api/order/create',
    method: 'POST',
    status: 200,
    resourceType: 'xhr',
    contentType: 'application/json',
    time: 186,
  },
  {
    url: 'https://api.shop.example.com/api/order/detail?id=20261202',
    method: 'GET',
    status: 200,
    resourceType: 'fetch',
    contentType: 'application/json',
    time: 92,
  },
  {
    url: 'https://api.shop.example.com/api/cart/list',
    method: 'GET',
    status: 304,
    resourceType: 'fetch',
    contentType: 'application/json',
    time: 24,
  },
  {
    url: 'https://api.shop.example.com/api/user/profile',
    method: 'GET',
    status: 401,
    resourceType: 'xhr',
    contentType: 'application/json',
    time: 138,
  },
  {
    url: 'https://cdn.shop.example.com/assets/app.4f2c.js',
    method: 'GET',
    status: 200,
    resourceType: 'fetch',
    contentType: 'application/javascript',
    time: 312,
  },
  {
    url: 'https://api.shop.example.com/api/pay/prepare',
    method: 'POST',
    status: 500,
    resourceType: 'xhr',
    contentType: 'application/json',
    time: 1240,
  },
  {
    url: 'https://api.shop.example.com/api/promo/list',
    method: 'GET',
    status: 200,
    resourceType: 'fetch',
    contentType: 'application/json',
    time: 61,
  },
  {
    url: 'https://api.shop.example.com/api/order/submit',
    method: 'PUT',
    status: 204,
    resourceType: 'xhr',
    contentType: 'text/plain',
    time: 210,
  },
  {
    url: 'https://api.shop.example.com/api/legacy/ping',
    method: 'HEAD',
    status: 200,
    resourceType: 'fetch',
    contentType: 'text/plain',
    time: 12,
  },
  {
    url: 'https://api.shop.example.com/api/search?q=keyboard',
    method: 'GET',
    status: 200,
    resourceType: 'fetch',
    contentType: 'application/json',
    time: 74,
  },
];

async function captureUnetworkData(context, url) {
  const page = await context.newPage();
  await page.addInitScript(UN_STUB);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url + '?tabId=1', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="record"]');
  await page.click('[data-testid="record"]');
  await page.waitForTimeout(300);
  await page.evaluate((records) => {
    const listeners = window.__UN_LISTENERS__ ?? [];
    records.forEach((item, index) => {
      const record = {
        _resourceType: item.resourceType,
        request: { url: item.url, method: item.method, headers: [], queryString: [] },
        response: { status: item.status, headers: [{ name: 'content-type', value: item.contentType }] },
        time: item.time,
        getContent(cb) {
          cb('{"ok":true,"index":' + index + '}');
        },
      };
      listeners.forEach((fn) => fn(record));
    });
  }, UN_RECORDS);
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT_DIR, 'unetwork-data.png') });
  console.log('saved unetwork-data');
  await page.evaluate(async () => {
    const host = document.querySelector('.un-name-cell');
    if (host) {
      host.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
  });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT_DIR, 'unetwork-drawer.png') });
  console.log('saved unetwork-drawer');
  await page.close();
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const context = await launch();
  const id = await extensionId(context);
  const base = `chrome-extension://${id}`;
  const mainUrl = `${base}/main.html`;
  const unUrl = `${base}/unetwork.html`;
  const dnrUrl = `${base}/dnr.html`;
  console.log('extension id:', id);

  const page = await context.newPage();
  await page.goto(mainUrl);
  await page.evaluate(async (list) => {
    await chrome.storage.local.set({
      ajaxDataList: list,
      ajaxToolsSwitchOn: true,
      ajaxToolsSkin: 'light',
      ajaxToolsLocale: 'zh',
      ajaxToolsTopLevelOnly: true,
      ajaxToolsSwitchOnNot200: false,
      iframeVisible: false,
    });
  }, upgradeGroups(mockRules()));

  async function shot(url, name, { width = 580, height = 900, before, after, target = page, fullPage = false } = {}) {
    await target.setViewportSize({ width, height });
    await target.goto(url);
    await target.waitForTimeout(700);
    if (before) {
      await before(target);
    }
    await target.waitForTimeout(250);
    await target.screenshot({ path: path.join(OUT_DIR, name + '.png'), fullPage });
    if (after) {
      await after(target);
    }
    console.log('saved', name);
  }

  if (want('main')) {
    await shot(mainUrl, 'main-light-580');
    await shot(mainUrl, 'main-light-1280', { width: 1280 });
    await shot(mainUrl, 'main-light-420', { width: 420, height: 820 });
    await page.evaluate(async () => chrome.storage.local.set({ ajaxToolsSkin: 'dark' }));
    await shot(mainUrl, 'main-dark-580');
    await shot(mainUrl, 'main-dark-1280', { width: 1280 });
    await page.evaluate(async () => chrome.storage.local.set({ ajaxToolsSkin: 'light' }));
    await shot(mainUrl, 'main-settings', {
      width: 720,
      before: async (p) => {
        await p.locator('.at-topbar-actions .at-icon-btn').first().click();
        await p.waitForTimeout(400);
      },
    });
    await shot(mainUrl, 'main-scope', {
      width: 720,
      before: async (p) => {
        await p.locator('.at-scope-chip').first().click();
        await p.waitForTimeout(400);
      },
    });
    await shot(mainUrl, 'main-search', {
      width: 580,
      before: async (p) => {
        await p.locator('.at-search-input').fill('订单');
        await p.waitForTimeout(400);
      },
    });
    await shot(mainUrl, 'main-noresult', {
      width: 580,
      before: async (p) => {
        await p.locator('.at-search-input').fill('zzzz-no-match');
        await p.waitForTimeout(400);
      },
    });
    await shot(mainUrl, 'main-collapsed', {
      width: 580,
      before: async (p) => {
        await p.locator('.at-group-toggle').evaluateAll((els) => els.forEach((el) => el.click()));
        await p.waitForTimeout(400);
      },
    });
    await shot(mainUrl, 'main-empty', {
      width: 580,
      before: async (p) => {
        await p.evaluate(async () => chrome.storage.local.set({ ajaxDataList: [] }));
        await p.reload();
        await p.waitForTimeout(600);
      },
      after: async (p) => {
        await p.evaluate(async (list) => chrome.storage.local.set({ ajaxDataList: list }), upgradeGroups(mockRules()));
      },
    });
  }

  if (want('pip')) {
    const pipUrl = mainUrl + '?pip=1';
    await shot(pipUrl, 'main-pip-580', { width: 580, height: 680 });
    await shot(pipUrl, 'main-pip-420', { width: 420, height: 620 });
  }
  if (want('modal')) {
    await shot(mainUrl, 'main-modal', {
      width: 1280,
      before: async (p) => {
        await p.locator('.ajax-tools-textarea-edit').first().click({ force: true });
        await p.waitForTimeout(900);
      },
    });
  }
  if (want('unetwork')) {
    await shot(unUrl, 'unetwork-empty', { width: 1280, height: 800 });
    await page.evaluate(async () => chrome.storage.local.set({ ajaxToolsSkin: 'dark' }));
    await shot(unUrl, 'unetwork-empty-dark', { width: 1280, height: 800 });
    await page.evaluate(async () => chrome.storage.local.set({ ajaxToolsSkin: 'light' }));
  }
  if (want('unetwork')) {
    await captureUnetworkData(context, unUrl);
  }
  if (want('dnr')) {
    await shot(dnrUrl, 'dnr', { width: 1280, height: 800 });
    await shot(dnrUrl, 'dnr-help', {
      width: 1280,
      height: 800,
      before: async (p) => {
        await p.locator('[data-testid="dnr-help"]').click();
        await p.waitForTimeout(300);
      },
    });
  }
  if (want('side')) {
    // 在真实网页上展开右侧拦截面板；iframe 里是 main.html
    const host = await context.newPage();
    await host.goto(mainUrl);
    await host.evaluate(async () => chrome.storage.local.set({ iframeVisible: true, ajaxToolsSkin: 'light' }));
    await host.setViewportSize({ width: 1440, height: 900 });
    await host.goto(MOCK_URL, { waitUntil: 'domcontentloaded' });
    await host.waitForSelector('.ajax-interceptor-container', { timeout: 8000 }).catch(() => null);
    await host.waitForTimeout(1600);
    await host.screenshot({ path: path.join(OUT_DIR, 'side-light.png') });
    console.log('saved side-light');
    await host.locator('.abar-icon').first().click();
    await host.waitForTimeout(900);
    await host.locator('.ajax-interceptor-container').screenshot({ path: path.join(OUT_DIR, 'side-mini.png') });
    console.log('saved side-mini');
    await host.locator('.abar-icon').first().click();
    await host.waitForTimeout(900);
    const setter = await context.newPage();
    await setter.goto(mainUrl);
    await setter.evaluate(async () => chrome.storage.local.set({ ajaxToolsSkin: 'dark' }));
    await setter.close();
    await host.reload({ waitUntil: 'domcontentloaded' });
    await host.waitForTimeout(1600);
    await host.screenshot({ path: path.join(OUT_DIR, 'side-dark.png') });
    console.log('saved side-dark');
    await host.close();
  }

  await context.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
