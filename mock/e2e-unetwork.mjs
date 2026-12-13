#!/usr/bin/env node
/**
 * U-Network 分组测试：SSE 会不会混进 HTTP，或者干脆丢失。
 *
 * 做法：真实浏览器 + 真实扩展 + 真实捕获链路。
 *  1. 页面 A（mock 测试页）里分别触发：EventSource、fetch 流式 SSE、POST SSE、自定义事件名 SSE、
 *     500 的 SSE、NDJSON、普通 JSON；
 *  2. 面板页以扩展页形式打开（unetwork.html?tabId=A），并对 chrome.devtools.network 打桩，
 *     把「devtools 会回报的网络记录」按真实 resourceType / 响应头喂给面板；
 *  3. 读面板 DOM：请求到底落在 HTTP 表格还是 SSE 分组，是否有两边都没有的（丢失）。
 *
 * 用法：node mock/e2e-unetwork.mjs
 * 前置：pnpm build
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, '.output/chrome-mv3');
const PORT = Number(process.env.PORT || 5178);
// 末尾斜杠会让 `${BASE}/` 变成 `//`，服务端按目录处理直接 404；统一去掉
const BASE = (process.env.BASE || `http://localhost:${PORT}`).replace(/\/+$/, '');
const BROWSER_BIN = process.env.BROWSER_BIN || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';

const C = {
  dim: '\x1b[2m',
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  bold: '\x1b[1m',
};
const regressionChecks = [];
function check(label, ok, detail = '') {
  regressionChecks.push({ label, ok, detail });
  const color = ok ? C.green : C.red;
  console.log(`${color}${ok ? '✓' : '✗'}${C.reset} ${label}${detail ? `：${detail}` : ''}`);
}

/** 表格操作列现在是下拉：先展开菜单，再选「响应」（等价于旧版 + 按钮的请求捕获动作）。 */
async function pickRowAddRule(panel) {
  const opener = panel.locator('[data-testid="add-rule"]').first();
  await opener.click();
  const option = panel.locator('.n-dropdown-option-body:visible').filter({ hasText: '响应' });
  await option.waitFor();
  await option.click();
  return opener;
}

/** 场景表：id / 触发方式 / 路径 / 预期落点 */
const SCENARIOS = [
  {
    id: 'es-charset',
    title: 'EventSource（text/event-stream; charset=utf-8）',
    transport: 'eventsource',
    url: '/api/sse?case=un-es-charset',
    expect: 'sse',
  },
  {
    id: 'es-plain',
    title: 'EventSource（text/event-stream）',
    transport: 'eventsource',
    url: '/api/sse/plain?case=un-es-plain',
    expect: 'sse',
  },
  {
    id: 'es-upper',
    title: 'EventSource（TEXT/EVENT-STREAM 大写）',
    transport: 'eventsource',
    url: '/api/sse/upper?case=un-es-upper',
    expect: 'sse',
  },
  {
    id: 'es-named',
    title: 'EventSource（自定义事件名 tick）',
    transport: 'eventsource-named',
    url: '/api/sse/named?case=un-es-named',
    expect: 'sse',
  },
  // 同一 URL 连两次：必须分成两组，不能并成一组
  {
    id: 'es-dup',
    title: 'EventSource 同一 URL 连两次',
    transport: 'eventsource',
    url: '/api/sse?case=un-es-dup',
    expect: 'sse',
    repeat: 2,
  },
  {
    id: 'fetch-sse',
    title: 'fetch 流式 SSE（LLM 常见用法）',
    transport: 'fetch-sse',
    url: '/api/sse?case=un-fetch-sse',
    expect: 'sse',
  },
  { id: 'xhr-sse', title: 'XHR 流式 SSE', transport: 'xhr-sse', url: '/api/sse?case=un-xhr-sse', expect: 'sse' },
  {
    id: 'fetch-sse-no-mime',
    title: 'fetch SSE（无 Content-Type，按 Accept 判断）',
    transport: 'fetch-sse-no-mime',
    url: '/api/sse/no-mime?case=un-fetch-sse-no-mime',
    expect: 'sse',
  },
  {
    id: 'xhr-sse-no-mime',
    title: 'XHR SSE（无 Content-Type，按 Accept 判断）',
    transport: 'xhr-sse-no-mime',
    url: '/api/sse/no-mime?case=un-xhr-sse-no-mime',
    expect: 'sse',
  },
  {
    id: 'fetch-sse-post',
    title: 'fetch POST 流式 SSE',
    transport: 'fetch-sse-post',
    url: '/api/sse/post?case=un-fetch-sse-post',
    expect: 'sse',
  },
  {
    id: 'fetch-sse-500',
    title: 'fetch SSE（HTTP 500）',
    transport: 'fetch-sse',
    url: '/api/sse/error?case=un-fetch-sse-500',
    expect: 'sse',
  },
  {
    id: 'fetch-ndjson',
    title: 'fetch NDJSON 流',
    transport: 'fetch-stream',
    url: '/api/ndjson?case=un-fetch-ndjson',
    expect: 'http',
  },
  {
    id: 'fetch-json-sse-shaped',
    title: 'JSON 正文包含 SSE 样式文本',
    transport: 'fetch-json',
    url: '/api/json/sse-shaped?case=un-fetch-json-sse-shaped',
    expect: 'http',
  },
  // 这两个不喂 devtools 记录：验证「仅靠页面捕获」也能在 HTTP 表格里出行（面板不在 DevTools 时的路径）
  {
    id: 'fetch-json',
    title: 'fetch 普通 JSON（不喂 devtools）',
    transport: 'fetch-json',
    url: '/api/json/simple?case=un-fetch-json',
    expect: 'http',
    noDevtools: true,
  },
  {
    id: 'xhr-json',
    title: 'XHR 普通 JSON（不喂 devtools）',
    transport: 'xhr-json',
    url: '/api/json/simple?case=un-xhr-json',
    expect: 'http',
    noDevtools: true,
  },
];

/* ------------------------------------------------------------------ 基础设施 */

async function ping(base) {
  try {
    const res = await fetch(`${base}/__ping`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await ping(BASE)) return null;
  const child = spawn(process.execPath, [path.join(ROOT, 'mock/server.mjs')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 150));
    if (await ping(BASE)) return child;
  }
  child.kill();
  throw new Error('mock 服务启动失败');
}

async function launch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'un-e2e-'));
  const context = await chromium.launchPersistentContext(dir, {
    executablePath: BROWSER_BIN,
    headless: process.env.HEADLESS !== '0',
    args: [
      '--no-first-run',
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      '--enable-unsafe-extension-debugging',
    ],
  });
  return { context, dir };
}

async function waitWorker(context, timeout = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const workers = context.serviceWorkers();
    if (workers.length) return workers[0];
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/* ------------------------------------------------------------------ 页面侧触发 */

/** 在测试页里跑一个场景，返回实际拿到的字节数（仅用于证明请求真的发生） */
async function runScenario(page, scenario) {
  return page.evaluate(
    async ({ transport, url }) => {
      const full = location.origin + url;

      if (transport.startsWith('eventsource')) {
        return new Promise((resolve) => {
          const messages = [];
          const es = new EventSource(full);
          es.onmessage = (e) => messages.push(e.data);
          if (transport === 'eventsource-named') {
            es.addEventListener('tick', (e) => messages.push(`tick:${e.data}`));
          }
          es.onerror = () => {};
          // 重复 close 的异常无需处理
          setTimeout(() => {
            try {
              es.close();
            } catch {
              /* 已关闭 */
            }
            resolve({ bytes: messages.join('').length, messages: messages.length });
          }, 2200);
        });
      }

      if (transport.startsWith('fetch-sse') || transport === 'fetch-stream') {
        const init =
          transport === 'fetch-sse-post'
            ? {
                method: 'POST',
                headers: { 'content-type': 'application/json', Accept: 'text/event-stream' },
                body: JSON.stringify({ prompt: 'hi' }),
              }
            : transport.endsWith('no-mime')
              ? { headers: { Accept: 'text/event-stream' } }
              : {};
        const res = await fetch(full, init);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let text = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
        return { bytes: text.length, status: res.status, ct: res.headers.get('content-type') };
      }

      if (transport === 'xhr-json') {
        return new Promise((resolve) => {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', full);
          xhr.onload = () => resolve({ bytes: xhr.responseText.length, status: xhr.status });
          xhr.send();
        });
      }

      if (transport.startsWith('xhr-sse')) {
        return new Promise((resolve) => {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', full);
          xhr.setRequestHeader('Accept', 'text/event-stream');
          xhr.onload = () =>
            resolve({
              bytes: xhr.responseText.length,
              status: xhr.status,
              ct: xhr.getResponseHeader('content-type') ?? '',
            });
          xhr.onerror = () => resolve({ bytes: 0, status: xhr.status, error: 'XHR error' });
          xhr.send();
        });
      }

      const res = await fetch(full);
      const text = await res.text();
      return { bytes: text.length, status: res.status, ct: res.headers.get('content-type') };
    },
    { transport: scenario.transport, url: scenario.url },
  );
}

/* ------------------------------------------------------------------ 面板 */

const STUB = `
  window.__UN_LISTENERS__ = [];
  window.__UN_STUB_ERROR__ = '';
  const stub = {
    // 真实 DevTools 面板里只有 inspectedWindow.tabId 这一个 tab，测试按同样方式打桩
    inspectedWindow: { tabId: Number(new URL(location.href).searchParams.get('tabId')) },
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
  // 必须同时挂到 chrome 与 globalThis.browser，且 enumerable:true ——
  // 面板用的是 wxt 导出的 browser（Chrome 下是 browser 包装对象），
  // 不可枚举的属性会被包装层跳过，导致面板永远拿不到 devtools.network。
  for (const target of [globalThis.chrome, globalThis.browser]) {
    if (!target) continue;
    try {
      Object.defineProperty(target, 'devtools', {
        configurable: true, enumerable: true, writable: true, value: stub,
      });
    } catch (e) { window.__UN_STUB_ERROR__ += String(e) + ';'; }
  }
`;

async function openPanel(context, extensionId, tabId) {
  const page = await context.newPage();
  await page.addInitScript(STUB);
  await page.goto(`chrome-extension://${extensionId}/unetwork.html?tabId=${tabId}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ajax-tools-devtools-action-bar', { timeout: 10000 });
  // 打开录制：attachListener + setCapture(true)
  await page.click('.ajax-tools-devtools-action-bar button');
  await page.waitForTimeout(400);
  return page;
}

/** 把「devtools 会回报的记录」喂给面板（含真实 resourceType 与响应头） */
async function feedRecords(panel, records) {
  return panel.evaluate((list) => {
    const listeners = window.__UN_LISTENERS__ ?? [];
    for (const item of list) {
      const record = {
        _resourceType: item.resourceType,
        request: {
          url: item.url,
          method: item.method,
          headers: Object.entries(item.requestHeaders ?? {}).map(([name, value]) => ({ name, value })),
          queryString: [],
        },
        response: { status: item.status, headers: [{ name: 'content-type', value: item.contentType }] },
      };
      if (item.retryBody) {
        window.__RETRY_CONTENT_CALLS = 0;
        record.getContent = (callback) => {
          window.__RETRY_CONTENT_CALLS += 1;
          if (window.__RETRY_CONTENT_CALLS > 2) {
            callback(item.retryBody, item.encoding);
          }
        };
      } else if (typeof item.body === 'string') {
        record.getContent = (callback) => callback(item.body, item.encoding);
      }
      listeners.forEach((fn) => fn(record));
    }
    return { listeners: listeners.length, fed: list.length };
  }, records);
}

async function readPanel(panel) {
  // HTTP tab（默认激活）
  await panel.click('.n-tabs-tab >> nth=0');
  await panel.waitForTimeout(200);
  const http = await panel.evaluate(() => {
    const rows = [...document.querySelectorAll('.n-data-table-tbody tr')];
    return rows.map((tr) => {
      const withTitle = tr.querySelector('[title]');
      return withTitle?.getAttribute('title') ?? tr.innerText.replace(/\s+/g, ' ').trim();
    });
  });
  const httpCount = await panel.evaluate(
    () => document.querySelector('.un-filter-count')?.innerText?.replace(/\s+/g, ' ').trim() ?? '',
  );
  // 图表卡片里的耗时（webRequest 提供给，devtools 记录这边故意不给 time）
  const chartValues = await panel.evaluate(() =>
    [...document.querySelectorAll('.un-card-value')].map((el) => el.textContent?.trim() ?? ''),
  );

  // SSE tab（第三个）
  await panel.click('.n-tabs-tab >> nth=2');
  await panel.waitForTimeout(200);
  const sse = await panel.evaluate(() => {
    const pane = [...document.querySelectorAll('.un-tabs > .n-tab-pane')].find(
      (element) => element.getClientRects().length > 0,
    );
    const urls = [...pane.querySelectorAll('.un-group-url')].map((el) => el.getAttribute('title') ?? el.textContent);
    // 每个分组头里的「N events」，用来确认不是空分组
    const groups = [...pane.querySelectorAll('.n-collapse-item')].map((item) => ({
      url: item.querySelector('.un-group-url')?.getAttribute('title') ?? '',
      badge: item.querySelector('.un-group-badge')?.textContent?.trim() ?? '',
    }));
    const meta = pane.querySelector('.un-stream-meta')?.innerText ?? '';
    const empty = !!pane.querySelector('.un-stream-empty');
    return { urls, groups, meta, empty };
  });

  await panel.click('.n-tabs-tab >> nth=0');
  return { http, httpCount, chartValues, sse };
}

/* ------------------------------------------------------------------ 主流程 */

async function main() {
  if (!fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) throw new Error('请先 pnpm build');
  const serverChild = await ensureServer();
  const { context, dir } = await launch();
  const worker = await waitWorker(context);
  if (!worker) throw new Error('扩展未加载');
  const extensionId = new URL(worker.url()).host;

  // 页面 A：mock 测试页
  const appPage = await context.newPage();
  await appPage.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await appPage.waitForFunction(() => window.__ajaxToolsPageScript === true, null, { timeout: 10000 });

  const tabId = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      try {
        const full = await chrome.tabs.get(tab.id);
        if ((full.url ?? '').includes('localhost')) return full.id;
      } catch {
        /* ignore */
      }
    }
    return undefined;
  });
  if (!tabId) throw new Error('拿不到测试页 tabId');
  console.log(`${C.dim}测试页 tabId=${tabId} · 扩展 ${extensionId}${C.reset}`);

  // 记录页面 A 的真实请求元信息（就是 devtools 会看到的那份数据）
  const observed = new Map();
  appPage.on('requestfinished', async (request) => {
    const url = request.url();
    if (!url.includes(`localhost:${PORT}`)) return;
    const response = await request.response();
    const headers = response ? await response.allHeaders() : {};
    const requestHeaders = await request.allHeaders();
    observed.set(url, {
      resourceType: request.resourceType(),
      method: request.method(),
      status: response?.status() ?? 0,
      contentType: headers['content-type'] ?? '',
      requestHeaders,
    });
  });

  const panel = await openPanel(context, extensionId, tabId);
  const stubError = await panel.evaluate(() => window.__UN_STUB_ERROR__);

  // 逐个场景触发（串行，避免捕获事件互相干扰）；repeat 表示同一 URL 连多条连接
  const outcomes = [];
  const records = [];
  let fed = { listeners: 0, fed: 0 };
  for (const scenario of SCENARIOS) {
    let result;
    for (let i = 0; i < (scenario.repeat ?? 1); i += 1) {
      result = await runScenario(appPage, scenario);
      await appPage.waitForTimeout(350);
    }
    outcomes.push({ scenario, result });

    // 真实浏览器里 devtools.onRequestFinished 是「响应结束即回调」，
    // 这里也紧跟着喂，别等全部跑完再喂 —— 否则时间戳和请求差了十几秒，多源就合并不上了
    if (scenario.noDevtools) continue;
    const url = BASE + scenario.url;
    const info = observed.get(url) ?? {};
    const record = {
      url,
      resourceType:
        info.resourceType ??
        (scenario.transport.startsWith('eventsource')
          ? 'eventsource'
          : scenario.transport.startsWith('xhr')
            ? 'xmlhttprequest'
            : 'fetch'),
      method: info.method ?? 'GET',
      status: info.status ?? result.status ?? 200,
      contentType: info.contentType ?? result.ct ?? '',
      requestHeaders: info.requestHeaders ?? {},
    };
    records.push(record);
    const fedOnce = await feedRecords(panel, [record]);
    fed = { listeners: fedOnce.listeners, fed: fed.fed + fedOnce.fed };
  }
  await panel.waitForTimeout(600);

  const { http, httpCount, chartValues, sse } = await readPanel(panel);
  const avgMs = Number((chartValues.find((v) => /ms|毫秒/i.test(v)) ?? '').replace(/[^\d.]/g, '')) || 0;

  // 折叠状态必须在 SSE / WebSocket 标签切换后保留，且折叠后仍可重新展开。
  await panel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();
  // 同一连接在多个标签页里可能各有一份隐藏节点；折叠断言只认当前可见的那一份。
  // 首组初始可能是展开的（历史状态），因此按目标状态点击，而不是假设点一次就折叠。
  const sseItem = () => panel.locator('.n-collapse-item:has(.un-group-url[title*="un-es-charset"]):visible').first();
  const isSseExpanded = () => sseItem().evaluate((node) => node.classList.contains('n-collapse-item--active'));
  async function setSseExpanded(want) {
    await sseItem().waitFor({ state: 'visible' });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if ((await isSseExpanded()) === want) return;
      await sseItem().locator('.n-collapse-item__header').click();
      await panel.waitForTimeout(250);
    }
  }
  await setSseExpanded(false);
  check('SSE 分组可折叠', (await isSseExpanded()) === false);
  await panel.locator('.n-tabs-tab').filter({ hasText: 'WebSocket' }).first().click();
  await panel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();
  check('SSE / WebSocket 标签切换后折叠状态保留', (await isSseExpanded()) === false);
  await setSseExpanded(true);
  check('切换标签后仍可重新展开 SSE 分组', (await isSseExpanded()) === true);

  /* ---------------- 判定 ---------------- */
  const inHttp = (url) => http.includes(url);
  const inSse = (url) => sse.urls.includes(url);
  /** 该 URL 的所有 SSE 分组（同一 URL 多连接时会有多个） */
  const groupsOf = (url) => sse.groups.filter((group) => group.url === url);
  const eventsOf = (group) => {
    const match = /(\d+)/.exec(group?.badge ?? '');
    return match ? Number(match[1]) : 0;
  };

  const rows = [];
  for (const { scenario, result } of outcomes) {
    const url = BASE + scenario.url;
    const hitHttp = inHttp(url);
    const groups = inSse(url) ? groupsOf(url) : [];
    const events = groups.reduce((sum, g) => sum + eventsOf(g), 0);
    const hitSse = groups.length > 0;
    let verdict;
    if (scenario.expect === 'sse') {
      if (hitSse && hitHttp) {
        verdict = { state: 'fail', detail: 'SSE 混进了 HTTP 表格（重复）' };
      } else if (!hitSse && hitHttp) {
        verdict = { state: 'fail', detail: 'SSE 被当成 HTTP（混入）' };
      } else if (!hitSse) {
        verdict = { state: 'fail', detail: 'SSE 丢失：两个表格都没有' };
      } else if (events === 0) {
        verdict = { state: 'fail', detail: 'SSE 分组是空的（帧没抓到）' };
      } else if (scenario.repeat && groups.length !== scenario.repeat) {
        verdict = {
          state: 'fail',
          detail: `同一 URL 连了 ${scenario.repeat} 次，却只有 ${groups.length} 个分组（被合并）`,
        };
      } else if (scenario.repeat && events < scenario.repeat * 3) {
        verdict = { state: 'fail', detail: `分组数对但帧数只有 ${events}，疑似串到别的分组` };
      } else {
        const suffix = groups.length > 1 ? `，${groups.length} 个连接各自成组` : '';
        verdict = { state: 'pass', detail: `只在 SSE 分组（${events} 帧${suffix}）` };
      }
      // 页面自己读到的字节数：证明 clone 捕获没有破坏页面的流
      if (verdict.state === 'pass' && !(result.bytes > 0)) {
        verdict = { state: 'fail', detail: '页面侧没收到流数据（捕获把 body 截走了）' };
      }
    } else {
      const occurrences = http.filter((text) => text.includes(url)).length;
      if (occurrences > 1) {
        verdict = { state: 'fail', detail: `同一请求出现 ${occurrences} 行（两源未合并）` };
      } else if (hitSse) {
        verdict = { state: 'fail', detail: 'HTTP 请求只出现在 SSE 分组' };
      } else if (!hitHttp) {
        verdict = { state: 'fail', detail: 'HTTP 请求丢失' };
      } else if (scenario.noDevtools && avgMs <= 0) {
        verdict = { state: 'fail', detail: '行出现了但没有耗时（webRequest 元数据没到）' };
      } else {
        verdict = {
          state: 'pass',
          detail: scenario.noDevtools
            ? `仅靠捕获 + webRequest 出行（均耗时 ${avgMs}ms）`
            : '只在 HTTP 表格（多源已合并为 1 行）',
        };
      }
    }
    rows.push({ ...scenario, url, hitHttp, hitSse, groups: groups.length, events, bytes: result.bytes, verdict });
  }

  /* ---------------- 设置与降级（放到主判定之后，清空面板不会影响上面的结果） ---------------- */
  await panel.locator('.n-tabs-tab').filter({ hasText: 'HTTP' }).first().click();
  const setSetting = async (key, value) => {
    await worker.evaluate(
      async ([k, v]) => {
        await chrome.storage.local.set({ [k]: v });
      },
      [key, value],
    );
    await panel.waitForTimeout(350);
  };
  const clearButton = panel.locator('.ajax-tools-devtools-action-bar button').nth(1);
  const rowsFor = (marker) =>
    panel.evaluate(
      (m) =>
        [...document.querySelectorAll('.n-data-table-tbody tr')]
          .map((tr) => tr.querySelector('[title]')?.getAttribute('title') ?? '')
          .filter((url) => url.includes(m)).length,
      marker,
    );
  const settingsChecks = [];
  // 本段用文案定位控件：固定中文界面，避免受浏览器语言影响
  await setSetting('ajaxToolsLocale', 'zh');

  // 1) 关掉 webRequest 观察：行仍要出现（页面捕获在），但没有耗时，徽标也不再显示 webRequest
  await setSetting('unetworkMetaSource', 'capture');
  await clearButton.click();
  await panel.waitForTimeout(200);
  await appPage.evaluate(() => fetch('/api/json/simple?case=un-degrade'));
  await panel.waitForTimeout(900);
  const degrade = await panel.evaluate(() => ({
    badge: document.querySelector('.un-cap-badge')?.textContent?.trim() ?? '',
    values: [...document.querySelectorAll('.un-card-value')].map((el) => el.textContent?.trim() ?? ''),
  }));
  const degradeRows = await rowsFor('un-degrade');
  const degradeMs = Number((degrade.values.find((v) => /ms|毫秒/i.test(v)) ?? '').replace(/[^\d.]/g, '')) || 0;
  settingsChecks.push({
    id: 'degrade-capture-only',
    ok: degradeRows === 1 && !degrade.badge.includes('webRequest') && degradeMs === 0,
    detail: `行 ${degradeRows} · 徽标「${degrade.badge}」· 耗时 ${degradeMs}ms`,
  });
  await setSetting('unetworkMetaSource', 'auto');

  // 2) 合并时间窗：同一请求的 devtools 记录在 1s 后才喂进来
  //    0.5s 窗口 → 不合并（2 行）；1.5s 窗口 → 合并（1 行）
  const windowProbe = async (marker, size) => {
    await setSetting('unetworkMergeWindow', size);
    await clearButton.click();
    await panel.waitForTimeout(200);
    await appPage.evaluate((m) => fetch(`/api/json/simple?case=${m}`), marker);
    await panel.waitForTimeout(1000);
    await feedRecords(panel, [
      {
        url: `${BASE}/api/json/simple?case=${marker}`,
        resourceType: 'fetch',
        method: 'GET',
        status: 200,
        contentType: 'application/json',
      },
    ]);
    await panel.waitForTimeout(450);
    return rowsFor(marker);
  };
  const narrowRows = await windowProbe('un-window-narrow', 500);
  const wideRows = await windowProbe('un-window-wide', 1500);
  settingsChecks.push({
    id: 'merge-window-0.5s',
    ok: narrowRows === 2,
    detail: `0.5s 窗口 → ${narrowRows} 行（期望 2：超出窗口不合并）`,
  });
  settingsChecks.push({
    id: 'merge-window-1.5s',
    ok: wideRows === 1,
    detail: `1.5s 窗口 → ${wideRows} 行（期望 1：窗口内合并）`,
  });
  await setSetting('unetworkMergeWindow', 1500);

  console.log(`\n${C.bold}U-Network 分组结果${C.reset}`);
  console.log(
    `${C.dim}面板 HTTP 行 ${http.length} 条（${httpCount}） · SSE 分组 ${sse.urls.length} 个 · 喂入 devtools 记录 ${fed.fed} 条（监听器 ${fed.listeners} 个）${C.reset}\n`,
  );
  for (const row of rows) {
    const color = row.verdict.state === 'pass' ? C.green : C.red;
    const mark = row.verdict.state === 'pass' ? '✓' : '✗';
    const flags = `${row.hitHttp ? 'HTTP' : '----'} ${row.hitSse ? 'SSE' : '---'}`;
    console.log(`${color}${mark}${C.reset} ${row.id.padEnd(16)} ${C.dim}${flags}${C.reset}  ${row.title}`);
    if (row.verdict.state !== 'pass') {
      console.log(`   ${color}↳ ${row.verdict.detail}${C.reset}`);
    }
  }

  // 3) 侧栏按钮：在 U-Network 里直接打开被检查页右侧的规则面板
  await panel.locator('[data-testid="open-side-panel"]').click();
  await panel.waitForTimeout(600);
  const sideState = await appPage.evaluate(() => {
    const el = document.querySelector('.ajax-interceptor-container');
    return { hasContainer: !!el, transform: el ? getComputedStyle(el).transform : '' };
  });
  const sideTip = await panel.evaluate(() => document.querySelector('.un-side-tip')?.textContent?.trim() ?? '');
  const panelContext = await worker.evaluate(async (url) => {
    const tabId = (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id;
    const contexts = (await chrome.storage.session.get('ajaxToolsPanelContext')).ajaxToolsPanelContext;
    return tabId === undefined ? undefined : contexts?.[String(tabId)]?.visible;
  }, appPage.url());
  const matrix = /matrix\(([^)]+)\)/.exec(sideState.transform);
  const tx = matrix ? Number(matrix[1].split(',')[4]) : sideState.transform === 'none' ? 0 : Number.NaN;
  settingsChecks.push({
    id: 'open-side-panel',
    ok: sideState.hasContainer && tx === 0 && panelContext === true && !!sideTip && !/失败|Failed/.test(sideTip),
    detail: `容器 ${sideState.hasContainer ? '有' : '无'} · translateX ${tx} · tab context ${panelContext} · 提示「${sideTip}」`,
  });

  /** 等容器动画落定：transform 有 0.28s 过渡，固定 sleep 会在中途读到 370 这种中间值 */
  const waitTx = async (page, predicate, timeout = 4000) => {
    const start = Date.now();
    let value = NaN;
    while (Date.now() - start < timeout) {
      value = await page.evaluate(() => {
        const el = document.querySelector('.ajax-interceptor-container');
        if (!el) return NaN;
        const m = /matrix(([^)]+))/.exec(getComputedStyle(el).transform);
        return m ? Number(m[1].split(',')[4]) : getComputedStyle(el).transform === 'none' ? 0 : NaN;
      });
      if (predicate(value)) return value;
      await page.waitForTimeout(120);
    }
    return value;
  };

  // 4) 独立打开（没有 chrome.devtools 的上下文）：必须回退 URL 的 ?tabId=，不能抛异常
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: false }), tabId);
  await appPage.waitForTimeout(500);
  const hiddenTx = await waitTx(appPage, (v) => v !== 0);
  const standalone = await context.newPage();
  const standaloneErrors = [];
  standalone.on('pageerror', (e) => standaloneErrors.push(String(e).split('\n')[0]));
  await standalone.goto(`chrome-extension://${extensionId}/unetwork.html?tabId=${tabId}`, {
    waitUntil: 'domcontentloaded',
  });
  await standalone.waitForSelector('.ajax-tools-devtools-action-bar', { timeout: 10000 });
  const standaloneDevtoolsApi = await standalone.evaluate(() => typeof chrome.devtools);
  await standalone.locator('[data-testid="open-side-panel"]').click();
  await standalone.waitForTimeout(700);
  await waitTx(appPage, (v) => v === 0);
  const standaloneTip = await standalone.evaluate(
    () => document.querySelector('.un-side-tip')?.textContent?.trim() ?? '',
  );
  const reopenedTx = await appPage.evaluate(() => {
    const el = document.querySelector('.ajax-interceptor-container');
    const m = el ? /matrix\(([^)]+)\)/.exec(getComputedStyle(el).transform) : null;
    return el ? (m ? Number(m[1].split(',')[4]) : getComputedStyle(el).transform === 'none' ? 0 : NaN) : NaN;
  });
  settingsChecks.push({
    id: 'side-panel-standalone',
    ok:
      standaloneDevtoolsApi === 'undefined' &&
      standaloneErrors.length === 0 &&
      hiddenTx !== 0 &&
      reopenedTx === 0 &&
      !!standaloneTip &&
      !/失败|Failed|找不到|No inspected/.test(standaloneTip),
    detail:
      `chrome.devtools=${standaloneDevtoolsApi} · 收起后 tx ${hiddenTx} → 再打开 tx ${reopenedTx} · 提示「${standaloneTip}」` +
      (standaloneErrors.length ? ` · 异常 ${standaloneErrors[0]}` : ''),
  });
  await standalone.close();

  // 5) 可见性持久化：打开后刷新仍展开，关闭后刷新保持收起
  await appPage.reload({ waitUntil: 'domcontentloaded' });
  await appPage.waitForSelector('.ajax-interceptor-container', { timeout: 10000 });
  await appPage.waitForTimeout(600);
  const txAfterReloadOpen = await waitTx(appPage, (v) => v === 0);
  settingsChecks.push({
    id: 'side-panel-persist-open',
    ok: txAfterReloadOpen === 0,
    detail: `打开侧栏后刷新：translateX ${txAfterReloadOpen}（期望 0，仍展开）`,
  });

  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: false }), tabId);
  await appPage.waitForTimeout(400);
  await appPage.reload({ waitUntil: 'domcontentloaded' });
  await appPage.waitForSelector('.ajax-interceptor-container', { timeout: 10000 });
  await appPage.waitForTimeout(600);
  const txAfterReloadClosed = await waitTx(appPage, (v) => v !== 0);
  settingsChecks.push({
    id: 'side-panel-persist-closed',
    ok: txAfterReloadClosed !== 0,
    detail: `关闭侧栏后刷新：translateX ${txAfterReloadClosed}（期望非 0，保持收起）`,
  });

  // 6) 列表里的复制按钮（⧉）：侧栏收起状态下加规则，也要把侧栏亮出来
  //    Name 列也用同一个 class（点击是打开抽屉），这里必须按 Action 列的 title 定位
  await panel.locator('.n-tabs-tab').filter({ hasText: 'HTTP' }).first().click();
  await clearButton.click();
  const copiedRaw = ' { "copied": true }\n';
  const copyUrl = `${BASE}/api/json/simple?case=captured-foundation`;
  await feedRecords(panel, [
    {
      url: copyUrl,
      resourceType: 'fetch',
      method: 'POST',
      status: 404,
      contentType: 'application/json',
      body: copiedRaw,
    },
  ]);
  const captureOpener = await pickRowAddRule(panel);
  await panel.waitForTimeout(700);
  // 单条添加现在一律先弹「目标分组」选择器（已有分组下拉 + 新建分组），必须先确认
  const pickerReady = await panel.locator('.n-modal .at-group-picker').count();
  const pickerOptions = await panel.locator('.n-modal .at-group-picker-select').count();
  const pageContextUnknown = await panel.locator('.n-modal .at-captured-page-unknown').count();
  const captureConfirm = panel.locator('.n-modal .n-card__footer button').last();
  await panel.locator('.n-modal .n-card__footer button').first().click();
  await panel.locator('.n-modal').waitFor({ state: 'hidden' });
  settingsChecks.push({
    id: 'capture-modal-focus-return',
    ok: await captureOpener.evaluate((element) => document.activeElement === element),
    detail: `关闭捕获添加弹窗后焦点回到触发按钮：${await captureOpener.evaluate((element) => document.activeElement === element)}`,
  });
  await pickRowAddRule(panel);
  await panel.locator('.n-modal .n-card__footer button').last().waitFor({ state: 'visible' });
  await panel.waitForTimeout(700);
  const refreshedPickerReady = await panel.locator('.n-modal .at-group-picker').count();
  const refreshedCaptureConfirm = panel.locator('.n-modal .n-card__footer button').last();
  const refreshedConfirmDisabled = await refreshedCaptureConfirm.isDisabled();
  const captureConfirmState = pickerReady
    ? await captureConfirm.evaluate((button) => ({
        disabled: button.disabled,
        text: button.innerText,
        dialogs: [...document.querySelectorAll('.n-modal')].map((modal) => modal.textContent?.trim().slice(0, 260)),
      }))
    : { disabled: true, text: '', dialogs: [] };
  if (refreshedPickerReady && !refreshedConfirmDisabled) {
    await refreshedCaptureConfirm.click();
  }
  await panel.waitForTimeout(300);
  const txAfterCopy = await waitTx(appPage, (v) => v === 0);
  settingsChecks.push({
    id: 'copy-opens-side-panel',
    ok:
      txAfterCopy === 0 &&
      pickerReady > 0 &&
      refreshedPickerReady > 0 &&
      pickerOptions > 0 &&
      pageContextUnknown > 0 &&
      !captureConfirmState.disabled &&
      !refreshedConfirmDisabled,
    detail: `收起状态下点复制：translateX ${txAfterCopy}（期望 0，自动展开） · 历史记录页上下文未知提示 ${pageContextUnknown} · ${JSON.stringify(captureConfirmState)}`,
  });
  const storedCopy = await worker.evaluate(async (sourceUrl) => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return (ajaxDataList ?? []).flatMap((group) => group.interfaceList).find((rule) => rule.sourceUrl === sourceUrl);
  }, copyUrl);
  const replay = await appPage.evaluate(async (url) => {
    const post = await fetch(url, { method: 'POST' });
    const get = await fetch(url);
    return { postStatus: post.status, postBody: await post.text(), getStatus: get.status, getBody: await get.text() };
  }, copyUrl);
  settingsChecks.push({
    id: 'capture-raw-method-status',
    ok:
      storedCopy?.matchType === 'regex' &&
      storedCopy?.matchMethod === 'POST' &&
      storedCopy?.responses?.[0]?.responseText === copiedRaw &&
      storedCopy?.responses?.[0]?.statusCode === '404' &&
      replay.postStatus === 404 &&
      replay.postBody === copiedRaw &&
      replay.getStatus === 200 &&
      replay.getBody.includes('real-server'),
    detail: `POST status ${replay.postStatus} · raw ${replay.postBody === copiedRaw} · GET status ${replay.getStatus}`,
  });

  await clearButton.click();
  await feedRecords(panel, [
    {
      url: copyUrl,
      resourceType: 'fetch',
      method: 'POST',
      status: 404,
      contentType: 'application/json',
      body: '{"different":true}',
    },
  ]);
  await pickRowAddRule(panel);
  const blockedStatus = panel.locator('.at-captured-footer-blocked');
  const unresolvedItem = panel.locator('[data-capture-unresolved]').first();
  const blockedMessage = await blockedStatus.innerText();
  await blockedStatus.getByRole('button').click();
  const focusedProblem = await unresolvedItem.evaluate((element) => document.activeElement === element);
  settingsChecks.push({
    id: 'capture-unresolved-submit-guidance',
    ok:
      /需要处理|need attention/.test(blockedMessage) &&
      (await panel.locator('.n-modal .n-card__footer button').last().isDisabled()) &&
      focusedProblem,
    detail: `禁用提交旁提示处理数量，跳转后焦点落在待处理记录。${blockedMessage} · 焦点 ${focusedProblem}`,
  });
  await panel.locator('.n-modal .n-card__footer .n-button').first().click();
  await panel.locator('.n-modal').waitFor({ state: 'hidden' });

  // 7) 扩展图标入口：background 的 action.onClicked 就是「service worker 向当前 tab 发 iframeToggle」，
  //    这里打不到工具栏图标，但可以验证同一条链路（worker 侧 sendMessage）确实能开合侧栏
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: false }), tabId);
  await appPage.waitForTimeout(400);
  const txBeforeIcon = await waitTx(appPage, (v) => v !== 0);
  await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
  const txAfterIcon = await waitTx(appPage, (v) => v === 0);
  settingsChecks.push({
    id: 'icon-opens-side-panel',
    ok: txBeforeIcon !== 0 && txAfterIcon === 0,
    detail: `service worker 发消息：translateX ${txBeforeIcon} → ${txAfterIcon}（期望 非0 → 0）`,
  });

  // 8) 批量添加：勾选两行 → 批量添加（可选目标分组）→ 规则落到分组里
  const totalRules = async () =>
    worker.evaluate(async () => {
      const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
      return (ajaxDataList ?? []).reduce((n, g) => n + (g.interfaceList?.length ?? 0), 0);
    });
  const beforeBatch = await totalRules();
  await clearButton.click();
  await feedRecords(panel, [
    {
      url: `${BASE}/api/json/array?case=batch-foundation-one`,
      resourceType: 'fetch',
      method: 'GET',
      status: 200,
      contentType: 'application/json',
      body: '[1,2]',
    },
    {
      url: `${BASE}/api/json/nested?case=batch-foundation-two`,
      resourceType: 'fetch',
      method: 'GET',
      status: 200,
      contentType: 'application/json',
      body: '{"nested":true}',
    },
  ]);
  await panel.waitForTimeout(200);
  const boxes = panel.locator('.n-data-table-tbody .n-checkbox');
  const boxCount = await boxes.count();
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await panel.waitForTimeout(300);
  // 用 testid 定位：按钮文案随语言变化，按中文/英文正则都不可靠
  const batchBtn = panel.locator('[data-testid="batch"]');
  const batchBtnText = await batchBtn.innerText();
  await batchBtn.click();
  await panel.waitForTimeout(500);
  // 弹窗标题是「把选中的请求批量加为规则」，别按按钮文案匹配
  const batchTitleReady = await panel.locator('.n-card-header__main', { hasText: /批量/ }).count();
  const groupSelectOptions = await panel.locator('.un-batch-row .n-base-selection').count();
  // 目标分组选「新建分组」，验证新建分支
  await panel.locator('.un-batch-row .n-base-selection').first().click();
  await panel.waitForTimeout(300);
  await panel
    .locator('.n-base-select-option', { hasText: /新建分组|New group/ })
    .first()
    .click();
  await panel.waitForTimeout(200);
  const batchConfirm = panel.locator('.n-modal .n-card__footer button').last();
  const batchConfirmState = await batchConfirm.evaluate((button) => ({
    disabled: button.disabled,
    text: button.innerText,
    alerts: [...document.querySelectorAll('.n-alert')].map((alert) => alert.textContent?.trim()),
    dialogs: [...document.querySelectorAll('.n-modal')].map((modal) => modal.textContent?.trim().slice(0, 160)),
  }));
  if (!batchConfirmState.disabled) {
    await batchConfirm.click();
  }
  await panel.waitForTimeout(800);
  const afterBatch = await totalRules();
  settingsChecks.push({
    id: 'batch-add-rules',
    ok:
      boxCount >= 2 &&
      /2/.test(batchBtnText) &&
      batchTitleReady > 0 &&
      groupSelectOptions > 0 &&
      !batchConfirmState.disabled &&
      afterBatch === beforeBatch + 2,
    detail: `可勾选 ${boxCount} 行 · 按钮「${batchBtnText.trim()}」· 分组选择器 ${groupSelectOptions} 个 · 规则 ${beforeBatch} → ${afterBatch}（期望 +2） · ${JSON.stringify(batchConfirmState)}`,
  });
  await clearButton.click();
  const beforeUnavailable = await totalRules();
  await feedRecords(panel, [
    {
      url: `${BASE}/api/json/simple?case=unavailable-response`,
      resourceType: 'fetch',
      method: 'GET',
      status: 200,
      contentType: 'application/json',
    },
  ]);
  await pickRowAddRule(panel);
  const unavailableRow = panel.locator('.at-captured-item').first();
  await unavailableRow.waitFor();
  const unavailableText = await unavailableRow.innerText();
  const unavailableConfirm = panel.locator('.n-modal .n-card__footer button').last();
  const unavailableDisabledBeforeSkip = await unavailableConfirm.isDisabled();
  await unavailableRow.locator('.n-base-selection').last().click();
  await panel.locator('.n-base-select-option', { hasText: /跳过此记录|Skip this record/ }).click();
  const unavailableDisabledAfterSkip = await unavailableConfirm.isDisabled();
  if (!unavailableDisabledAfterSkip) {
    await unavailableConfirm.click();
  }
  await panel.waitForTimeout(400);
  settingsChecks.push({
    id: 'capture-missing-response',
    ok:
      /未取得正文|Body unavailable/.test(unavailableText) &&
      unavailableDisabledBeforeSkip &&
      !unavailableDisabledAfterSkip &&
      (await totalRules()) === beforeUnavailable &&
      (await panel.locator('.n-modal .at-captured-item').count()) === 0,
    detail: `逐条显示原因并阻止误提交；明确跳过后结果为 no-op。${unavailableText} · disabled ${unavailableDisabledBeforeSkip}→${unavailableDisabledAfterSkip}`,
  });

  await clearButton.click();
  await feedRecords(panel, [
    {
      url: `${BASE}/api/json/simple?case=retry-response`,
      resourceType: 'fetch',
      method: 'GET',
      status: 200,
      contentType: 'application/json',
      retryBody: '{"retried":true}',
    },
  ]);
  await pickRowAddRule(panel);
  const retryRow = panel.locator('.at-captured-item').first();
  await retryRow.waitFor();
  await panel.locator('.n-button', { hasText: /重试读取|Retry read/ }).waitFor({ timeout: 5000 });
  await panel.locator('.n-button', { hasText: /重试读取|Retry read/ }).click();
  await panel.locator('.at-capture-status', { hasText: /正文可用|Body available/ }).waitFor({ timeout: 3000 });
  const retryWorked = await panel.evaluate(() => window.__RETRY_CONTENT_CALLS);
  const originalViewport = panel.viewportSize();
  const shotDir = path.join(ROOT, '.shots', 'captured-add');
  fs.mkdirSync(shotDir, { recursive: true });
  for (const appearance of [
    { skin: 'light', width: 1100, height: 900, zoom: 1 },
    { skin: 'dark', width: 360, height: 900, zoom: 1 },
    { skin: 'light', width: 420, height: 820, zoom: 1 },
    { skin: 'dark', width: 580, height: 820, zoom: 1 },
    // 200% 页面缩放会把 CSS 视口减半；用等效 CSS 尺寸测试，不用 documentElement.zoom 放大布局盒。
    { skin: 'light', width: 360, height: 480, zoom: 2 },
    { skin: 'dark', width: 420, height: 480, zoom: 1 },
  ]) {
    await worker.evaluate((skin) => chrome.storage.local.set({ ajaxToolsSkin: skin }), appearance.skin);
    await panel.setViewportSize({ width: appearance.width, height: appearance.height });
    await panel.waitForTimeout(200);
    const layout = await panel.locator('.n-modal').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const footer = element.querySelector('.n-card__footer');
      const scroll = element.querySelector('.at-captured-add-scroll');
      const footerRect = footer?.getBoundingClientRect();
      return {
        overflow: element.scrollWidth > element.clientWidth + 2,
        withinViewport:
          rect.left >= -1 && rect.top >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
        footerVisible:
          !!footerRect && footerRect.top >= -1 && footerRect.bottom <= innerHeight + 1 && footerRect.height > 0,
        scrollable: !!scroll && scroll.scrollHeight >= scroll.clientHeight,
      };
    });
    const zoomEquivalent = appearance.zoom === 2 ? ' · 200% 等效 CSS 视口' : '';
    settingsChecks.push({
      id: `preview-layout-${appearance.skin}-${appearance.width}x${appearance.height}`,
      ok: !layout.overflow && layout.withinViewport && layout.footerVisible && layout.scrollable,
      detail: `横向溢出 ${layout.overflow} · 视口内 ${layout.withinViewport} · footer 可见 ${layout.footerVisible} · 内容区可滚动 ${layout.scrollable}${zoomEquivalent}`,
    });
    await panel.screenshot({
      path: path.join(
        shotDir,
        `${appearance.skin}-${appearance.width}x${appearance.height}${zoomEquivalent ? '-200pct' : ''}.png`,
      ),
    });
  }
  await panel.setViewportSize(originalViewport);
  await worker.evaluate(() => chrome.storage.local.set({ ajaxToolsSkin: 'light' }));
  await panel.locator('.n-modal .n-card__footer button').first().click();
  settingsChecks.push({
    id: 'capture-body-retry',
    ok: retryWorked === 3,
    detail: `读取句柄调用次数 ${retryWorked}，重试成功后状态恢复可添加`,
  });

  for (const check of settingsChecks) {
    const color = check.ok ? C.green : C.red;
    console.log(`${color}${check.ok ? '✓' : '✗'}${C.reset} ${check.id.padEnd(29)} ${check.detail}`);
  }

  const bad = rows.filter((r) => r.verdict.state !== 'pass');
  const badRegressionChecks = regressionChecks.filter((item) => !item.ok);
  const badSettings = settingsChecks.filter((check) => !check.ok);
  console.log(
    `\n${C.bold}汇总：${bad.length + badSettings.length + badRegressionChecks.length ? C.red + (bad.length + badSettings.length + badRegressionChecks.length) + ' 个问题' : C.green + '全部检查通过'}${C.reset}`,
  );
  if (stubError) {
    console.log(`${C.yellow}stub 错误：${stubError}${C.reset}`);
  }
  if (!fed.listeners) {
    console.log(`${C.yellow}警告：devtools.network 未被面板接管，HTTP 表格不可信${C.reset}`);
  }

  const reportPath = path.join(ROOT, 'mock/report-unetwork.json');
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        stubError,
        httpRows: http,
        httpCount,
        chartValues,
        sseGroups: sse,
        records,
        rows,
        regressionChecks,
        settingsChecks,
      },
      null,
      2,
    ),
  );
  console.log(`${C.dim}报告：${reportPath}${C.reset}`);

  await context.close();
  fs.rmSync(dir, { recursive: true, force: true });
  serverChild?.kill();
  process.exitCode = bad.length + badSettings.length + badRegressionChecks.length ? 1 : 0;
}

main().catch((error) => {
  console.error(`${C.red}${error?.stack ?? error}${C.reset}`);
  process.exitCode = 1;
});
