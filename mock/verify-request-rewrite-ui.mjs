#!/usr/bin/env node
/**
 * 请求改写 UI 回归：真实 Chromium 扩展 + DOM 交互 + 隔离的回显服务。
 *
 * 用例来源：docs/request-rewrite-test-cases.md
 * F1–F11 / G1–G8 / H1–H8 / I7–I12，以及 A10 / C18 / E2 / E5 的界面提示。
 *
 * 运行：node mock/verify-request-rewrite-ui.mjs
 * 可选：BROWSER_BIN=/path/to/chromium HEADLESS=0 node mock/verify-request-rewrite-ui.mjs
 * 使用现有 .output/chrome-mv3；本脚本从不 build，不连接或复用其它套件的浏览器/服务。
 *
 * 仅夹具、网络事件及 DevTools API 打桩使用 evaluate；不读写 Vue 组件实例、ref 或 Monaco model。
 * 除 A10 必须保留旧结构的负例外，种规则均经 seedRules 的后台队列，且传入已打开的扩展页。
 * 未实现的入口、关闭保护或只读范围必须失败，不跳过、不迁移旧规则、不补兜底方案。
 * 不生成报告/截图文件；临时 profile 和本地服务在 finally 中清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { seedRules, storedRules } from './panelHelpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, '.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const TIMEOUT = 8000;
const results = [];
const pageErrors = [];
const apiAttempts = [];
const requests = [];
let context;
let worker;
let senderPage;
let extensionOrigin;
let origin;
let profile;

function record(label, error) {
  results.push({ label, ok: !error });
  console.log(`${error ? 'FAIL' : 'PASS'} ${label}`);
  if (error) {
    console.error(String(error.stack ?? error));
  }
}

/** 单项断言失败也保留后续检查；交互前置失败则由场景边界捕获。 */
async function verify(label, assertion) {
  try {
    await assertion();
    record(label);
  } catch (error) {
    record(label, error);
  }
}

async function poll(read, accept, message, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  let actual;
  do {
    actual = await read();
    if (accept(actual)) return actual;
    await delay(80);
  } while (Date.now() < deadline);
  assert.fail(`${message}；最后读数 ${JSON.stringify(actual)}`);
}

async function stable(read, expected, message, duration = 900) {
  const deadline = Date.now() + duration;
  do {
    assert.deepEqual(await read(), expected, message);
    await delay(100);
  } while (Date.now() < deadline);
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exactText = (text) => new RegExp(`^\\s*${escapeRe(text)}\\s*$`);
const ruleRow = (page, key) => page.locator(`[data-rule-key="${key}"]`);
const schemeRow = (page, id) => page.locator(`[data-scheme-id="${id}"]`);
const responseRow = (page, id) => page.locator(`[data-variant-id="${id}"]`);
const requestModal = (page) => page.locator('.at-rw-modal:visible');
const responseModal = (page) => page.locator('.at-ve-modal:visible');
const operationRow = (modal, section, index = 0) => modal.locator(`[data-rw-row="${section}-${index}"]`);
const readRule = async (key) =>
  (await storedRules(worker)).flatMap((group) => group.interfaceList).find((rule) => rule.key === key);
const waitRule = (key, accept, message) => poll(() => readRule(key), accept, message);
const requestSchemes = async (key) => (await readRule(key))?.lanes.request.schemes ?? [];

const scheme = (id, actions, extra = {}) => ({
  id,
  name: id,
  enabled: true,
  conditions: [],
  conditionMode: 'all',
  actions,
  ...extra,
});
const mock = (id, responseText = '{"mock":true}', extra = {}) => ({
  id,
  name: id,
  open: true,
  executionMode: 'mock',
  language: 'json',
  responseText,
  conditions: [],
  conditionMode: 'all',
  ...extra,
});
const transform = (id, extra = {}) =>
  mock(id, 'return args.originalResponse;', { language: 'javascript', executionMode: 'transform', ...extra });
function rule(key, request = `/api/${key}`, { schemes = [], responses = [], ...extra } = {}) {
  return {
    key,
    open: true,
    request,
    requestDes: key,
    alias: key,
    matchType: 'normal',
    matchMethod: 'POST',
    responseText: '',
    language: 'json',
    replacementStatusCode: '',
    sseKeepOpen: false,
    lanes: { request: { enabled: true, schemes }, response: { enabled: true } },
    responses,
    ...extra,
  };
}
function group(rules, expanded = rules.map((entry) => entry.key)) {
  return {
    id: 'ui-group',
    summaryText: 'UI 回归分组',
    headerClass: 'ajax-tools-color-blue',
    collapsed: false,
    collapseActiveKeys: expanded,
    interfaceList: rules,
  };
}

const SETTINGS = {
  ajaxToolsLocale: 'zh',
  ajaxToolsSkin: 'light',
  ajaxToolsSwitchOn: true,
  ajaxToolsSwitchOnNot200: true,
  ajaxToolsTopLevelOnly: true,
  ajaxToolsCaptureOn: false,
  ajaxToolsShowUnmatchedGroups: true,
  unetworkMetaSource: 'auto',
  unetworkMergeWindow: 1500,
};

// 只提供本 suite 用的页面和回显接口，随机端口，不依赖 mock/server.mjs 的固定端口。
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/favicon.ico') return response.writeHead(204).end();
  if (!url.pathname.startsWith('/api/')) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return response.end(
      '<!doctype html><html lang="zh"><meta charset="utf-8"><title>Request rewrite UI fixture</title><h1>请求改写 UI 回归宿主页</h1></html>',
    );
  }
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const entry = {
      path: request.url,
      method: request.method,
      headers: request.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(entry);
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ real: true, ...entry }));
  });
  request.on('error', () => response.destroy());
  return undefined;
});

/** 每个场景持有自己的页面；即使断言/交互抛错也不把残留草稿带到下个场景。 */
async function scenario(title, run) {
  console.log(`\n[${title}]`);
  const pages = [];
  const open = async (url, { width = 1100, height = 1000, stub = false } = {}) => {
    const page = await context.newPage();
    pages.push(page);
    page.on('pageerror', (error) => pageErrors.push({ scenario: title, url: page.url(), message: error.message }));
    await page.setViewportSize({ width, height });
    if (stub) {
      await page.addInitScript(installDevtoolsStub);
    }
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    return page;
  };
  const openMain = async (options) => {
    const page = await open(`${extensionOrigin}/main.html`, options);
    await page.locator('.at-topbar').waitFor();
    return page;
  };
  const seed = async (rules, expanded, settings = {}) => {
    await seedRules(worker, [group(rules, expanded)], { ...SETTINGS, ...settings }, senderPage);
    await poll(
      () => storedRules(worker),
      (list) => list[0]?.interfaceList.length === rules.length,
      '队列种数据未落库',
    );
  };
  const host = async () => {
    const page = await open(`${origin}/fixture`);
    await page.waitForFunction(() => window.__ajaxToolsPageScript === true);
    await page.locator('.ajax-interceptor-container').waitFor();
    const tabId = await worker.evaluate(
      async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
      page.url(),
    );
    assert.ok(Number.isInteger(tabId), '找不到真实宿主页 tabId');
    return { page, tabId };
  };
  const panel = async (tabId) => {
    const page = await open(`${extensionOrigin}/unetwork.html?tabId=${tabId}`, { stub: true });
    await page.locator('[data-testid="record"]').waitFor();
    assert.equal(await page.evaluate(() => window.__UI_STUB_ERROR__), '', 'DevTools stub 挂载失败');
    await page.locator('[data-testid="record"]').click();
    await poll(
      () =>
        page.evaluate(() => ({
          recording: document.querySelector('[data-testid="record"]')?.classList.contains('is-record'),
          listeners: window.__UI_NETWORK_LISTENERS__.length,
          connected: !!document.querySelector('.un-capture-badge'),
        })),
      (state) => state.recording && state.listeners === 1 && state.connected,
      '捕获链路/DevTools 监听器未就绪',
    );
    // 让 background -> content -> pageScript 的开启消息抵达；不重复发请求探测。
    await delay(250);
    return page;
  };
  try {
    await run({ openMain, seed, host, panel });
  } catch (error) {
    record(`${title}（场景未完成）`, error);
  } finally {
    for (const page of pages.reverse()) {
      try {
        await page.close();
      } catch (error) {
        record(`${title} 页面清理`, error);
      }
    }
  }
}

// 与 e2e-unetwork.mjs 相同的可枚举双入口打桩；只注入 DevTools 网络事件，不碰组件状态。
function installDevtoolsStub() {
  window.__UI_NETWORK_LISTENERS__ = [];
  window.__UI_STUB_ERROR__ = '';
  const stub = {
    inspectedWindow: { tabId: Number(new URL(location.href).searchParams.get('tabId')) },
    network: {
      onRequestFinished: {
        addListener(listener) {
          window.__UI_NETWORK_LISTENERS__.push(listener);
        },
        removeListener(listener) {
          const index = window.__UI_NETWORK_LISTENERS__.indexOf(listener);
          if (index >= 0) {
            window.__UI_NETWORK_LISTENERS__.splice(index, 1);
          }
        },
      },
    },
  };
  for (const target of [globalThis.chrome, globalThis.browser]) {
    if (!target) continue;
    try {
      Object.defineProperty(target, 'devtools', { configurable: true, enumerable: true, writable: true, value: stub });
    } catch (error) {
      window.__UI_STUB_ERROR__ += String(error);
    }
  }
}

async function selectOption(page, control, label) {
  await control.click();
  const option = page.locator('.n-base-select-option:visible').filter({ hasText: exactText(label) });
  await option.waitFor();
  await option.click();
}
async function selectOptions(page, control) {
  await control.click();
  await page.locator('.n-base-select-option:visible').first().waitFor();
  const labels = (await page.locator('.n-base-select-option:visible').allTextContents()).map((text) => text.trim());
  await page.keyboard.press('Escape');
  return labels;
}
async function menu(page, button, label) {
  await button.click();
  const option = page.locator('.n-dropdown-option-body:visible').filter({ hasText: exactText(label) });
  await option.waitFor();
  await option.click();
}
const schemeMenu = (page, id, label) =>
  menu(page, schemeRow(page, id).locator('.at-variant-head button[aria-label="更多"]'), label);
const responseMenu = (page, id, label) =>
  menu(page, responseRow(page, id).locator('.at-variant-head button[aria-label="更多"]'), label);
async function expandRule(page, key) {
  const row = ruleRow(page, key);
  await row.waitFor();
  if (!(await row.locator('[data-lane="request"]').isVisible())) {
    await row.locator('.at-rule-header .at-rule-method').click();
  }
  await row.locator('[data-lane="request"]').waitFor();
}
async function openRequest(page, key, id) {
  await expandRule(page, key);
  const opener = id
    ? schemeRow(page, id).locator('[data-scheme-edit]')
    : ruleRow(page, key).locator('[data-lane-add="request"]');
  await opener.focus();
  await opener.click();
  await requestModal(page).waitFor();
  return requestModal(page);
}
async function addOperation(modal, section, key, value, page, op = 'set') {
  const toggle = modal.locator(`[data-rw-toggle="${section}"]`);
  if ((await toggle.getAttribute('aria-checked')) !== 'true') {
    await toggle.click();
  }
  const index = await modal.locator(`[data-rw-row^="${section}-"]`).count();
  await modal.locator(`[data-rw-add="${section}"]`).click();
  const row = operationRow(modal, section, index);
  if (op === 'remove') {
    await selectOption(page, row.locator('.at-rw-row-op'), '移除');
  }
  await row.locator('.at-rw-row-key input').fill(key);
  if (op === 'set') {
    await row.locator('.at-rw-row-value input').fill(value);
  }
  return row;
}
async function saveRequest(page, key, accept) {
  await requestModal(page).locator('[data-rw-save]').click();
  await requestModal(page).waitFor({ state: 'hidden' });
  return waitRule(key, accept, '请求方案保存未落库');
}
async function cancelRequest(page) {
  await requestModal(page).getByRole('button', { name: '取消', exact: true }).click();
  await requestModal(page).waitFor({ state: 'hidden' });
}
async function discard(page) {
  const button = page.getByRole('button', { name: '放弃修改', exact: true });
  await button.waitFor();
  await button.click();
  await button.waitFor({ state: 'hidden' });
}
async function pasteMonaco(page, text) {
  const editor = responseModal(page).locator('.monaco-editor');
  await editor.waitFor();
  await editor.locator('.view-lines').click();
  await page.keyboard.press(`${MOD}+A`);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press(`${MOD}+V`);
  // 不用 Escape：全屏编辑器把 Esc 当作关闭请求（有改动时会弹放弃确认盖住保存按钮）。
  // 点编辑器标题栏即可收起 Monaco 的补全浮层并让焦点离开正文。
  await responseModal(page).locator('.at-ve-editor-label').click();
}
async function fetchHost(page, url, init) {
  return page.evaluate(
    async ([target, options]) => {
      const response = await fetch(target, options);
      return { status: response.status, text: await response.text() };
    },
    [url, init],
  );
}
async function feedSample(panel, sample) {
  const count = await panel.evaluate((item) => {
    const entry = {
      _resourceType: 'fetch',
      pageUrl: item.pageUrl,
      request: {
        url: item.url,
        method: 'POST',
        headers: [
          { name: 'content-type', value: 'application/json' },
          { name: 'authorization', value: item.auth },
          { name: 'x-remove', value: 'remove-me' },
        ],
        queryString: [...new URL(item.url).searchParams].map(([name, value]) => ({ name, value })),
        postData: { mimeType: 'application/json', text: item.body },
      },
      response: { status: 201, headers: [{ name: 'content-type', value: 'application/json' }] },
      requestHeadersKnown: true,
      requestBodyAvailability: 'available',
      getContent(callback) {
        callback('{"captured":true}');
      },
    };
    for (const listener of window.__UI_NETWORK_LISTENERS__) listener(entry);
    return window.__UI_NETWORK_LISTENERS__.length;
  }, sample);
  assert.equal(count, 1, '样本必须进入真实 onRequestFinished 监听器');
  await panel.locator(`[data-testid="open-drawer"][title="${sample.url}"]`).waitFor();
}
async function openCapturedRequest(panel, url) {
  await panel.locator(`[data-testid="open-drawer"][title="${url}"]`).click();
  await panel.locator('[data-testid="add-rule-menu"]').click();
  await panel
    .locator('.n-dropdown-option-body:visible')
    .filter({ hasText: exactText('请求改写') })
    .click();
  await panel.locator('.at-rw-capture-modal:visible').waitFor();
  return panel.locator('.at-rw-capture-modal:visible');
}
const replayState = async (panel) => ({
  attempts: apiAttempts.length,
  received: requests.length,
  rows: await panel.locator('[data-testid="open-drawer"]').count(),
});

async function runSuite() {
  await scenario('A10 旧规则不迁移，首次打开主面板提示', async ({ openMain, host }) => {
    // 负例不能用 seedRules：它为存量测试适配旧夹具，会把本例错误地升级成当前规则。
    await worker.evaluate(async (settings) => {
      await chrome.storage.local.remove('ajaxToolsLegacyNotice');
      await chrome.storage.local.set({
        ...settings,
        ajaxDataList: [
          {
            id: 'legacy-group',
            summaryText: '旧规则',
            headerClass: '',
            collapseActiveKeys: [],
            interfaceList: [
              {
                key: 'legacy-ui',
                open: true,
                matchType: 'normal',
                request: '/api/legacy-ui',
                matchMethod: 'POST',
                language: 'json',
                responseText: '{"legacyShouldNotRun":true}',
                replacementStatusCode: '299',
              },
            ],
          },
        ],
      });
    }, SETTINGS);
    const { page: web, tabId } = await host();
    await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
    const sideFrame = () => web.frames().find((frame) => frame.url().startsWith(`${extensionOrigin}/main.html`));
    await poll(
      () => sideFrame()?.url(),
      (url) => !!url,
      '宿主侧栏扩展页面未加载',
    );
    const result = await fetchHost(web, '/api/legacy-ui', { method: 'POST' });
    await verify('A10 旧结构未拦截真实请求', () => {
      assert.equal(result.status, 200);
      assert.equal(JSON.parse(result.text).real, true);
      assert.ok(requests.some((entry) => entry.path === '/api/legacy-ui'));
    });
    const main = await openMain();
    await verify('A10 首次主面板（含宿主 iframe）显示旧规则不再支持提示', async () => {
      await poll(
        async () => {
          const texts = await main.locator('.at-toast').allTextContents();
          for (const frame of web.frames().filter((entry) => entry.url().startsWith(`${extensionOrigin}/main.html`))) {
            texts.push(...(await frame.locator('.at-toast').allTextContents()));
          }
          return texts;
        },
        (texts) => texts.some((text) => /旧版本.*不再受支持/.test(text)),
        '首次主面板未显示旧规则提示',
      );
    });
    await verify('A10 旧规则无自动迁移，运行时列表过滤它且面板不显示旧规则', async () => {
      const raw = await worker.evaluate(
        async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? [],
      );
      const snapshot = await senderPage.evaluate(async () =>
        chrome.runtime.sendMessage({ type: 'ajaxTools_rules', version: 1, action: 'read' }),
      );
      assert.equal(raw[0]?.interfaceList?.[0]?.lanes, undefined, '存量数据不能被升级成请求改写方案');
      assert.deepEqual(
        snapshot.snapshot.list.flatMap((entry) => entry.interfaceList),
        [],
      );
      assert.equal(await main.locator('[data-rule-key="legacy-ui"]').count(), 0);
    });
    await main.reload({ waitUntil: 'domcontentloaded' });
    await main.locator('.at-topbar').waitFor();
    await web.reload({ waitUntil: 'domcontentloaded' });
    await web.waitForFunction(() => window.__ajaxToolsPageScript === true);
    await web.locator('.ajax-interceptor-container').waitFor();
    await poll(
      () => sideFrame()?.url(),
      (url) => !!url,
      '刷新后宿主侧栏扩展页面未加载',
    );
    await verify('A10 首次提示标记为 seen，主面板/新宿主 iframe 刷新都不重复提示', async () => {
      await stable(
        async () => {
          const texts = await main.locator('.at-toast').allTextContents();
          const frame = sideFrame();
          if (frame) {
            texts.push(...(await frame.locator('.at-toast').allTextContents()));
          }
          return texts;
        },
        [],
        '刷新后旧规则提示重复出现',
        700,
      );
      const notice = await worker.evaluate(
        async () => (await chrome.storage.local.get('ajaxToolsLegacyNotice')).ajaxToolsLegacyNotice,
      );
      assert.equal(notice, 'seen');
    });
  });

  await scenario('F5 新建规则的两个分区都为空', async ({ seed, openMain }) => {
    await seed([], []);
    const main = await openMain();
    await main.locator('.ajax-tools-add-rule').click();
    const created = await poll(
      () => storedRules(worker),
      (list) => list[0]?.interfaceList.length === 1,
      '新规则未保存',
    );
    const added = created[0].interfaceList[0];
    await verify('F5 没有默认请求方案，也没有默认响应/兜底', async () => {
      assert.deepEqual(added.lanes.request.schemes, []);
      assert.deepEqual(added.responses, []);
      assert.equal(await ruleRow(main, added.key).locator('[data-scheme-id], [data-variant-id]').count(), 0);
      assert.match(await ruleRow(main, added.key).locator('[data-lane-chip="request"]').innerText(), /未配置/);
      assert.match(await ruleRow(main, added.key).locator('[data-lane-chip="response"]').innerText(), /未配置/);
    });
  });

  await scenario('G1–G4/G7/G8 空行校验、持续错误、请求体模式与保存', async ({ seed, openMain }) => {
    await seed([rule('editor')]);
    const main = await openMain();
    const modal = await openRequest(main, 'editor');
    await verify('G1 新建方案默认没有动作，URL/method 保持原样', async () => {
      assert.equal(await modal.locator('[data-rw-input="name"] input').inputValue(), '');
      for (const section of ['url', 'method', 'query', 'header', 'body', 'script']) {
        assert.equal(
          await modal.locator(`[data-rw-toggle="${section}"]`).getAttribute('aria-checked'),
          'false',
          section,
        );
      }
      for (const section of ['url', 'method']) {
        assert.match(await modal.locator(`[data-rw-section="${section}"]`).innerText(), /保持原样/);
      }
      assert.equal(await modal.locator('[data-rw-row]').count(), 0);
    });
    await modal.locator('[data-rw-save]').click();
    await verify('G2 空方案不能保存，给出至少配置一项的原因', async () => {
      assert.match(await modal.locator('[data-rw-error]').innerText(), /至少配置一项/);
      assert.deepEqual(await requestSchemes('editor'), []);
    });
    await modal.locator('[data-rw-toggle="url"]').click();
    await modal.locator('[data-rw-save]').click();
    await verify('已启用但未填写的目标 URL 会阻止保存并定位原因', async () => {
      assert.match(await modal.locator('[data-rw-url-incomplete]').innerText(), /填写目标 URL/);
      assert.match(await modal.locator('[data-rw-error]').innerText(), /空的操作行/);
      assert.deepEqual(await requestSchemes('editor'), []);
    });
    await modal.locator('[data-rw-toggle="url"]').click();
    for (const section of ['query', 'header']) {
      await modal.locator(`[data-rw-toggle="${section}"]`).click();
      await modal.locator(`[data-rw-add="${section}"]`).click();
    }
    await modal.locator('[data-rw-save]').click();
    await verify('G3 空 Query/Header 行不计数，保存阻止并聚焦第一处空行', async () => {
      assert.match(await modal.locator('[data-rw-error]').innerText(), /空的操作行/);
      for (const section of ['query', 'header']) {
        assert.match(await modal.locator(`[data-rw-count="${section}"]`).innerText(), /^0\s/);
      }
      assert.equal(
        await main.evaluate(() => document.activeElement?.closest('[data-rw-row]')?.getAttribute('data-rw-row')),
        'query-0',
      );
      assert.deepEqual(await requestSchemes('editor'), []);
    });
    await operationRow(modal, 'query').locator('.at-rw-row-key input').fill('page');
    await modal.locator('[data-rw-save]').click();
    await verify('G3 只填名称仍不完整，不把半行悄悄丢弃后保存', async () => {
      assert.match(await modal.locator('[data-rw-count="query"]').innerText(), /^0\s/);
      assert.match(await modal.locator('[data-rw-error]').innerText(), /空的操作行/);
      assert.deepEqual(await requestSchemes('editor'), []);
    });
    await operationRow(modal, 'query').locator('.at-rw-row-value input').fill('2');
    await modal.locator('[data-rw-save]').click();
    await verify('G3 修好 Query 后定位到未解决的 Header 行', async () => {
      assert.match(await modal.locator('[data-rw-count="query"]').innerText(), /^1\s/);
      assert.match(await modal.locator('[data-rw-count="header"]').innerText(), /^0\s/);
      assert.equal(
        await main.evaluate(() => document.activeElement?.closest('[data-rw-row]')?.getAttribute('data-rw-row')),
        'header-0',
      );
    });
    await operationRow(modal, 'header').locator('.at-rw-row-key input').fill('bad header');
    await operationRow(modal, 'header').locator('.at-rw-row-value input').fill('enabled');
    await modal.locator('[data-rw-toggle="url"]').click();
    await modal.locator('[data-rw-input="url"] input').fill('not-a-url');
    await modal.locator('[data-rw-save]').click();
    await verify('G4 同时显示 URL 和 Header 的具体错误', async () => {
      const issues = await modal.locator('[data-rw-issues]').textContent();
      assert.match(issues, /http\(s\)/);
      assert.match(issues, /Header 名含非法字符/);
    });
    await modal.locator('[data-rw-input="url"] input').fill(`${origin}/api/rewritten`);
    await modal.locator('[data-rw-input="name"] input').fill('表单保存方案');
    await verify('G4 修好 URL 后去别处输入，不清掉仍未解决的 Header 错误', async () => {
      const issues = await modal.locator('[data-rw-issues]').textContent();
      assert.doesNotMatch(issues, /http\(s\)/);
      assert.match(issues, /Header 名含非法字符/);
      assert.equal(
        await modal.locator('[data-rw-section="header"]').evaluate((node) => node.classList.contains('has-issue')),
        true,
      );
    });
    await operationRow(modal, 'header').locator('.at-rw-row-key input').fill('x-ui');
    await modal.locator('[data-rw-toggle="method"]').click();
    await selectOption(main, modal.locator('[data-rw-input="method"]'), 'PUT');
    await addOperation(modal, 'body', 'order.id', '9', main);
    await verify('G8 JSON 字段模式显示字段行，不显示整段编辑区', async () => {
      assert.equal(await modal.locator('[data-rw-row="body-0"]').isVisible(), true);
      assert.equal(await modal.locator('[data-rw-input="body"]').count(), 0);
    });
    await modal.locator('[data-rw-body-mode]').getByText('替换完整 JSON', { exact: true }).click();
    await modal.locator('[data-rw-input="body"] textarea').fill('{"replace":true}');
    await verify('G8 完整 JSON 模式只显示对应正文区', async () => {
      assert.equal(await modal.locator('[data-rw-row^="body-"]').count(), 0);
      assert.equal(await modal.locator('[data-rw-input="body"] textarea').inputValue(), '{"replace":true}');
    });
    await modal.locator('[data-rw-body-mode]').getByText('原文替换', { exact: true }).click();
    await modal.locator('[data-rw-input="body"] textarea').fill('raw=ui');
    await verify('G8 原文模式切换成功', async () =>
      assert.equal(await modal.locator('[data-rw-input="body"] textarea').inputValue(), 'raw=ui'),
    );
    await modal.locator('[data-rw-body-mode]').getByText('修改 JSON 字段', { exact: true }).click();
    const saved = await saveRequest(main, 'editor', (entry) => entry?.lanes.request.schemes.length === 1);
    await verify('G7 保存内容准确，隐藏模式的正文不会串入动作', async () => {
      const entry = saved.lanes.request.schemes[0];
      assert.equal(entry.name, '表单保存方案');
      assert.deepEqual(entry.actions, {
        url: `${origin}/api/rewritten`,
        method: 'PUT',
        query: [{ op: 'set', name: 'page', value: '2' }],
        headers: [{ op: 'set', name: 'x-ui', value: 'enabled' }],
        body: { mode: 'fields', fields: [{ op: 'set', path: 'order.id', value: '9' }] },
      });
      const summary = await schemeRow(main, entry.id).locator('[data-scheme-summary]').textContent();
      for (const text of ['/api/rewritten', 'PUT', 'page', 'x-ui', 'order.id']) assert.ok(summary.includes(text), text);
      assert.deepEqual(saved.responses, []);
    });
  });

  await scenario('G2/G4 URL query 必须明确二选一', async ({ seed, openMain }) => {
    await seed([rule('query-choice')]);
    const main = await openMain();
    let modal = await openRequest(main, 'query-choice');
    await modal.locator('[data-rw-toggle="url"]').click();
    const target = `${origin}/api/rewritten?target=1&tag=a&tag=b`;
    await modal.locator('[data-rw-input="url"] input').fill(target);
    await modal.locator('[data-rw-save]').click();
    await verify('URL 带 query 未选择来源时不能保存，两个选项都没有默认选中', async () => {
      assert.match(await modal.locator('[data-rw-issues]').innerText(), /选择保留原 query 或改用目标 query/);
      assert.equal(await modal.locator('[data-rw-query-source]').getByRole('radio', { checked: true }).count(), 0);
      assert.deepEqual(await requestSchemes('query-choice'), []);
    });
    await modal
      .locator('[data-rw-query-source]')
      .getByText('保留原 query（忽略目标 URL 里的 query）', { exact: true })
      .click();
    const first = await saveRequest(
      main,
      'query-choice',
      (entry) => entry?.lanes.request.schemes[0]?.actions.querySource === 'original',
    );
    const id = first.lanes.request.schemes[0].id;
    await verify('明确保留原 query 的选择已落库', () => {
      assert.equal(first.lanes.request.schemes[0].actions.url, target);
      assert.equal(first.lanes.request.schemes[0].actions.querySource, 'original');
    });
    modal = await openRequest(main, 'query-choice', id);
    await modal.locator('[data-rw-query-source]').getByText('改用目标 query（丢弃原 query）', { exact: true }).click();
    await verify('二选一不能同时选中', async () =>
      assert.equal(await modal.locator('[data-rw-query-source]').getByRole('radio', { checked: true }).count(), 1),
    );
    const second = await saveRequest(
      main,
      'query-choice',
      (entry) => entry?.lanes.request.schemes[0]?.actions.querySource === 'target',
    );
    await verify('改用目标 query 保存为同一个方案，不意外追加/改写 URL', () => {
      assert.equal(second.lanes.request.schemes.length, 1);
      assert.equal(second.lanes.request.schemes[0].id, id);
      assert.deepEqual(second.lanes.request.schemes[0].actions, { url: target, querySource: 'target' });
    });
  });

  for (const close of ['取消', 'Escape', 'X']) {
    await scenario(`G5 ${close} 不能绕过脏检查`, async ({ seed, openMain }) => {
      await seed([rule('dirty')]);
      const main = await openMain();
      const modal = await openRequest(main, 'dirty');
      await modal.locator('[data-rw-input="name"] input').fill('不应保存的草稿');
      await modal.locator('[data-rw-toggle="method"]').click();
      const trigger = async () => {
        if (close === '取消') {
          await modal.getByRole('button', { name: '取消', exact: true }).click();
        } else if (close === 'Escape') {
          await main.keyboard.press('Escape');
        } else {
          await modal.locator('.n-card-header__close').click();
        }
      };
      await trigger();
      await verify(`G5 ${close} 弹出放弃确认，且草稿尚未写库`, async () => {
        await main.getByRole('button', { name: '继续编辑', exact: true }).waitFor();
        assert.equal(await modal.isVisible(), true);
        assert.deepEqual(await requestSchemes('dirty'), []);
      });
      // 没出现确认是产品缺陷，不以重新打开/重造状态来让本场景通过。
      assert.equal(
        await main.getByRole('button', { name: '继续编辑', exact: true }).count(),
        1,
        `${close} 绕过未保存确认`,
      );
      await main.getByRole('button', { name: '继续编辑', exact: true }).click();
      await verify(`G5 ${close} 继续编辑保留用户输入`, async () =>
        assert.equal(await modal.locator('[data-rw-input="name"] input').inputValue(), '不应保存的草稿'),
      );
      await trigger();
      await discard(main);
      await modal.waitFor({ state: 'hidden' });
      const reopened = await openRequest(main, 'dirty');
      await verify(`G5 ${close} 放弃后重开无残留草稿`, async () => {
        assert.equal(await reopened.locator('[data-rw-input="name"] input').inputValue(), '');
        assert.equal(await reopened.locator('[data-rw-toggle="method"]').getAttribute('aria-checked'), 'false');
        assert.deepEqual(await requestSchemes('dirty'), []);
      });
      await cancelRequest(main);
    });
  }

  await scenario('G6 Tab/Shift+Tab 焦点约束与关闭后还焦', async ({ seed, openMain }) => {
    await seed([rule('focus')]);
    const main = await openMain();
    const opener = ruleRow(main, 'focus').locator('[data-lane-add="request"]');
    const modal = await openRequest(main, 'focus');
    const controls = modal.locator('button, input, textarea, select, a[href], [tabindex]');
    const indexes = await controls.evaluateAll((nodes) =>
      nodes.flatMap((node, index) =>
        node.tabIndex >= 0 &&
        !node.disabled &&
        node.getClientRects().length &&
        getComputedStyle(node).visibility !== 'hidden'
          ? [index]
          : [],
      ),
    );
    assert.ok(indexes.length >= 4, '未找到真实可聚焦控件');
    await controls.nth(indexes.at(-1)).focus();
    await main.keyboard.press('Tab');
    await verify('G6 末项 Tab 回到弹窗内部', async () =>
      assert.equal(await modal.evaluate((node) => node.contains(document.activeElement)), true),
    );
    await controls.nth(indexes[0]).focus();
    await main.keyboard.press('Shift+Tab');
    await verify('G6 首项 Shift+Tab 回到弹窗内部', async () =>
      assert.equal(await modal.evaluate((node) => node.contains(document.activeElement)), true),
    );
    await modal.locator('[data-rw-input="name"] input').focus();
    let escaped = false;
    for (let index = 0; index < indexes.length + 2; index += 1) {
      await main.keyboard.press('Tab');
      if (!(await modal.evaluate((node) => node.contains(document.activeElement)))) {
        escaped = true;
      }
    }
    await verify('G6 连续 Tab 不落到背景规则或浏览器文档', () => assert.equal(escaped, false));
    await cancelRequest(main);
    await verify('G6 无改动关闭不弹确认，焦点回到打开按钮', async () => {
      await poll(() => opener.evaluate((node) => document.activeElement === node), Boolean, '关闭后未还焦');
      assert.equal(await main.getByRole('button', { name: '放弃修改', exact: true }).count(), 0);
    });
  });

  await scenario('F6 请求方案编辑/复制/上下移/删除/持久化', async ({ seed, openMain }) => {
    const source = scheme(
      'source',
      { method: 'PUT' },
      { conditions: [{ id: 'source-condition', field: 'query', key: 'mode', op: 'eq', value: 'edit' }] },
    );
    await seed([rule('ordered', undefined, { schemes: [source, scheme('tail', { method: 'PATCH' })] })]);
    const main = await openMain();
    await schemeMenu(main, 'source', '复制方案');
    const copiedRule = await waitRule(
      'ordered',
      (entry) => entry?.lanes.request.schemes.length === 3,
      '复制方案未落库',
    );
    const clone = copiedRule.lanes.request.schemes[1];
    await verify('F6 复制紧跟原方案，方案/条件 id 重建，动作完整复制', () => {
      assert.notEqual(clone.id, source.id);
      assert.notEqual(clone.conditions[0].id, source.conditions[0].id);
      assert.deepEqual(clone.actions, source.actions);
      assert.equal(clone.conditions[0].value, 'edit');
    });
    const modal = await openRequest(main, 'ordered', clone.id);
    await modal.locator('[data-rw-input="name"] input').fill('复制后独立编辑');
    await selectOption(main, modal.locator('[data-rw-input="method"]'), 'DELETE');
    await saveRequest(main, 'ordered', (entry) => entry?.lanes.request.schemes[1]?.actions.method === 'DELETE');
    await verify('F6 编辑复制项不污染原项', async () => assert.deepEqual((await requestSchemes('ordered'))[0], source));
    const order = () => requestSchemes('ordered').then((entries) => entries.map((entry) => entry.id));
    await schemeMenu(main, clone.id, '下移');
    await poll(order, (ids) => ids.join() === ['source', 'tail', clone.id].join(), '下移顺序错误');
    await verify('F6 下移同时改变 DOM 和 storage 顺序', async () =>
      assert.deepEqual(
        await main.locator('[data-scheme-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.schemeId)),
        ['source', 'tail', clone.id],
      ),
    );
    await schemeMenu(main, clone.id, '上移');
    await poll(order, (ids) => ids.join() === ['source', clone.id, 'tail'].join(), '第一次上移顺序错误');
    await schemeMenu(main, clone.id, '上移');
    await poll(order, (ids) => ids.join() === [clone.id, 'source', 'tail'].join(), '第二次上移顺序错误');
    await schemeMenu(main, 'tail', '删除方案');
    await poll(order, (ids) => ids.join() === [clone.id, 'source'].join(), '删除方案未持久化');
    const before = await requestSchemes('ordered');
    await main.close();
    const reopened = await openMain();
    await verify('F6 关掉并重开面板，名称/动作/条件/顺序/删除结果保持', async () => {
      await schemeRow(reopened, clone.id).waitFor();
      assert.deepEqual(
        await reopened.locator('[data-scheme-id]').evaluateAll((nodes) => nodes.map((node) => node.dataset.schemeId)),
        [clone.id, 'source'],
      );
      assert.equal(await schemeRow(reopened, clone.id).locator('.at-variant-name').inputValue(), '复制后独立编辑');
      assert.deepEqual(await requestSchemes('ordered'), before);
      assert.equal(await schemeRow(reopened, 'tail').count(), 0);
    });
  });

  await scenario('F1–F4/F7/F8/F11 分区摘要/开关/遮挡/键盘', async ({ seed, openMain }) => {
    const rich = rule('lanes', undefined, {
      schemes: [scheme('lane-request', { method: 'PUT' })],
      responses: [
        mock('lane-mock'),
        mock('lane-shadowed', '{"conditional":true}', {
          conditions: [{ id: 'lane-c', field: 'query', key: 'debug', op: 'eq', value: '1' }],
        }),
        transform('lane-js'),
      ],
    });
    await seed([rich], []);
    const main = await openMain();
    const row = ruleRow(main, 'lanes');
    await row.waitFor();
    await verify('F1 折叠行显示两个有意义的分区摘要', async () => {
      assert.equal(await row.locator('[data-lane="request"]').isVisible(), false);
      assert.match(await row.locator('[data-lane-chip="request"]').innerText(), /请求改写\s+1\/1/);
      assert.match(await row.locator('[data-lane-chip="response"]').innerText(), /响应处理\s+Mock\s+2.*JS 转换\s+1/);
    });
    await expandRule(main, 'lanes');
    await waitRule('lanes', () => true, '规则不存在');
    const configured = await readRule('lanes');
    await verify('F7 同规则 Mock 完全覆盖请求方案时明确提示', async () =>
      assert.match(
        await schemeRow(main, 'lane-request').locator('[data-scheme-covered]').innerText(),
        /被 Mock 覆盖.*不会执行/,
      ),
    );
    await verify('F8 同阶段无条件方案挡住后面的条件方案', async () => {
      assert.match(
        await responseRow(main, 'lane-shadowed').locator('[data-variant-shadowed]').innerText(),
        /覆盖.*不会执行/,
      );
      assert.equal(
        await responseRow(main, 'lane-js').locator('[data-variant-shadowed]').count(),
        0,
        '静态 Mock 不遮挡 JS 阶段的列表顺序',
      );
    });
    await verify('响应列表明确区分静态 Mock 和真实响应转换阶段', async () => {
      assert.match(await row.locator('[data-stage="mock"]').innerText(), /静态 Mock.*跳过网络/s);
      assert.match(await row.locator('[data-stage="transform"]').innerText(), /JS 真实响应转换.*先发送真实请求/s);
    });
    for (const lane of ['request', 'response']) {
      const toggle = row.locator(`[data-lane-toggle="${lane}"]`);
      await verify(`F11 ${lane} 分区开关有可访问名称`, async () =>
        assert.equal(
          await row.getByRole('switch', { name: lane === 'request' ? '请求改写' : '响应处理', exact: true }).count(),
          1,
        ),
      );
      await toggle.focus();
      await main.keyboard.press('Space');
      await waitRule('lanes', (entry) => entry?.lanes[lane].enabled === false, '空格没有关闭分区');
      // 关闭分区会默认折叠：先展开，才看得到停用说明和方案编辑入口
      const laneCollapse = row.locator(`[data-lane-collapse="${lane}"]`);
      if ((await laneCollapse.getAttribute('aria-expanded')) === 'false') {
        await laneCollapse.click();
        await main.waitForTimeout(200);
      }
      await verify(`${lane === 'request' ? 'F2' : 'F3'} 关闭分区显示已停用，方案仍可编辑且计数保留`, async () => {
        assert.match(await row.locator(`[data-lane-chip="${lane}"]`).innerText(), /已停用/);
        assert.equal(await row.locator(`[data-lane="${lane}"] .at-lane-off-note`).isVisible(), true);
        if (lane === 'request') {
          assert.equal(await schemeRow(main, 'lane-request').locator('[data-scheme-edit]').isEnabled(), true);
          const modal = await openRequest(main, 'lanes', 'lane-request');
          assert.equal(await modal.locator('[data-rw-input="method"]').innerText(), 'PUT');
          await cancelRequest(main);
        } else {
          assert.match(await row.locator('[data-lane-count="response"]').innerText(), /Mock\s+2.*JS 转换\s+1/);
          assert.equal(await responseRow(main, 'lane-mock').locator('.ajax-tools-textarea-edit').isEnabled(), true);
        }
        const saved = await readRule('lanes');
        assert.deepEqual(saved.lanes.request.schemes, configured.lanes.request.schemes);
        assert.deepEqual(saved.responses, configured.responses);
      });
      await toggle.focus();
      await main.keyboard.press('Space');
      await waitRule('lanes', (entry) => entry?.lanes[lane].enabled === true, '空格没有重新开启分区');
    }
    for (const { child, lane, id } of [
      { child: schemeRow(main, 'lane-request'), lane: 'request', id: 'lane-request' },
      { child: responseRow(main, 'lane-mock'), lane: 'response', id: 'lane-mock' },
    ]) {
      const toggle = child.getByRole('switch');
      await verify('F11 方案开关有可访问名称', async () =>
        assert.equal(await child.getByRole('switch', { name: '启用该方案', exact: true }).count(), 1),
      );
      await toggle.focus();
      await poll(() => toggle.evaluate((node) => document.activeElement === node), Boolean, '方案开关未获得焦点');
      await main.keyboard.press('Space');
      await verify('F11 方案可用键盘停用并持久化', async () => {
        await poll(
          () => toggle.getAttribute('aria-checked'),
          (value) => value === 'false',
          '方案未停用',
        );
        await waitRule(
          'lanes',
          (entry) =>
            lane === 'request'
              ? entry?.lanes.request.schemes.find((item) => item.id === id)?.enabled === false
              : entry?.responses.find((item) => item.id === id)?.open === false,
          '方案开关未保存',
        );
      });
      await toggle.focus();
      await poll(() => toggle.evaluate((node) => document.activeElement === node), Boolean, '方案开关未重新获得焦点');
      await main.keyboard.press('Space');
      await poll(
        () => toggle.getAttribute('aria-checked'),
        (value) => value === 'true',
        '方案未重新开启',
      );
      await waitRule(
        'lanes',
        (entry) =>
          lane === 'request'
            ? entry?.lanes.request.schemes.find((item) => item.id === id)?.enabled === true
            : entry?.responses.find((item) => item.id === id)?.open === true,
        '重新开启方案未保存',
      );
    }
    const overall = row.locator('.at-rule-actions').getByRole('switch');
    await overall.click();
    await waitRule('lanes', (entry) => entry?.open === false, '规则总开关未保存');
    await verify('F4 规则总开关关闭后开关状态与两个分区配置一致', async () => {
      assert.equal(await row.evaluate((node) => node.classList.contains('is-disabled')), true);
      assert.equal(await overall.getAttribute('aria-checked'), 'false');
      const saved = await readRule('lanes');
      assert.deepEqual(saved.lanes.request.schemes, configured.lanes.request.schemes);
      assert.deepEqual(saved.responses, configured.responses);
    });
  });

  await scenario('F9 响应方案可删除到空，不补自动 fallback', async ({ seed, openMain, host }) => {
    await seed([rule('remove-all', '/api/remove-all', { responses: [mock('remove-one'), mock('remove-two')] })]);
    const main = await openMain();
    for (const id of ['remove-one', 'remove-two']) {
      await responseMenu(main, id, '删除方案');
      await waitRule('remove-all', (entry) => !entry?.responses.some((item) => item.id === id), '响应方案未删除');
    }
    await main.reload({ waitUntil: 'domcontentloaded' });
    await ruleRow(main, 'remove-all').waitFor();
    await verify('F9 重载后两个分区没有任何方案，摘要未配置', async () => {
      assert.deepEqual((await readRule('remove-all')).responses, []);
      assert.deepEqual(await requestSchemes('remove-all'), []);
      assert.equal(await ruleRow(main, 'remove-all').locator('[data-variant-id]').count(), 0);
      assert.match(await ruleRow(main, 'remove-all').locator('[data-lane-chip="response"]').innerText(), /未配置/);
    });
    const { page: web } = await host();
    const actual = await fetchHost(web, '/api/remove-all', { method: 'POST' });
    await verify('F9 空规则不拦截，服务端真正收到请求', () => {
      assert.equal(JSON.parse(actual.text).real, true);
      assert.ok(requests.some((entry) => entry.path === '/api/remove-all'));
    });
  });

  for (const width of [320, 580]) {
    await scenario(`F10 ${width}px 行头摘要和分区无横向溢出`, async ({ seed, openMain }) => {
      await seed(
        [
          rule('layout', '/api/very-long-parent-rule-path/with/multiple/segments?mode=long-and-readable', {
            alias: '窄侧栏中较长的规则别名',
            schemes: [scheme('layout-request', { url: `${origin}/api/very-long-rewrite-target`, method: 'PUT' })],
            responses: [mock('layout-mock'), transform('layout-js')],
          }),
        ],
        [],
      );
      const main = await openMain({ width });
      await ruleRow(main, 'layout').waitFor();
      async function geometry(expanded) {
        await verify(`F10 ${width}px ${expanded ? '展开' : '折叠'}无横向溢出且摘要可见`, async () => {
          const measured = await main.evaluate(() => {
            const selectors = [
              'html',
              'body',
              '.ajax-tools-iframe-container',
              '.ajax-tools-iframe-body',
              '[data-rule-key="layout"]',
              '.at-rule-header',
              '.at-rule-alias-row',
              '.at-rule-chips',
              '.at-rule-filter',
              '.at-lane',
            ];
            const boxes = selectors.flatMap((selector) =>
              [...document.querySelectorAll(selector)]
                .filter((node) => node.getClientRects().length)
                .map((node) => {
                  const rect = node.getBoundingClientRect();
                  return {
                    selector,
                    scroll: node.scrollWidth,
                    client: node.clientWidth,
                    left: rect.left,
                    right: rect.right,
                  };
                }),
            );
            const chips = [...document.querySelectorAll('[data-lane-chip]')].map((node) => {
              const rect = node.getBoundingClientRect();
              return {
                text: node.textContent.trim(),
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
                scroll: node.scrollWidth,
                client: node.clientWidth,
              };
            });
            const actions = document.querySelector('.at-rule-actions').getBoundingClientRect();
            return {
              width: document.documentElement.clientWidth,
              boxes,
              chips,
              actions: { left: actions.left, right: actions.right, top: actions.top, bottom: actions.bottom },
              wrap: getComputedStyle(document.querySelector('.at-rule-chips')).flexWrap,
              display: getComputedStyle(document.querySelector('.at-rule-chips')).display,
            };
          });
          assert.ok(measured.wrap === 'wrap' || measured.display === 'grid');
          assert.equal(measured.chips.length, 2);
          for (const box of measured.boxes) {
            assert.ok(box.scroll <= box.client + 2, `内部溢出 ${JSON.stringify(box)}`);
            assert.ok(box.left >= -2 && box.right <= measured.width + 2, `容器超出视口 ${JSON.stringify(box)}`);
          }
          for (const chip of measured.chips) {
            assert.ok(chip.left >= -1 && chip.right <= measured.width + 1, `摘要被裁掉 ${JSON.stringify(chip)}`);
            assert.ok(chip.scroll <= chip.client + 1, `摘要文字被截断 ${JSON.stringify(chip)}`);
            const overlap =
              chip.right > measured.actions.left + 1 &&
              chip.left < measured.actions.right - 1 &&
              chip.bottom > measured.actions.top + 1 &&
              chip.top < measured.actions.bottom - 1;
            assert.equal(overlap, false, `摘要与操作区重叠 ${JSON.stringify(chip)}`);
          }
        });
      }
      await geometry(false);
      await expandRule(main, 'layout');
      await geometry(true);
    });
  }

  for (const [type, language] of [
    ['JSON', 'json'],
    ['TXT', 'text/plain'],
    ['HTML', 'html'],
    ['SSE', 'sse'],
    ['WS', 'websocket'],
    ['BIN', 'binary'],
  ]) {
    await scenario(`H1/H3/H5 ${type} 静态 Mock 标签、保存和条件字段`, async ({ seed, openMain }) => {
      await seed([rule('static', '/api/static', { responses: [mock('static-response')] })]);
      const main = await openMain();
      const entry = responseRow(main, 'static-response');
      await entry.waitFor();
      await selectOption(main, entry.locator('.at-variant-type'), type);
      await waitRule(
        'static',
        (parent) => parent?.responses[0]?.language === language && parent.responses[0].executionMode === 'mock',
        '类型选择未保存为静态 Mock',
      );
      await entry.locator('.ajax-tools-textarea-edit').click();
      const modal = responseModal(main);
      await modal.waitFor();
      await verify(`H1 ${type} 明确标为静态 Mock，不发送真实网络`, async () =>
        assert.match(await modal.locator('[data-variant-execution]').innerText(), /静态 Mock · 不发送真实网络/),
      );
      await verify(`H3 ${type} POST 显示服务端副作用提示`, async () =>
        assert.match(await modal.locator('[data-variant-side-effect]').innerText(), /副作用不会发生/),
      );
      await modal.locator('.at-ve-meta-bar').click();
      await modal.locator('.at-filter-add').click();
      const fields = await selectOptions(main, modal.locator('.at-filter-field').first());
      // 关掉字段下拉：下拉菜单盖在条件行上，真实用户也是先收起再操作删除
      await main.keyboard.press('Escape');
      await delay(250);
      await verify(`H5 ${type} 条件字段不含 status`, () => {
        assert.ok(fields.includes('请求方式'), JSON.stringify(fields));
        assert.ok(!fields.includes('状态码'), JSON.stringify(fields));
      });
      await modal.locator('.at-filter-remove').click();
      await modal.locator('.at-identity-alias input').fill(`${type} 已保存`);
      if (type === 'BIN') {
        await modal.locator('input[type="file"]').setInputFiles({
          name: 'ui-fixture.bin',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from([1, 3, 5, 7]),
        });
        await modal.locator('.at-binary-title').filter({ hasText: 'ui-fixture.bin' }).waitFor();
      }
      await modal.locator('[data-variant-save]').click();
      await modal.waitFor({ state: 'hidden' });
      const saved = await waitRule(
        'static',
        (parent) => parent?.responses[0]?.name === `${type} 已保存`,
        '响应编辑器保存未落库',
      );
      await verify(`H1 ${type} 保存后 executionMode=mock，配置不是只改标签`, () => {
        assert.equal(saved.responses[0].executionMode, 'mock');
        assert.equal(saved.responses[0].language, language);
        assert.deepEqual(saved.responses[0].conditions, []);
        if (type === 'BIN') {
          assert.ok(saved.responses[0].binaryKey);
          assert.equal(saved.responses[0].binaryMeta.size, 4);
        }
      });
    });
  }

  await scenario('H2/H6 JavaScript 真实响应转换与 status 条件', async ({ seed, openMain }) => {
    await seed([rule('js')]);
    const main = await openMain();
    await ruleRow(main, 'js').locator('[data-lane-add="response"]').click();
    const modal = responseModal(main);
    await modal.waitFor();
    await selectOption(main, modal.locator('.ajax-tools-monaco-language-select'), 'javascript');
    await verify('H2 JavaScript 显示先发真实请求的执行标签，没有静态副作用警告', async () => {
      assert.match(await modal.locator('[data-variant-execution]').innerText(), /真实响应转换 · 先发送真实请求/);
      assert.equal(await modal.locator('[data-variant-side-effect]').count(), 0);
    });
    await modal.locator('.at-ve-meta-bar').click();
    await modal.locator('.at-filter-add').click();
    await selectOption(main, modal.locator('.at-filter-field'), '状态码');
    await modal.locator('.at-filter-value input').fill('500');
    const body = 'return args.originalResponse;';
    await pasteMonaco(main, body);
    await modal.locator('[data-variant-save]').click();
    await modal.waitFor({ state: 'hidden' });
    const saved = await waitRule('js', (entry) => entry?.responses.length === 1, 'JS 方案未保存');
    await verify('H2/H6 实际保存 transform、脚本原文和 status=500 条件', () => {
      const response = saved.responses[0];
      assert.equal(response.executionMode, 'transform');
      assert.equal(response.responseText, body);
      assert.equal(response.conditions[0].field, 'status');
      assert.equal(response.conditions[0].value, '500');
    });
  });

  await scenario('H4 GET 静态 Mock 不显示副作用提示', async ({ seed, openMain }) => {
    await seed([rule('get-mock', undefined, { matchMethod: 'GET' })]);
    const main = await openMain();
    await ruleRow(main, 'get-mock').locator('[data-lane-add="response"]').click();
    const modal = responseModal(main);
    await modal.waitFor();
    await verify('H4 GET 仍显示 Mock 执行标签，但无副作用警告', async () => {
      assert.match(await modal.locator('[data-variant-execution]').innerText(), /静态 Mock/);
      assert.equal(await modal.locator('[data-variant-side-effect]').count(), 0);
    });
  });

  await scenario('H7 U-Network“响应”与列表加号共用响应编辑器', async ({ seed, openMain, host, panel }) => {
    await seed([rule('response-entry')]);
    const main = await openMain();
    await ruleRow(main, 'response-entry').locator('[data-lane-add="response"]').click();
    await responseModal(main).waitFor();
    await verify('H7 列表加号进入同一个可编辑响应方案入口，不先落空行', async () => {
      assert.equal(await responseModal(main).locator('[data-variant-save]').count(), 1);
      assert.deepEqual((await readRule('response-entry')).responses, []);
    });
    await responseModal(main).getByRole('button', { name: '取消', exact: true }).click();
    await responseModal(main).waitFor({ state: 'hidden' });

    const { page: web, tabId } = await host();
    const network = await panel(tabId);
    const sample = {
      url: `${origin}/api/response-entry`,
      pageUrl: web.url(),
      auth: 'Bearer response-entry',
      body: '{"a":1}',
    };
    await feedSample(network, sample);
    await network.locator('[data-testid="open-drawer"]').click();
    await menu(network, network.locator('[data-testid="add-rule-menu"]'), '响应');
    const captureModal = network.locator('.n-modal:visible').last();
    await captureModal.waitFor();
    await verify('H7 详情“响应”进入捕获响应创建流程（与列表批量添加同一弹窗）', async () => {
      // 侧栏加号打开的是规则内响应方案编辑器；捕获详情/列表走的是带目标规则与冲突预检的捕获响应创建弹窗。
      // 两者都只有一个响应编辑入口，不在保存前要求选择 Mock / 真实响应转换模式。
      assert.equal(await responseModal(network).count(), 0);
      assert.equal(await captureModal.locator('.at-captured-item').count(), 1, '捕获响应创建流程应展示本次捕获');
      assert.equal(await captureModal.locator('.at-captured-preview').count(), 1, '应展示保存后的匹配与冲突预览');
      assert.equal(await captureModal.locator('.at-group-picker').count(), 1, '应能选择目标分组/规则');
    });
    // 当前实现若仍展示批量捕获添加流程，显式取消，避免串到后续 suite 场景。
    const cancel = captureModal.getByRole('button', { name: '取消', exact: true });
    if (await cancel.count()) {
      await cancel.click();
      await captureModal.waitFor({ state: 'hidden' });
    }
  });

  await scenario('H8 空正文只有明确选择才作为空 Mock 返回', async ({ seed, openMain, host }) => {
    await seed([rule('empty-body', '/api/empty-ui', { responses: [mock('placeholder', '')] })]);
    const main = await openMain();
    const { page: web } = await host();
    const before = await fetchHost(web, '/api/empty-ui', { method: 'POST' });
    await verify('H8 未勾选的空占位方案不拦截', async () => {
      assert.equal(JSON.parse(before.text).real, true);
      assert.equal(
        await responseRow(main, 'placeholder').evaluate((node) => node.classList.contains('is-placeholder')),
        true,
      );
    });
    await ruleRow(main, 'empty-body').locator('[data-lane-add="response"]').click();
    const modal = responseModal(main);
    await modal.waitFor();
    await modal.locator('[data-variant-save]').click();
    await verify('H8 新建空正文未勾选时阻止保存', async () => {
      assert.match(await modal.locator('[data-variant-error]').innerText(), /请填写响应内容.*明确返回空响应/);
      assert.equal((await readRule('empty-body')).responses.length, 1);
    });
    await modal.locator('[data-variant-explicit-empty]').check();
    await modal.locator('[data-variant-save]').click();
    await modal.waitFor({ state: 'hidden' });
    const saved = await waitRule('empty-body', (entry) => entry?.responses.length === 2, '明确空响应未保存');
    const receivedBefore = requests.length;
    const after = await fetchHost(web, '/api/empty-ui', { method: 'POST' });
    await verify('H8 勾选后 bodyMode=replace，命中并返回空响应，不发真实请求', () => {
      assert.equal(saved.responses[1].bodyMode, 'replace');
      assert.equal(saved.responses[1].executionMode, 'mock');
      assert.equal(after.status, 200);
      assert.equal(after.text, '');
      assert.equal(requests.length, receivedBefore);
    });
  });

  await scenario('I7–I12 捕获新建请求改写、条件遮蔽与样本试算', async ({ seed, host, panel }) => {
    await seed([]);
    const { page: web, tabId } = await host();
    const network = await panel(tabId);
    const sample = {
      url: `${origin}/api/sample-new?page=1&access_token=ui-sensitive-query`,
      pageUrl: web.url(),
      auth: 'Bearer ui-sensitive-authorization',
      body: '{"order":{"id":7},"keep":true}',
    };
    await feedSample(network, sample);
    await network.locator(`[data-testid="open-drawer"][title="${sample.url}"]`).click();
    await network.locator('[data-testid="add-rule-menu"]').click();
    await network.locator('.n-dropdown-option-body:visible').first().waitFor();
    await verify('I7 详情添加规则菜单只有请求改写和响应两项', async () =>
      assert.deepEqual(
        (await network.locator('.n-dropdown-option-body:visible').allTextContents()).map((text) => text.trim()),
        ['请求改写', '响应'],
      ),
    );
    await network
      .locator('.n-dropdown-option-body:visible')
      .filter({ hasText: exactText('请求改写') })
      .click();
    const modal = network.locator('.at-rw-capture-modal:visible');
    await modal.waitFor();
    const requestModalOrigin = network.locator('[data-testid="add-rule-menu"]');
    const originalViewport = network.viewportSize();
    for (const appearance of [
      { width: 420, height: 480, skin: 'light' },
      { width: 580, height: 580, skin: 'dark' },
      // 200% 浏览器缩放的等效 CSS 视口：物理 720px 宽屏下只剩约 360 CSS px。
      { width: 360, height: 420, skin: 'light' },
    ]) {
      await worker.evaluate((skin) => chrome.storage.local.set({ ajaxToolsSkin: skin }), appearance.skin);
      await network.setViewportSize({ width: appearance.width, height: appearance.height });
      await network.waitForTimeout(400);
      const geometry = await modal.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const footer = element.querySelector('.n-card__footer')?.getBoundingClientRect();
        const scroll = element.querySelector('.at-rw-capture-scroll');
        return {
          inViewport:
            rect.left >= -1 && rect.top >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
          noHorizontalOverflow: element.scrollWidth <= element.clientWidth + 2,
          footerVisible: !!footer && footer.top >= -1 && footer.bottom <= innerHeight + 1 && footer.height > 0,
          scrollContainer: !!scroll && ['auto', 'scroll'].includes(getComputedStyle(scroll).overflowY),
          bounds: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: innerWidth,
            height: innerHeight,
          },
        };
      });
      await verify(`I7 弹窗布局 ${appearance.skin} ${appearance.width}×${appearance.height}`, async () => {
        assert.equal(geometry.inViewport, true, JSON.stringify(geometry));
        assert.equal(geometry.noHorizontalOverflow, true, JSON.stringify(geometry));
        assert.equal(geometry.footerVisible, true, JSON.stringify(geometry));
        assert.equal(geometry.scrollContainer, true, JSON.stringify(geometry));
      });
    }
    await network.setViewportSize(originalViewport);
    await worker.evaluate(() => chrome.storage.local.set({ ajaxToolsSkin: 'light' }));
    const noReplay = await replayState(network);
    await verify('I8 样本 method/URL/status 与捕获记录一致，目标范围与执行分支常驻', async () => {
      assert.equal(await modal.locator('[data-rw-sample] .at-rule-method').innerText(), 'POST');
      assert.equal(await modal.locator('[data-rw-sample] .at-rw-url').getAttribute('title'), sample.url);
      assert.match(await modal.locator('[data-rw-sample]').innerText(), /201.*application\/json/);
      assert.equal(await modal.locator('[data-rw-capture="scope"]').isVisible(), true);
      assert.equal(await modal.locator('[data-rw-branch-section]').isVisible(), true);
      assert.equal(await modal.locator('[data-rw-match-url] input').isEditable(), true);
    });
    await verify('I11 所有候选条件默认不勾选，敏感值显示掩码而非原文', async () => {
      const candidates = modal.locator('[data-rw-suggestions]');
      assert.ok((await candidates.locator('input[type="checkbox"]').count()) >= 4);
      assert.equal(await candidates.locator('input:checked').count(), 0);
      const text = await candidates.innerText();
      assert.match(text, /access_token.*••••••/i);
      assert.ok(!text.includes(sample.auth));
      assert.ok(!text.includes('ui-sensitive-query'));
      assert.equal(await modal.locator('.at-filter-row').count(), 0);
    });
    await modal
      .locator('.at-rw-suggest-item')
      .filter({ hasText: /query\.page\s*=/ })
      .locator('input')
      .check();
    await modal.locator('[data-rw-input="name"] input').fill('捕获新建方案');
    await modal.locator('[data-rw-toggle="url"]').click();
    await modal.locator('[data-rw-input="url"] input').fill(`${origin}/api/rewritten-sample`);
    await modal.locator('[data-rw-toggle="method"]').click();
    await selectOption(network, modal.locator('[data-rw-input="method"]'), 'PUT');
    await addOperation(modal, 'query', 'page', '2', network);
    await addOperation(modal, 'header', 'x-ui', 'from-trial', network);
    await addOperation(modal, 'header', 'x-remove', '', network, 'remove');
    await addOperation(modal, 'body', 'order.id', '9', network);
    await modal.locator('[data-rw-trial] summary').click();
    await verify('I12 试算明确是计算结果，并展示 method/URL/Header/Body 差异', async () => {
      const trial = modal.locator('[data-rw-trial]');
      const calculated = trial.locator('[data-rw-trial-result]');
      assert.match(await trial.innerText(), /样本试算/);
      assert.match(await calculated.innerText(), /样本计算结果/);
      assert.doesNotMatch(await modal.innerText(), /即将发送/);
      assert.equal(await calculated.locator('.at-rule-method.is-changed').innerText(), 'PUT');
      const url = new URL(await calculated.locator('.at-rw-url').getAttribute('title'));
      assert.equal(url.pathname, '/api/rewritten-sample');
      assert.equal(url.searchParams.get('page'), '2');
      const lines = await calculated.locator('.at-rw-trial-line').allTextContents();
      assert.ok(
        lines.some((text) => /x-ui.*from-trial/.test(text)),
        JSON.stringify(lines),
      );
      assert.ok(
        lines.some((text) => /x-remove/.test(text)),
        JSON.stringify(lines),
      );
      assert.ok(
        lines.some((text) => /order\.id.*7.*9/.test(text)),
        JSON.stringify(lines),
      );
      const authLine = trial
        .locator('[data-rw-trial-original] .at-rw-trial-line')
        .filter({ hasText: /authorization/i });
      assert.match(await authLine.innerText(), /••••/);
      assert.ok(!(await authLine.innerText()).includes(sample.auth));
    });
    await verify('I10/I12 编辑和样本试算不发请求、不增加捕获记录', async () =>
      stable(() => replayState(network), noReplay, '试算触发了网络或捕获重放'),
    );
    await modal.locator('[data-rw-capture-save]').click();
    await modal.waitFor({ state: 'hidden' });
    const list = await poll(
      () => storedRules(worker),
      (groups) => groups[0]?.interfaceList.length === 1,
      '捕获新建规则未保存',
    );
    await verify('I10 保存只写选中的条件与动作，不把全部样本做成条件/响应', () => {
      const created = list[0].interfaceList[0];
      assert.equal(created.matchMethod, 'POST');
      assert.equal(created.matchType, 'regex');
      assert.ok(new RegExp(created.request).test(sample.url));
      assert.ok(new RegExp(created.request).test(`${origin}/api/sample-new?page=99`));
      assert.deepEqual(created.responses, []);
      assert.equal(created.lanes.request.schemes.length, 1);
      const saved = created.lanes.request.schemes[0];
      assert.equal(saved.name, '捕获新建方案');
      assert.deepEqual(
        saved.conditions.map(({ field, key, op, value }) => ({ field, key, op, value })),
        [{ field: 'query', key: 'page', op: 'eq', value: '1' }],
      );
      assert.deepEqual(saved.actions, {
        url: `${origin}/api/rewritten-sample`,
        method: 'PUT',
        query: [{ op: 'set', name: 'page', value: '2' }],
        headers: [
          { op: 'set', name: 'x-ui', value: 'from-trial' },
          { op: 'remove', name: 'x-remove', value: '' },
        ],
        body: { mode: 'fields', fields: [{ op: 'set', path: 'order.id', value: '9' }] },
      });
      assert.ok(!JSON.stringify(created).includes(sample.auth));
      assert.ok(!JSON.stringify(created).includes('ui-sensitive-query'));
    });
    await verify('I10 保存结果提示规则所在分组和配置摘要', async () =>
      assert.match(await network.locator('.un-side-tip').innerText(), /请求改写方案已保存.*UI 回归分组.*项已配置/),
    );
    await verify('I10 请求改写保存关闭后焦点回到打开入口', async () =>
      poll(
        () => requestModalOrigin.evaluate((element) => document.activeElement === element),
        Boolean,
        '关闭后未回到请求改写入口',
      ),
    );
    await verify('I10 保存不自动重放原请求或改写后的请求', async () =>
      stable(() => replayState(network), noReplay, '保存触发了自动重放'),
    );
  });

  await scenario('I8/I9/I10 追加到已有规则，范围只读且保留响应', async ({ seed, host, panel }) => {
    const existing = rule(
      'capture-existing',
      `^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/sample-existing(?:\\?[^#]*)?(?:#.*)?$`,
      {
        matchType: 'regex',
        responses: [mock('existing-mock', '{"keepResponse":true}')],
      },
    );
    await seed([existing]);
    const { page: web, tabId } = await host();
    const network = await panel(tabId);
    const sample = {
      url: `${origin}/api/sample-existing?page=1`,
      pageUrl: web.url(),
      auth: 'Bearer append-sensitive',
      body: '{"order":{"id":7}}',
    };
    await feedSample(network, sample);
    const modal = await openCapturedRequest(network, sample.url);
    const before = await readRule('capture-existing');
    const noReplay = await replayState(network);
    await verify('I8 目标候选保留侧栏顺序并标出已有赢家', async () => {
      assert.deepEqual(
        await modal.locator('[data-rw-target]').evaluateAll((nodes) => nodes.map((node) => node.dataset.rwTarget)),
        ['__new__', 'capture-existing'],
      );
      assert.match(await modal.locator('[data-rw-target="capture-existing"]').innerText(), /会先命中/);
      assert.match(await modal.locator('[data-rw-target="__new__"]').innerText(), /更靠前/);
    });
    await verify('I8 同 URL 已有规则默认追加，不再新建重复父规则', async () => {
      const selected = await modal
        .locator('[data-rw-target="capture-existing"] .n-radio')
        .evaluate(
          (el) =>
            el.classList.contains('n-radio--checked') ||
            el.getAttribute('aria-checked') === 'true' ||
            !!el.querySelector('input:checked'),
        );
      assert.equal(selected, true);
    });
    await modal.locator('[data-rw-target="capture-existing"] .n-radio').click();
    await verify('I9 追加到已有规则标明范围归属，URL 与 method 实际不可编辑', async () => {
      assert.match(await modal.locator('[data-rw-scope-readonly]').innerText(), /属于已有规则.*只读/);
      // 追加模式下不再渲染可编辑的 method / URL 输入，只读展示所选父规则
      assert.equal(await modal.locator('[data-rw-match-url]').count(), 0, '不能只写“只读”提示却仍提供可编辑 URL');
      assert.equal(await modal.locator('[data-rw-match-method]').count(), 0, '已有父规则 method 不应继续可修改');
      const readonlyScope = modal.locator('[data-rw-match-readonly]');
      assert.match(await readonlyScope.innerText(), /POST/, '只读范围应显示所选父规则的方法');
      assert.match(
        await readonlyScope.innerText(),
        new RegExp(before.request.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        '只读范围应显示所选父规则而不是新建草稿',
      );
      // 目标分组也固定为父规则所在分组
      assert.equal(await modal.locator('.at-group-picker-select').count(), 0, '追加时不显示可编辑分组选择器');
      assert.match(await modal.locator('.at-rw-field-readonly').innerText(), /UI 回归分组/);
    });
    await modal.locator('[data-rw-input="name"] input').fill('只追加请求方案');
    await addOperation(modal, 'query', 'ui', 'append', network);
    await verify('I8 样本执行分支常驻并说明由 Mock 返回，不会发送改写请求', async () => {
      assert.match(await modal.locator('[data-rw-branch]').innerText(), /静态 Mock 命中.*改写不会发送/);
      assert.match(
        await modal.locator('[data-rw-warning="mock-shadows-request"]').innerText(),
        /由 Mock 返回.*不会发送/,
      );
    });
    await modal.locator('[data-rw-capture-save]').click();
    await modal.waitFor({ state: 'hidden' });
    const after = await waitRule(
      'capture-existing',
      (entry) => entry?.lanes.request.schemes.length === 1,
      '追加请求方案未保存',
    );
    await verify('I9/I10 只追加请求方案，父范围和全部响应不变，无兜底/新父规则', async () => {
      assert.equal((await storedRules(worker))[0].interfaceList.length, 1);
      for (const field of ['request', 'matchType', 'matchMethod', 'filters', 'filterMode', 'pageUrlFilter']) {
        assert.deepEqual(after[field], before[field], field);
      }
      assert.deepEqual(after.responses, before.responses);
      assert.deepEqual(after.lanes.request.schemes[0].conditions, []);
      assert.deepEqual(after.lanes.request.schemes[0].actions, { query: [{ op: 'set', name: 'ui', value: 'append' }] });
    });
    await verify('I10 追加保存不自动重放（网络与捕获记录均不增加）', async () =>
      stable(() => replayState(network), noReplay, '追加保存触发自动重放'),
    );
  });

  await scenario('I7 详情菜单的响应动作仍进入响应创建入口', async ({ seed, host, panel }) => {
    await seed([]);
    const { page: web, tabId } = await host();
    const network = await panel(tabId);
    const sample = {
      url: `${origin}/api/response-entry`,
      pageUrl: web.url(),
      auth: 'Bearer response-entry',
      body: '{"a":1}',
    };
    await feedSample(network, sample);
    await network.locator('[data-testid="open-drawer"]').click();
    await menu(network, network.locator('[data-testid="add-rule-menu"]'), '响应');
    await verify('I7 “响应”打开捕获响应创建，不误开请求改写或直接保存', async () => {
      await network.locator('.n-modal:visible .at-group-picker').waitFor();
      assert.equal(await network.locator('.at-rw-capture-modal:visible').count(), 0);
      assert.deepEqual((await storedRules(worker))[0].interfaceList, []);
    });
  });

  await scenario('C18 真 Mock 经捕获链路显示 Mock 标记', async ({ seed, host, panel }) => {
    await seed([
      rule('capture-mock', '/api/capture-mock', {
        responses: [mock('capture-mock-response', '{"fromUiMock":true}', { statusCode: '202' })],
      }),
    ]);
    const { page: web, tabId } = await host();
    const network = await panel(tabId);
    const before = requests.length;
    const actual = await fetchHost(web, '/api/capture-mock', { method: 'POST', body: 'ui-request' });
    await verify('C18 页面拿到配置的 Mock，服务器没有收到请求', () => {
      assert.equal(actual.status, 202);
      assert.equal(actual.text, '{"fromUiMock":true}');
      assert.equal(requests.length, before);
    });
    await verify('C18 不喂伪造 Mock 记录，U-Network 真捕获中仍有一条 Mock 徽标', async () => {
      const row = network.locator('[data-testid="open-drawer"]').filter({ hasText: '/capture-mock' });
      await row.waitFor();
      assert.equal(await row.count(), 1);
      assert.match(await row.locator('[data-mock="true"]').innerText(), /Mock/);
      assert.match(await row.locator('xpath=ancestor::tr').innerText(), /202/);
    });
  });

  await scenario('E2/E5 真实失败提示与 DOM 修正保存后清除', async ({ seed, openMain, host, panel }) => {
    await seed([
      rule('failure', '/api/failure-ui', {
        schemes: [
          scheme('failure-scheme', {
            headers: [{ op: 'set', name: 'x-ui-fixed', value: 'yes' }],
            body: { mode: 'fields', fields: [{ op: 'set', path: 'order.id', value: '9' }] },
          }),
        ],
      }),
    ]);
    const { page: web, tabId } = await host();
    const network = await panel(tabId);
    // 触发失败前展开，避免测试为了查看行而持久化折叠状态、意外清掉失败现场。
    const main = await openMain();
    await schemeRow(main, 'failure-scheme').waitFor();
    const original = { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'not a JSON object' };
    const actual = await fetchHost(web, '/api/failure-ui', original);
    await verify('E2 改写计算失败不破坏页面请求，已按原始报文回退', () => {
      const echo = JSON.parse(actual.text);
      assert.equal(echo.real, true);
      assert.equal(echo.body, original.body);
      assert.equal(echo.headers['x-ui-fixed'], undefined, '不能发送只改了一半的 Header');
    });
    await verify('E2 规则行显示执行失败、阶段、回退和具体原因', async () => {
      const badge = ruleRow(main, 'failure').locator('[data-rule-failed]');
      await badge.waitFor();
      assert.match(await badge.innerText(), /执行失败/);
      const tip = await badge.getAttribute('title');
      assert.match(tip, /body-not-json/);
      assert.match(tip, /已回退/);
      assert.match(tip, /请求/);
    });
    await network.locator('[data-testid="rule-failures"]').click();
    await verify('E2 U-Network 捕获失败记录明确标注已回退与原因', async () => {
      const failure = network.locator('[data-rule-failure="failure"]');
      await failure.waitFor();
      assert.match(await failure.innerText(), /已回退/);
      assert.match(await failure.innerText(), /body-not-json/);
    });
    const modal = await openRequest(main, 'failure', 'failure-scheme');
    await modal.locator('[data-rw-toggle="body"]').click();
    await saveRequest(main, 'failure', (entry) => !entry?.lanes.request.schemes[0]?.actions.body);
    await verify('E5 通过 UI 修正并保存，规则行失败提示和后台失败汇总清除', async () => {
      await ruleRow(main, 'failure').locator('[data-rule-failed]').waitFor({ state: 'hidden' });
      await poll(
        () =>
          worker.evaluate(async () =>
            Object.values((await chrome.storage.session.get('ajaxToolsRuleFailures')).ajaxToolsRuleFailures ?? {}),
          ),
        (list) => list.length === 0,
        '保存后失败汇总未清除',
      );
    });
    const fixed = await fetchHost(web, '/api/failure-ui', original);
    await verify('E5 修正后的方案真实生效，不是只清空失败徽标', () => {
      const echo = JSON.parse(fixed.text);
      assert.equal(echo.body, original.body);
      assert.equal(echo.headers['x-ui-fixed'], 'yes');
    });
  });
}

try {
  assert.ok(fs.existsSync(path.join(EXT, 'manifest.json')), `缺少现有扩展产物：${EXT}（本 suite 不自动构建）`);
  assert.ok(fs.existsSync(BROWSER), `找不到指定浏览器：${BROWSER}（不自动 fallback）`);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ajax-request-rewrite-ui-'));
  context = await chromium.launchPersistentContext(profile, {
    executablePath: BROWSER,
    headless: process.env.HEADLESS !== '0',
    args: [
      '--no-first-run',
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--enable-unsafe-extension-debugging',
    ],
  });
  context.setDefaultTimeout(TIMEOUT);
  context.setDefaultNavigationTimeout(15000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname.startsWith('/api/')) {
      apiAttempts.push({ method: request.method(), url: request.url() });
    }
  });
  worker =
    context.serviceWorkers().find((entry) => entry.url().startsWith('chrome-extension://')) ??
    (await context.waitForEvent('serviceworker', {
      predicate: (entry) => entry.url().startsWith('chrome-extension://'),
      timeout: 15000,
    }));
  extensionOrigin = `chrome-extension://${new URL(worker.url()).host}`;
  senderPage = await context.newPage();
  // 先初始化规则队列并做完 A10：只可从已打开的扩展页面读队列；不读写旧夹具。
  await senderPage.goto(`${extensionOrigin}/dnr.html`, { waitUntil: 'domcontentloaded' });
  await senderPage.locator('body').waitFor();
  const initialSnapshot = await senderPage.evaluate(async () =>
    chrome.runtime.sendMessage({ type: 'ajaxTools_rules', version: 1, action: 'read' }),
  );
  if (!initialSnapshot?.snapshot) throw new Error('扩展规则队列不可读');
  await worker.evaluate(async (settings) => {
    await chrome.storage.local.remove('ajaxToolsLegacyNotice');
    await chrome.storage.local.set({
      ...settings,
      ajaxDataList: [
        {
          id: 'legacy-group',
          summaryText: '旧规则',
          headerClass: '',
          collapseActiveKeys: [],
          interfaceList: [
            {
              key: 'legacy-ui',
              open: true,
              matchType: 'normal',
              request: '/api/legacy-ui',
              matchMethod: 'POST',
              language: 'json',
              responseText: '{"legacyShouldNotRun":true}',
              replacementStatusCode: '299',
            },
          ],
        },
      ],
    });
  }, SETTINGS);
  await verify('A10 旧结构规则在页面安装/启动脚本中不被自动迁移', async () => {
    const raw = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
    assert.equal(raw[0]?.interfaceList?.[0]?.lanes, undefined, '扩展启动将旧规则自动升级');
  });
  console.log(`扩展 ${extensionOrigin}；服务 ${origin}；浏览器 ${BROWSER}`);
  await runSuite();
  await verify('整个 suite 没有未捕获的页面异常', () => assert.deepEqual(pageErrors, []));
} catch (error) {
  record('suite 初始化或执行异常', error);
} finally {
  try {
    await context?.close();
  } catch (error) {
    record('浏览器清理', error);
  }
  if (server.listening) {
    try {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    } catch (error) {
      record('本地服务清理', error);
    }
  }
  if (profile) {
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch (error) {
      record('临时 profile 清理', error);
    }
  }
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\n请求改写 UI 回归：${results.length - failed.length}/${results.length} 项通过，${failed.length} 项失败`);
process.exitCode = failed.length || results.length === 0 ? 1 : 0;
