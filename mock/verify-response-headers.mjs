/**
 * 响应头覆写：变体里配置的 responseHeaders 是否真的作用到页面拿到的响应头。
 * 这是用户问「修改 res header 的地方有吗」的验证。
 */
import { chromium } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';
import { upgradeGroups } from './ruleFixture.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/usr/bin/chromium';
const PORT = Number(process.env.PORT ?? 5241);
const results = [];
const check = (n, ok, d = '') => {
  results.push({ n, ok });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + n + (d ? '：' + d : ''));
};

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/echo')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"from":"server"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><h1>hdr</h1>');
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hdr-'));
const server = await startServer();
const base = 'http://127.0.0.1:' + PORT;
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
const extId = new URL(worker.url()).host;

const panel = await ctx.newPage();
await panel.goto('chrome-extension://' + extId + '/main.html', { waitUntil: 'domcontentloaded' });
await worker.evaluate(
  async (list) => {
    await chrome.storage.local.set({
      ajaxToolsLocale: 'zh',
      ajaxToolsSkin: 'light',
      ajaxToolsPageUrl: list[0].interfaceList[0].sourceUrl,
      ajaxToolsSwitchOn: true,
      ajaxDataList: list,
    });
  },
  upgradeGroups([
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: 'ajax-tools-color-blue',
      pageUrlFilter: '',
      interfaceList: [
        {
          key: 'h1',
          open: true,
          matchType: 'normal',
          matchMethod: 'GET',
          request: '/api/echo',
          requestDes: 'echo',
          alias: 'echo',
          sourceUrl: base + '/api/echo',
          responseText: '{"from":"rule"}',
          language: 'json',
          responses: [
            {
              id: 'v1',
              name: '',
              open: true,
              conditions: [],
              conditionMode: 'all',
              responseText: '{"from":"rule"}',
              language: 'json',
              responseHeaders: 'x-custom-header: hello-from-rule',
            },
          ],
        },
        {
          key: 'h2',
          open: true,
          matchType: 'normal',
          matchMethod: 'POST',
          request: '/api/sse-mock',
          requestDes: 'sse',
          alias: 'sse',
          sourceUrl: base + '/api/sse-mock',
          language: 'sse',
          streamKind: 'sse',
          responseText: 'data: {"ok":true}\n\n',
          responses: [
            {
              id: 'v2',
              name: '',
              open: true,
              conditions: [],
              conditionMode: 'all',
              executionMode: 'mock',
              bodyMode: 'replace',
              responseText: 'data: {"ok":true}\n\n',
              language: 'sse',
              streamKind: 'sse',
              // 自定义响应头故意大写：不能和插件默认的小写 content-type 拼成重复值
              responseHeaders: 'Content-Type: text/event-stream',
              statusCode: '200',
            },
          ],
        },
      ],
    },
  ]),
);

const page = await ctx.newPage();
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(600);
await page.evaluate(() => {
  window.__hdr = null;
  window.__body = null;
  const xhr = new XMLHttpRequest();
  xhr.open('GET', '/api/echo');
  xhr.onload = () => {
    window.__hdr = xhr.getResponseHeader('x-custom-header');
    window.__body = xhr.responseText;
  };
  xhr.onerror = () => {
    window.__hdr = 'ERR';
  };
  xhr.send();
});
await page.waitForFunction(() => window.__hdr !== null, null, { timeout: 10000 }).catch(() => {});
const hdr = await page.evaluate(() => window.__hdr);
const body = await page.evaluate(() => window.__body);
console.log('  响应体:', JSON.stringify(body));
console.log('  x-custom-header:', JSON.stringify(hdr));
check('响应体被规则改写', typeof body === 'string' && body.includes('rule'), String(body).slice(0, 40));
check('响应头 x-custom-header 生效', hdr === 'hello-from-rule', String(hdr));

await page.evaluate(() => {
  window.__sseHdr = null;
  window.__sseBody = null;
  fetch('/api/sse-mock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
    .then((res) => Promise.all([res.headers.get('content-type'), res.text()]))
    .then(([contentType, text]) => {
      window.__sseHdr = contentType;
      window.__sseBody = text;
    })
    .catch((error) => {
      window.__sseHdr = 'ERR:' + (error?.message ?? error);
    });
});
await page.waitForFunction(() => window.__sseHdr !== null, null, { timeout: 10000 }).catch(() => {});
const sseHdr = await page.evaluate(() => window.__sseHdr);
const sseBody = await page.evaluate(() => window.__sseBody);
console.log('  SSE content-type:', JSON.stringify(sseHdr));
check('SSE 自定义 Content-Type 不与默认头重复拼接', sseHdr === 'text/event-stream', String(sseHdr));
check(
  'SSE mock 正文可读取',
  typeof sseBody === 'string' && sseBody.includes('"ok":true'),
  String(sseBody).slice(0, 40),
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
process.exit(failed.length ? 1 : 0);
