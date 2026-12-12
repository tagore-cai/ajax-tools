#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'mock/server.mjs');
const BROWSER_BIN =
  process.env.BROWSER_BIN ??
  (fs.existsSync('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser')
    ? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
    : '/usr/bin/chromium');

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok });
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? `：${detail}` : ''}`);
}

async function availablePort() {
  const probe = http.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForServer(base, child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Mock 服务提前退出，退出码 ${child.exitCode}`);
    try {
      const response = await fetch(`${base}/__ping`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch {
      /* 等待服务启动 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Mock 服务启动超时');
}

async function readLog(base) {
  const response = await fetch(`${base}/__log`);
  return (await response.json()).entries;
}

const port = await availablePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [SERVER], {
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
  stdio: 'ignore',
});
let browser;

try {
  await waitForServer(base, server);
  browser = await chromium.launch({ executablePath: BROWSER_BIN, headless: true, args: ['--no-first-run'] });
  const page = await browser.newPage();
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  check('主测试台提供独立标签页入口', (await page.locator('a[href="/streams.html"][target="_blank"]').count()) === 1);

  await page.goto(`${base}/streams.html`, { waitUntil: 'domcontentloaded' });
  const transports = ['eventsource', 'fetch', 'xhr', 'websocket'];
  check(
    '四种连接默认分别关闭',
    (await Promise.all(transports.map((transport) => page.locator(`#toggle-${transport}`).isChecked()))).every(
      (checked) => !checked,
    ),
  );

  const countLocator = (transport) => page.locator(`[data-count="${transport}"]`);
  const statusLocator = (transport) => page.locator(`[data-status="${transport}"]`);
  const eventCount = async (transport) => Number((await countLocator(transport).textContent()).match(/\d+/)?.[0] ?? 0);
  const switchFor = (transport) => page.locator('.switch').filter({ has: page.locator(`#toggle-${transport}`) });

  await switchFor('eventsource').click();
  await page.waitForFunction(() => document.querySelector('[data-status="eventsource"]')?.dataset.state === 'open');
  await page.waitForFunction(() => Number(document.querySelector('[data-count="eventsource"]')?.dataset.total) > 0);
  check('单独启动 EventSource 并收到事件', (await eventCount('eventsource')) > 0);

  await switchFor('fetch').click();
  await page.waitForFunction(() => document.querySelector('[data-status="fetch"]')?.dataset.state === 'open');
  await page.waitForFunction(() => Number(document.querySelector('[data-count="fetch"]')?.dataset.total) > 0);
  await switchFor('eventsource').click();
  check(
    '关闭 EventSource 不影响 Fetch SSE',
    !(await page.locator('#toggle-eventsource').isChecked()) &&
      (await page.locator('#toggle-fetch').isChecked()) &&
      (await statusLocator('fetch').getAttribute('data-state')) === 'open',
  );
  check('Fetch SSE 增量收到事件', (await eventCount('fetch')) > 0);
  await switchFor('fetch').click();

  await switchFor('xhr').click();
  await page.waitForFunction(() => document.querySelector('[data-status="xhr"]')?.dataset.state === 'open');
  await page.waitForFunction(() => Number(document.querySelector('[data-count="xhr"]')?.dataset.total) > 0);
  const xhrFrame = await page.locator('[data-events="xhr"] .event-body').first().textContent();
  const xhrRequest = (await readLog(base)).find((entry) => entry.query.includes('-xhr'));
  check('XHR SSE 按 Accept 捕获无 MIME 响应', !!xhrFrame && xhrRequest?.path === '/api/sse/no-mime');
  await switchFor('xhr').click();

  await switchFor('websocket').click();
  await page.waitForFunction(() => document.querySelector('[data-status="websocket"]')?.dataset.state === 'open');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-events="websocket"] .event-body')].some((node) =>
      node.textContent?.includes('[server] connected'),
    ),
  );
  await page.locator('#ws-message').fill('stream-lab-echo');
  await page.locator('#send-ws').click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-events="websocket"] .event-body')].some((node) =>
      node.textContent?.includes('[echo] stream-lab-echo'),
    ),
  );
  check('WebSocket 收到服务端推送并完成双向回显', (await eventCount('websocket')) >= 3);

  await page.locator('#stop-all').click();
  check(
    '全部断开会停止四种连接',
    (await Promise.all(transports.map((transport) => page.locator(`#toggle-${transport}`).isChecked()))).every(
      (checked) => !checked,
    ),
  );
  check(
    '断开后四种连接显示结束状态',
    (await Promise.all(transports.map((transport) => statusLocator(transport).textContent()))).every((status) =>
      /已断开|已关闭/.test(status ?? ''),
    ),
  );
} finally {
  await browser?.close();
  server.kill('SIGTERM');
}

const failed = checks.filter((item) => !item.ok);
console.log(`\n${failed.length ? `${failed.length} 项失败` : '全部通过'}（${checks.length} 项）`);
if (failed.length) {
  process.exitCode = 1;
}
