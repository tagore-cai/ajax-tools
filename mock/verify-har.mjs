#!/usr/bin/env node
/**
 * HAR 导入验证：用真实浏览器 + 真实扩展走一遍 UI。
 *
 * 构造一份覆盖各种边界的 HAR：
 *   1. application/json + base64（含中文）→ 应解码成可读 JSON，language=json
 *   2. text/event-stream → language=sse
 *   3. 304 无 body → 跳过（noBody）
 *   4. 与 1 同 path、不同 query → 跳过（duplicate）
 *   5. image/png base64 → 跳过（binary）
 *   6. POST 500 JSON → 导入，且 replacementStatusCode=500
 *
 * 断言：可导入 3 条、路径去掉了 query、中文正确解码、分组名带 HAR、状态码保留。
 *
 * 用法：node mock/verify-har.mjs      # 失败退出码 1
 * 前置：pnpm build
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const JSON_BODY = JSON.stringify({ code: 0, msg: '中文内容', data: { id: 7 } }, null, 2);

function makeHar() {
  return {
    log: {
      version: '1.2',
      creator: { name: 'verify-har', version: '1' },
      entries: [
        {
          request: { method: 'GET', url: 'https://api.example.com/api/har/json?page=1' },
          response: {
            status: 200,
            content: { mimeType: 'application/json; charset=utf-8', encoding: 'base64', text: b64(JSON_BODY) },
          },
        },
        {
          request: { method: 'GET', url: 'https://api.example.com/api/har/sse' },
          response: {
            status: 200,
            content: { mimeType: 'text/event-stream', text: 'event: message\ndata: {"delta":"hi"}\n\n' },
          },
        },
        {
          request: { method: 'GET', url: 'https://api.example.com/api/har/empty' },
          response: { status: 304, content: { mimeType: 'application/json', size: 0 } },
        },
        {
          request: { method: 'GET', url: 'https://api.example.com/api/har/json?page=2' },
          response: {
            status: 200,
            content: { mimeType: 'application/json', text: '{"dup":true}' },
          },
        },
        {
          request: { method: 'GET', url: 'https://api.example.com/api/har/png' },
          response: { status: 200, content: { mimeType: 'image/png', encoding: 'base64', text: 'iVBORw0KGgo=' } },
        },
        {
          request: { method: 'POST', url: 'https://api.example.com/api/har/fail' },
          response: {
            status: 500,
            content: { mimeType: 'application/json', text: '{"error":"boom"}' },
          },
        },
      ],
    },
  };
}

// 端口可由环境变量覆盖：并行跑多个套件时避免抢占（默认值保持不变）
const PORT = Number(process.env.PORT || 5194);

/** HAR 记录的是网关路径 /api/har/json；页面实际请求走本地代理（不带 /api）。
 *  服务端两种路径都返回真实响应，验证导入的规则在两种 URL 形式下都能拦截 */
function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/har/json') || req.url?.startsWith('/api/har/json')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"from":"server"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><h1>har verify</h1>
<script>
  window.__har = null;
  window.__harApi = null;
  addEventListener('load', () => setTimeout(() => {
    fetch('/har/json').then(r => r.text()).then(t => { window.__har = t; }).catch(e => { window.__har = 'ERR:' + e; });
    fetch('/api/har/json').then(r => r.text()).then(t => { window.__harApi = t; }).catch(e => { window.__harApi = 'ERR:' + e; });
  }, 500));
</script>`);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-har-'));
const server = await startServer();
const harPath = path.join(tmp, 'sample.har');
fs.writeFileSync(harPath, JSON.stringify(makeHar(), null, 2));

const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: process.env.HEADLESS !== '0',
  args: [
    '--no-first-run',
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--enable-unsafe-extension-debugging',
  ],
});

try {
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(worker.url()).host;
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1200, height: 820 });
  await page.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  // 用例按中文文案定位菜单：先把界面语言固定成 zh，避免受浏览器语言影响
  await worker.evaluate(async () => chrome.storage.local.set({ ajaxToolsLocale: 'zh' }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);

  // 打开「＋ 加分组」下拉 → 导入 HAR
  await page.locator('[data-testid="main-menu"]').click();
  await page.waitForTimeout(400);
  await page.getByText('导入 HAR', { exact: true }).click();
  await page.waitForTimeout(600);

  // 选文件（n-upload 内部的 input）
  await page.locator('.at-har-drop input[type=file]').setInputFiles(harPath);
  await page.waitForSelector('.at-har-table tbody tr', { timeout: 8000 });
  await page.waitForTimeout(300);

  const rows = await page.locator('.at-har-table tbody tr').count();
  const disabled = await page.locator('.at-har-table tbody tr input[type=checkbox]:disabled').count();
  const meta = await page
    .locator('.at-har-meta')
    .innerText()
    .catch(() => '');
  check('表格渲染出全部 6 条', rows === 6, `${rows} 行`);
  check(
    '不可导入 3 条（无 body / 重复 / 二进制）',
    disabled === 3,
    `${disabled} 条禁用（${meta.replace(/\n/g, ' · ')}）`,
  );
  await page.screenshot({ path: path.join(tmp, 'har-modal.png') });

  await page.getByRole('button', { name: /导入选中|Import selected/ }).click();
  await page.waitForTimeout(800);

  const stored = await page.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
  const harGroup = (stored ?? []).find((g) => /HAR/.test(g.summaryText ?? ''));
  check('生成了 HAR 分组', !!harGroup, harGroup?.summaryText ?? '未找到');
  const rules = harGroup?.interfaceList ?? [];
  check('分组里是 3 条规则', rules.length === 3, `${rules.length} 条`);

  const byPath = Object.fromEntries(rules.map((r) => [r.request, r]));
  const json = byPath['/har/json'];
  const sse = byPath['/har/sse'];
  const fail = byPath['/har/fail'];
  // 捕获与 HAR 里的响应一律是静态内容：响应在 responses[0]（静态 Mock），规则级扁平字段只是空占位
  const schemeOf = (item) => item?.responses?.[0] ?? {};
  check(
    '路径去掉了 query 与网关前缀 /api',
    json?.request === '/har/json' && !String(json.request).includes('?'),
    json?.request ?? '缺失',
  );
  check(
    'base64 中文正确解码',
    schemeOf(json).responseText === JSON_BODY,
    (schemeOf(json).responseText ?? '').slice(0, 24),
  );
  check('json 规则 language=json', schemeOf(json).language === 'json', String(schemeOf(json).language));
  check('sse 规则 language=sse', schemeOf(sse).language === 'sse', String(schemeOf(sse).language));
  check('500 状态码保留', schemeOf(fail).statusCode === '500', String(schemeOf(fail).statusCode));
  check(
    '响应体原样（含中文）',
    (schemeOf(fail).responseText ?? '').includes('boom'),
    (schemeOf(fail).responseText ?? '').slice(0, 20),
  );
  check(
    'HAR 导入的方案都是静态 Mock（不发送真实网络）',
    rules.every((item) => schemeOf(item).executionMode === 'mock'),
    JSON.stringify(rules.map((item) => schemeOf(item).executionMode)),
  );
  check(
    'HAR 导入的规则带两个分区、请求改写区为空',
    rules.every(
      (item) =>
        JSON.stringify(item.lanes) ===
        JSON.stringify({ request: { enabled: true, schemes: [] }, response: { enabled: true } }),
    ),
    JSON.stringify(rules.map((item) => item.lanes)),
  );

  // ---- 导入到「现有分组」：再导入 2 条新路径，应追加进同一个分组 ----
  const har2 = path.join(tmp, 'sample2.har');
  fs.writeFileSync(
    har2,
    JSON.stringify({
      log: {
        version: '1.2',
        entries: [
          {
            request: { method: 'GET', url: 'https://api.example.com/api/har/extra1' },
            response: { status: 200, content: { mimeType: 'application/json', text: '{"n":1}' } },
          },
          {
            request: { method: 'GET', url: 'https://api.example.com/api/har/extra2' },
            response: { status: 200, content: { mimeType: 'application/json', text: '{"n":2}' } },
          },
        ],
      },
    }),
  );
  await page.locator('[data-testid="main-menu"]').click();
  await page.waitForTimeout(400);
  await page.getByText('导入 HAR', { exact: true }).click();
  await page.waitForTimeout(500);
  await page.locator('.at-har-drop input[type=file]').setInputFiles(har2);
  await page.waitForSelector('.at-har-table tbody tr', { timeout: 8000 });
  // 目标分组下拉按名字选第一个 HAR 分组（不要用序号：列表里可能还有别的分组）
  await page.locator('.at-har-target .n-base-selection').click();
  await page.waitForTimeout(300);
  // 分组名带时间戳（HAR 导入 <日期>），下拉里可能被截断/格式化，
  // 所以按「HAR」前缀匹配而不是完整名
  await page.locator('.n-base-select-option').filter({ hasText: 'HAR' }).first().click();
  await page.waitForTimeout(200);
  // 导入时批量添加前缀：预览表与最终规则都应使用处理后的匹配路径
  await page.locator('[data-testid="har-prefix-add"] input').fill('/gw/');
  await page.waitForTimeout(200);
  const prefixedPreview = await page.locator('.at-har-table tbody tr').first().locator('.at-har-path').innerText();
  check('批量添加前缀实时更新预览路径', prefixedPreview === '/gw/har/extra1', prefixedPreview);
  await page.getByRole('button', { name: /导入选中|Import selected/ }).click();
  await page.waitForTimeout(800);

  const stored2 = await page.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
  const harGroup2 = (stored2 ?? []).find((g) => /HAR/.test(g.summaryText ?? ''));
  check(
    '导入到现有分组：分组数没变',
    (stored2 ?? []).filter((g) => /HAR/.test(g.summaryText ?? '')).length === 1,
    `HAR 分组 ${(stored2 ?? []).filter((g) => /HAR/.test(g.summaryText ?? '')).length} 个`,
  );
  check(
    '导入到现有分组：规则叠加到 5 条',
    (harGroup2?.interfaceList ?? []).length === 5,
    `${(harGroup2?.interfaceList ?? []).length} 条`,
  );
  const importedPaths = (harGroup2?.interfaceList ?? []).map((rule) => rule.request);
  check(
    '导入时批量添加前缀写入规则',
    importedPaths.includes('/gw/har/extra1') && importedPaths.includes('/gw/har/extra2'),
    importedPaths.join(', '),
  );

  // ---- 导入的 HAR 规则是否真的能拦截 ----
  await worker.evaluate(async () => chrome.storage.local.set({ ajaxToolsSwitchOn: true }));
  const live = await ctx.newPage();
  await live.goto(`http://127.0.0.1:${PORT}/page`, { waitUntil: 'domcontentloaded' });
  await live.waitForFunction(() => window.__har !== null && window.__harApi !== null, null, { timeout: 12000 });
  const harBody = await live.evaluate(() => window.__har);
  const harApiBody = await live.evaluate(() => window.__harApi);
  check('导入的 HAR 规则真的生效（base64 解码后的中文原样返回）', harBody === JSON_BODY, String(harBody).slice(0, 40));
  check('带 /api 网关前缀的请求同样命中（HAR 原环境路径）', harApiBody === JSON_BODY, String(harApiBody).slice(0, 40));
  await live.close();

  await page.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
