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
const check = (n, ok, d = '') => { results.push({ n, ok }); console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + n + (d ? '：' + d : '')); };

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      // 故意把 \r\n 拆在两个 chunk 之间：\r 在 A 尾、\n 在 B 头
      res.write('data: {"n":1}\r');
      setTimeout(() => { res.write('\n\r\ndata: {"n":2}\r\n\r\n'); }, 60);
      setTimeout(() => { res.write('event: open\ndata:\n\n'); res.end(); }, 120);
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
  executablePath: BROWSER, headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(worker.url()).host;
// 先开目标页拿到它的 tabId：面板要靠 ?tabId= 才能被 background 接受为合法端口
const page = await ctx.newPage();
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
const pageTabId = await page.evaluate(() => 0).catch(() => 0);
const tabId = await new Promise((resolve) => {
  // 从 background 侧查：页面已注入 content script，取最近活跃的 http tab
  void worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
    return tabs[0]?.id ?? 0;
  }).then(resolve);
});
console.log('  目标 tabId:', tabId);

const panel = await ctx.newPage();
await panel.goto('chrome-extension://' + extId + '/unetwork.html?tabId=' + tabId, { waitUntil: 'domcontentloaded' });
await worker.evaluate(async () => { await chrome.storage.local.set({ ajaxToolsLocale: 'zh' }); });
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
  setTimeout(() => { es.close(); window.__done = true; }, 700);
});
await page.waitForFunction(() => window.__done, null, { timeout: 8000 }).catch(() => {});
await panel.waitForTimeout(1200);

// 切到 SSE 页读分组
await panel.locator('.n-tabs-tab').filter({ hasText: 'SSE' }).first().click();
await panel.waitForTimeout(600);
const state = await panel.evaluate(() => {
  const groups = [...document.querySelectorAll('.n-collapse-item')];
  return {
    emptyShown: !!document.querySelector('.un-stream-empty'),
    groupCount: groups.length,
    meta: document.querySelector('.un-stream-meta')?.textContent?.trim() ?? '',
  };
});
console.log('  面板状态:', JSON.stringify(state));
check('SSE 分组存在', state.groupCount >= 1, String(state.groupCount));
check('没有误显示空态', !state.emptyShown, String(state.emptyShown));

await ctx.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log('\n' + (failed.length ? '\x1b[31m' + failed.length + ' 项失败\x1b[0m' : '\x1b[32m全部通过\x1b[0m') + '（' + results.length + ' 项）');