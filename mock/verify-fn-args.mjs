/**
 * 响应体函数可用的请求上下文：url / method / headers / query / body / originalResponse
 */
import { chromium } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';
import { upgradeGroups } from './ruleFixture.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/usr/bin/chromium';
const PORT = Number(process.env.PORT ?? 5245);
const results = [];
const check = (n, ok, d = '') => {
  results.push({ n, ok });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + n + (d ? '：' + d : ''));
};

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/echo')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"from":"server"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><meta charset="utf-8"><h1>t</h1>');
  });
  return new Promise((r) => server.listen(PORT, '127.0.0.1', () => r(server)));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-'));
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

const page = await ctx.newPage();
await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(600);

const runWith = async (body) => {
  // JS 规则 = 先发真实请求再转换；夹具按旧形状书写，升级到当前模型后写入
  await worker.evaluate(
    async ([origin, list]) => {
      await chrome.storage.local.set({
        ajaxToolsLocale: 'zh',
        ajaxToolsPageUrl: origin + '/',
        ajaxToolsSwitchOn: true,
        ajaxDataList: list,
      });
    },
    [
      base,
      upgradeGroups([
        {
          summaryText: 'g',
          collapseActiveKeys: [],
          headerClass: '',
          pageUrlFilter: '',
          interfaceList: [
            {
              key: 'c1',
              open: true,
              matchType: 'normal',
              matchMethod: 'POST',
              request: '/api/echo',
              requestDes: 'e',
              alias: 'e',
              sourceUrl: base + '/api/echo',
              responseText: body,
              language: 'javascript',
            },
          ],
        },
      ]),
    ],
  );
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.__r = null;
    const x = new XMLHttpRequest();
    x.open('POST', '/api/echo?id=999&tab=2&tag=alpha&tag=beta&filter[user][id]=42');
    x.setRequestHeader('content-type', 'application/json');
    x.setRequestHeader('X-Token', 'abc123');
    x.onload = () => {
      window.__r = x.responseText;
    };
    x.onerror = () => {
      window.__r = 'ERR';
    };
    x.send(JSON.stringify({ amount: 500 }));
  });
  await page.waitForFunction(() => window.__r !== null, null, { timeout: 6000 }).catch(() => {});
  return page.evaluate(() => window.__r);
};

console.log('\n[1] 请求上下文');
const r1 = await runWith(
  'return JSON.stringify({ url: args.url, method: args.method, token: args.headers && args.headers["x-token"], ct: args.headers && args.headers["content-type"], id: args.payload.queryStringParameters.id, tags: args.payload.queryStringParameters.tag, nested: args.payload.queryStringParameters.filter && args.payload.queryStringParameters.filter.user && args.payload.queryStringParameters.filter.user.id, amount: JSON.parse(args.payload.requestPayload).amount, orig: args.originalResponse })',
);
console.log('  ' + String(r1).slice(0, 200));
const parsed = JSON.parse(String(r1));
check('能拿到完整 URL', typeof parsed.url === 'string' && parsed.url.includes('/api/echo?id=999'), String(parsed.url));
check('能拿到 method', parsed.method === 'POST', String(parsed.method));
check('能拿到请求头（小写键）', parsed.token === 'abc123', String(parsed.token));
check('请求头大小写不敏感', parsed.ct === 'application/json', String(parsed.ct));
check('能拿到 query', parsed.id === '999', String(parsed.id));
check('query 重复参数以数组传给脚本', JSON.stringify(parsed.tags) === '["alpha","beta"]', JSON.stringify(parsed.tags));
check('query 嵌套参数以对象传给脚本', parsed.nested === '42', String(parsed.nested));
check('能拿到 body', parsed.amount === 500, String(parsed.amount));
check('能拿到原始响应', parsed.orig === '{"from":"server"}', String(parsed.orig));

console.log('\n[2] return null 不再回落源码');
const r2 = await runWith('return null');
check('return null 得到 null', r2 === 'null', String(r2));

console.log('\n[3] Mock.js 仍可用');
const r3 = await runWith('return { id: Mock.Random.id(), name: Mock.Random.cname() }');
const p3 = JSON.parse(String(r3));
check('Mock.Random 可用', typeof p3.id === 'string' && p3.id.length > 0, String(r3).slice(0, 60));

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
