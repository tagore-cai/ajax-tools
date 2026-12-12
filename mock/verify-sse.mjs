/**
 * SSE 捕获稳定性：分块边界、CRLF、控制事件、connectionId 分组
 */
import { chromium } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/usr/bin/chromium';
const PORT = Number(process.env.PORT ?? 5246);
const results = [];
const check = (n, ok, d = '') => {
  results.push({ n, ok });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + n + (d ? '：' + d : ''));
};

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/xhr-live')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: tick\ndata: live\n\n');
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 100);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (req.url?.startsWith('/api/xhr-no-mime')) {
      res.writeHead(200, { 'cache-control': 'no-store' });
      res.write('event: tick\ndata: no-mime\n\n');
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 100);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (req.url?.startsWith('/api/fetch-no-mime')) {
      res.writeHead(200, { 'cache-control': 'no-store' });
      res.write('event: tick\ndata: fetch-no-mime\n\n');
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 100);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (req.url?.startsWith('/api/idle')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': heartbeat\n\n');
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 100);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (req.url?.startsWith('/api/fragment')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const parts = ['event: tick\r', '\ndata:  leading \r', '\ndata: 中文🙂\r', '\n\r', '\nevent: error\ndata:\n\n'];
      let index = 0;
      const timer = setInterval(() => {
        if (index < parts.length) {
          res.write(parts[index++]);
        } else {
          clearInterval(timer);
          res.end();
        }
      }, 25);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (req.url?.startsWith('/api/flood')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(Array.from({ length: 530 }, (_, index) => `data: ${index}\n\n`).join(''));
      return;
    }
    if (req.url?.startsWith('/api/byte-flood')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // 当前按正文累计 32 MiB 裁剪；65 × 512 KiB ASCII 帧确保跨过上限。
      const frame = `data: ${'x'.repeat(512 * 1024)}\n\n`;
      for (let index = 0; index < 65; index += 1) res.write(frame);
      res.end();
      return;
    }
    if (req.url?.startsWith('/api/stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      // 故意把 \r\n 拆在两个 chunk 之间：\r 在 A 尾、\n 在 B 头
      res.write('data: {"n":1}\r');
      setTimeout(() => {
        res.write('\n\r\ndata: {"n":2}\r\n\r\n');
      }, 60);
      setTimeout(() => {
        res.write('event: open\ndata:\n\n');
        res.end();
      }, 120);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><meta charset="utf-8"><h1>sse</h1>');
  });
  return new Promise((r) => server.listen(PORT, '127.0.0.1', () => r(server)));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sse-'));
const server = await startServer();
const base = 'http://127.0.0.1:' + PORT;
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
const extId = new URL(worker.url()).host;
// 先开目标页拿到它的 tabId：面板要靠 ?tabId= 才能被 background 接受为合法端口
const page = await ctx.newPage();
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
const tabId = await new Promise((resolve) => {
  // 从 background 侧查：页面已注入 content script，取最近活跃的 http tab
  void worker
    .evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
      return tabs[0]?.id ?? 0;
    })
    .then(resolve);
});
console.log('  目标 tabId:', tabId);

const panel = await ctx.newPage();
await panel.addInitScript(() => {
  const originalConnect = chrome.runtime.connect.bind(chrome.runtime);
  window.__capturePorts = [];
  chrome.runtime.connect = (...args) => {
    const port = originalConnect(...args);
    const callbacks = [];
    const originalAdd = port.onDisconnect.addListener.bind(port.onDisconnect);
    port.onDisconnect.addListener = (callback) => {
      callbacks.push(callback);
      originalAdd(callback);
    };
    window.__capturePorts.push({ port, callbacks });
    return port;
  };
});
await panel.goto('chrome-extension://' + extId + '/unetwork.html?tabId=' + tabId, { waitUntil: 'domcontentloaded' });
await worker.evaluate(async () => {
  await chrome.storage.local.set({ ajaxToolsLocale: 'zh' });
});
await panel.reload({ waitUntil: 'domcontentloaded' });
await panel.waitForTimeout(1200);
// 必须点面板里的录制按钮：捕获链路是 panel --port--> background --message--> content，
// 直接写 storage 不会建立这条链路，页面侧 enabled 永远是 false
await panel.locator('[data-testid="record"]').click();
await panel.waitForTimeout(1000);

await page.waitForTimeout(500);
await page.evaluate(() => {
  window.__done = false;
  const es = new EventSource('/api/stream');
  es.onmessage = () => {};
  es.addEventListener('open', () => {});
  setTimeout(() => {
    es.close();
    window.__done = true;
  }, 700);
});
await page.waitForFunction(() => window.__done, null, { timeout: 8000 }).catch(() => {});
await panel.waitForTimeout(1200);

// 切到 SSE 页读分组
await panel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();
await panel.waitForTimeout(600);
const state = await panel.evaluate(() => {
  const groups = [...document.querySelectorAll('.n-collapse-item')];
  return {
    emptyShown: [...document.querySelectorAll('.un-stream-empty')].some(
      (element) => element.getClientRects().length > 0,
    ),
    groupCount: groups.length,
    meta: document.querySelector('.un-stream-meta')?.textContent?.trim() ?? '',
  };
});
console.log('  面板状态:', JSON.stringify(state));
check('SSE 分组存在', state.groupCount >= 1, String(state.groupCount));
check('没有误显示空态', !state.emptyShown, String(state.emptyShown));

async function groupState(suffix) {
  return panel.evaluate((suffix) => {
    const group = [...document.querySelectorAll('.n-collapse-item')].find((item) =>
      item.querySelector('.un-group-url')?.getAttribute('title')?.includes(suffix),
    );
    return group
      ? {
          text: group.textContent,
          badges: [...group.querySelectorAll('.un-group-badge')].map((badge) => badge.textContent),
          hasAdd: !!group.querySelector('.un-group-add'),
        }
      : null;
  }, suffix);
}

async function waitForClosedGroup(suffix) {
  await panel.waitForFunction(
    (suffix) =>
      [...document.querySelectorAll('.n-collapse-item')].some(
        (item) =>
          item.querySelector('.un-group-url')?.getAttribute('title')?.includes(suffix) &&
          item.querySelector('.un-group-status.closed'),
      ),
    suffix,
    { timeout: 30000 },
  );
}

await page.evaluate(() => {
  window.__idle = new EventSource('/api/idle');
  window.__idle.onmessage = () => {};
});
await panel.waitForFunction(() =>
  [...document.querySelectorAll('.un-group-url')].some((item) => item.getAttribute('title')?.includes('/api/idle')),
);
await panel.waitForTimeout(200);
const idle = await groupState('/api/idle');
check(
  '只有心跳的空闲连接仍显示，且不允许生成空规则',
  idle?.badges.includes('已连接') && !idle.hasAdd,
  JSON.stringify(idle),
);
await page.evaluate(() => window.__idle.close());
await panel.waitForTimeout(100);
check('主动关闭 EventSource 显示已结束', (await groupState('/api/idle'))?.badges.includes('已结束'));

await page.evaluate(async () => {
  window.__captured = [];
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'ajaxTools_capture' && event.data.url.includes('/api/fragment')) {
      window.__captured.push(event.data);
    }
  });
  window.__fragmentText = await fetch('/api/fragment').then((response) => response.text());
});
await panel.waitForTimeout(300);
const fragment = await page.evaluate(() => ({
  text: window.__fragmentText,
  events: window.__captured.filter((event) => !event.sseState).map((event) => [event.eventName, event.body]),
  states: window.__captured.filter((event) => event.sseState).map((event) => event.sseState),
}));
check(
  'fetch 跨块 CRLF、多行内容和空 error 数据帧完整',
  JSON.stringify(fragment.events) ===
    JSON.stringify([
      ['tick', ' leading \n中文🙂'],
      ['error', ''],
    ]),
  JSON.stringify(fragment),
);
check(
  'fetch 起止状态可见且不影响页面读取',
  JSON.stringify(fragment.states) === JSON.stringify(['open', 'closed']) && fragment.text.includes('data: 中文🙂'),
);
check(
  '空 error 数据帧保留为事件',
  (await groupState('/api/fragment'))?.badges.includes('2 个事件'),
  JSON.stringify(await groupState('/api/fragment')),
);

await page.evaluate(() => {
  window.__xhr = new XMLHttpRequest();
  window.__xhr.open('GET', '/api/xhr-live');
  window.__xhr.send();
});
await panel.waitForTimeout(300);
check(
  'XHR SSE 不等响应结束就显示事件',
  (await groupState('/api/xhr-live'))?.badges.includes('1 个事件'),
  JSON.stringify(await groupState('/api/xhr-live')),
);
await page.evaluate(() => window.__xhr.abort());
await panel.waitForTimeout(100);
check('XHR SSE 取消后保留连接与已捕获事件', (await groupState('/api/xhr-live'))?.badges.includes('已结束'));

await page.evaluate(() => {
  window.__xhrNoMime = new XMLHttpRequest();
  window.__xhrNoMime.open('GET', '/api/xhr-no-mime');
  window.__xhrNoMime.setRequestHeader('Accept', 'text/event-stream');
  window.__xhrNoMime.send();
});
await panel.waitForFunction(() =>
  [...document.querySelectorAll('.un-group-url')].some((item) =>
    item.getAttribute('title')?.includes('/api/xhr-no-mime'),
  ),
);
await panel.waitForFunction(() =>
  [...document.querySelectorAll('.n-collapse-item')].some(
    (item) =>
      item.querySelector('.un-group-url')?.getAttribute('title')?.includes('/api/xhr-no-mime') &&
      item.textContent?.includes('no-mime'),
  ),
);
await page.evaluate(() => window.__xhrNoMime.abort());
await panel.waitForTimeout(100);
check(
  'XHR 缺少 Content-Type 时按 Accept 捕获 SSE 事件',
  (await groupState('/api/xhr-no-mime'))?.badges.includes('已结束'),
);
await panel.locator('.n-tabs-tab').filter({ hasText: 'HTTP' }).first().click();
await panel.waitForTimeout(250);
const noMimeHttpRows = await panel.locator('.n-data-table-tbody tr').filter({ hasText: '/api/xhr-no-mime' }).count();
check('XHR SSE 不会同时进入 HTTP 列表', noMimeHttpRows === 0, String(noMimeHttpRows));
await panel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();

await page.evaluate(() => {
  window.__fetchNoMimeAbort = new AbortController();
  window.__fetchNoMimePromise = fetch('/api/fetch-no-mime', {
    headers: { Accept: 'text/event-stream' },
    signal: window.__fetchNoMimeAbort.signal,
  }).then(async (response) => {
    const reader = response.body.getReader();
    const { value } = await reader.read();
    window.__fetchNoMimeChunk = new TextDecoder().decode(value);
    return reader;
  });
});
await panel.waitForFunction(() =>
  [...document.querySelectorAll('.n-collapse-item')].some(
    (item) =>
      item.querySelector('.un-group-url')?.getAttribute('title')?.includes('/api/fetch-no-mime') &&
      item.textContent?.includes('fetch-no-mime'),
  ),
);
const fetchNoMimeChunk = await page.evaluate(() => window.__fetchNoMimeChunk ?? '');
check(
  'fetch 缺少 Content-Type 时按 Accept 捕获 SSE 且页面仍收到原始流',
  fetchNoMimeChunk.includes('fetch-no-mime'),
  fetchNoMimeChunk,
);
await page.evaluate(() => window.__fetchNoMimeAbort.abort());
await panel.waitForTimeout(100);
check('fetch SSE 中断后保留已捕获帧', (await groupState('/api/fetch-no-mime'))?.badges.includes('1 个事件'));
await panel.locator('.n-tabs-tab').filter({ hasText: 'HTTP' }).first().click();
await panel.waitForTimeout(250);
const fetchNoMimeHttpRows = await panel
  .locator('.n-data-table-tbody tr')
  .filter({ hasText: '/api/fetch-no-mime' })
  .count();
check('fetch SSE 不会同时进入 HTTP 列表', fetchNoMimeHttpRows === 0, String(fetchNoMimeHttpRows));
await panel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();

await page.evaluate(
  () =>
    new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/fragment?xhr');
      xhr.onloadend = resolve;
      xhr.send();
    }),
);
await panel.waitForTimeout(100);
check(
  'XHR SSE 结束时不重复捕获',
  (await groupState('/api/fragment?xhr'))?.badges.includes('2 个事件'),
  JSON.stringify(await groupState('/api/fragment?xhr')),
);

await page.evaluate(() => fetch('/api/flood').then((response) => response.text()));
await waitForClosedGroup('/api/flood');
const fragmentGroup = panel
  .locator('.n-collapse-item')
  .filter({ has: panel.locator('.un-group-url[title$="/api/fragment"]') });
if (!(await fragmentGroup.evaluate((element) => element.classList.contains('n-collapse-item--active')))) {
  await fragmentGroup.locator('.n-collapse-item__header').click();
}
await panel.waitForTimeout(150);
const fragmentAfterSmallFlood = await groupState('/api/fragment');
const smallFlood = await groupState('/api/flood');
check(
  '超过 500 个小事件但未达到字节上限时，新旧连接事件均完整保留',
  smallFlood?.badges.includes('530 个事件') &&
    fragmentAfterSmallFlood?.badges.includes('2 个事件') &&
    !fragmentAfterSmallFlood.text.includes('保留上限'),
  JSON.stringify({ smallFlood, fragment: fragmentAfterSmallFlood }),
);

await page.evaluate(async () => {
  const response = await fetch('/api/byte-flood');
  await response.body.pipeTo(new WritableStream());
});
await waitForClosedGroup('/api/byte-flood');
const fragmentAfterFlood = await groupState('/api/fragment');
check(
  '其他连接超过 32 MiB 后，旧连接与结束状态保留并显示裁剪提示',
  fragmentAfterFlood?.badges.includes('0 个事件') &&
    fragmentAfterFlood.badges.includes('已结束') &&
    fragmentAfterFlood.text.includes('保留上限') &&
    !fragmentAfterFlood.hasAdd,
  JSON.stringify(fragmentAfterFlood),
);
const byteFlood = await groupState('/api/byte-flood');
check(
  '超过字节上限的连接保留 64 个 512 KiB 事件',
  byteFlood?.badges.includes('64 个事件') && byteFlood.badges.includes('已结束'),
  JSON.stringify(byteFlood),
);
const query = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const listener = (event) => {
        if (event.data?.type === 'ajaxTools' && event.data.key === 'ajaxToolsCaptureOn') {
          window.removeEventListener('message', listener);
          resolve(event.data.value);
        }
      };
      window.addEventListener('message', listener);
      window.postMessage({ type: 'ajaxTools', to: 'content', action: 'ready' }, '*');
    }),
);
check('Chrome 后台查询能够恢复当前标签页录制状态', query === true);

await panel.evaluate(() => {
  const entry = window.__capturePorts.at(-1);
  entry.port.disconnect();
  entry.callbacks.forEach((callback) => callback());
});
await panel.waitForFunction(() => window.__capturePorts.length >= 2);
await page.evaluate(() => fetch('/api/fragment?reconnect').then((response) => response.text()));
await panel.waitForTimeout(200);
check(
  '模拟端口断开后自动重连并恢复 SSE 捕获',
  !!(await groupState('/api/fragment?reconnect'))?.badges.includes('2 个事件'),
);

const originalConnections = await panel.locator('.un-group-url').filter({ hasText: '/api/fragment' }).count();
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__ajaxToolsPageScript === true);
await page.waitForTimeout(300);
await page.evaluate(() => fetch('/api/fragment').then((response) => response.text()));
await panel.waitForTimeout(300);
check(
  '刷新后继续捕获，同 URL 新连接不与旧连接混合',
  (await panel.locator('.un-group-url').filter({ hasText: '/api/fragment' }).count()) === originalConnections + 1,
);

await panel.close();
await page.waitForTimeout(200);
check(
  '关闭面板不会抹掉用户录制偏好',
  await worker.evaluate(async () => (await chrome.storage.local.get('ajaxToolsCaptureOn')).ajaxToolsCaptureOn === true),
);
const resumedPanel = await ctx.newPage();
await resumedPanel.goto('chrome-extension://' + extId + '/unetwork.html?tabId=' + tabId, {
  waitUntil: 'domcontentloaded',
});
await resumedPanel.waitForTimeout(500);
check(
  '重开面板自动恢复录制',
  (await resumedPanel.locator('[data-testid="record"]').getAttribute('class'))?.includes('is-record'),
);
await page.evaluate(() => fetch('/api/fragment').then((response) => response.text()));
await resumedPanel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();
await resumedPanel.waitForTimeout(300);
check(
  '重开面板后 SSE 可见',
  (await resumedPanel.locator('.un-group-url').filter({ hasText: '/api/fragment' }).count()) === 1,
);

const secondPanel = await ctx.newPage();
await secondPanel.goto('chrome-extension://' + extId + '/unetwork.html?tabId=' + tabId, {
  waitUntil: 'domcontentloaded',
});
await secondPanel.waitForSelector('[data-testid="record"].is-record');
await secondPanel.locator('[data-testid="record"]').click();
await resumedPanel.waitForSelector('[data-testid="record"]:not(.is-record)');
check(
  '同 tab 多面板暂停状态同步',
  !(await resumedPanel.locator('[data-testid="record"]').getAttribute('class')).includes('is-record'),
);
await page.evaluate(() => fetch('/api/fragment?paused').then((response) => response.text()));
await resumedPanel.waitForTimeout(100);
check(
  '暂停时不继续向其他面板添加 SSE',
  (await resumedPanel.locator('.un-group-url').filter({ hasText: '?paused' }).count()) === 0,
);
await resumedPanel.locator('[data-testid="record"]').click();
await secondPanel.waitForSelector('[data-testid="record"].is-record');
await page.evaluate(() => fetch('/api/fragment?both-panels').then((response) => response.text()));
await secondPanel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();
await secondPanel.waitForTimeout(100);
check(
  '同 tab 多面板恢复录制后都收到事件',
  (await resumedPanel.locator('.un-group-url').filter({ hasText: '?both-panels' }).count()) === 1 &&
    (await secondPanel.locator('.un-group-url').filter({ hasText: '?both-panels' }).count()) === 1,
);

await ctx.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log(
  '\n' +
    (failed.length ? '\x1b[31m' + failed.length + ' 项失败\x1b[0m' : '\x1b[32m全部通过\x1b[0m') +
    '（' +
    results.length +
    ' 项）',
);
if (failed.length) {
  process.exitCode = 1;
}
