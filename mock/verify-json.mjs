#!/usr/bin/env node
/**
 * JSON 往返验证：到底哪里会改动内容，全部用断言说话，不靠猜。
 *
 * 覆盖 6 条：
 *   1. 注入到页面：规则里是多行 JSON，页面拿到的 body 必须**逐字节一致**（不被压缩）
 *   2. 打开编辑弹窗：不自动格式化（压缩 JSON 仍是 1 行）
 *   3. 弹窗直接 Save：不重排、不压缩（与原字符串完全一致）
 *   4. 侧栏「≡ 格式化」按钮：点击后才美化（多行 + 4 空格）
 *   5. 内联编辑器输入：原样保存，多余空格不会被吃掉
 *   6. 已美化的规则再过一遍弹窗 Save：仍然一致
 *
 * 用法：node mock/verify-json.mjs      # 失败退出码 1
 * 前置：pnpm build（产物在 .output/chrome-mv3）
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { expandVariantBodies, seedRules } from './panelHelpers.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
// 端口可由环境变量覆盖：并行跑多个套件时避免抢占（默认值保持不变）
const PORT = Number(process.env.PORT || 5197);

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}
const eq = (label, actual, expected) =>
  check(
    label,
    actual === expected,
    actual === expected
      ? '逐字节一致'
      : `实际 ${JSON.stringify(actual).slice(0, 80)} ≠ 期望 ${JSON.stringify(expected).slice(0, 80)}`,
  );

/** 压缩成一行的 JSON（模拟服务端 / 捕获到的 body） */
const COMPACT = '{"code":0,"data":{"a":1,"b":[2,3]},"msg":"ok"}';
/** COMPACT 被「≡ 格式化」后应该长成的样子（4 空格） */
const EXPECT_FORMATTED = `{
    "code": 0,
    "data": {
        "a": 1,
        "b": [
            2,
            3
        ]
    },
    "msg": "ok"
}`;
/** 多行 JSON（模拟用户在编辑器里排好版的规则） */
const SERVER_BODY = '{"from":"server","code":0}';
const PRETTY = `{
    "from": "rule",
    "code": 0,
    "data": {
        "a": 1,
        "b": [
            2,
            3
        ]
    },
    "msg": "ok"
}`;

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/echo')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(SERVER_BODY);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><h1>json roundtrip</h1>
<script>
  window.__res = null;
  // 必须等页面加载完再发请求：document_start 注入的 hook 有时还没就绪，
  // 立刻 fetch 会绕过拦截（测出来就是"规则没命中"的假象）
  addEventListener('load', () => setTimeout(() => {
    fetch('/api/echo').then(r => r.text()).then(t => { window.__res = t; }).catch(e => { window.__res = 'ERR:' + e; });
  }, 400));
</script>`);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const ruleList = (responseText) => [
  {
    summaryText: 'JSON 往返',
    collapseActiveKeys: ['k1'],
    headerClass: '',
    interfaceList: [
      {
        key: 'k1',
        open: true,
        matchType: 'normal',
        matchMethod: '',
        request: '/api/echo',
        requestDes: 'roundtrip',
        replacementMethod: '',
        replacementUrl: '',
        replacementStatusCode: '',
        headers: '',
        requestPayloadText: '',
        responseText,
        language: 'json',
        sseKeepOpen: false,
      },
    ],
  },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-json-'));
const server = await startServer();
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
  const MAIN = `chrome-extension://${extId}/main.html`;
  const panel = await ctx.newPage();
  await panel.setViewportSize({ width: 1200, height: 820 });
  await panel.goto(MAIN, { waitUntil: 'domcontentloaded' });
  await panel.waitForTimeout(800);

  // ---------- 1. 注入到页面：多行 JSON 不能被压缩 ----------
  console.log('\n[1] 注入到页面');
  await seedRules(
    worker,
    ruleList(PRETTY),
    { ajaxToolsSwitchOn: true, ajaxToolsSwitchOnNot200: true, iframeVisible: false },
    panel,
  );
  await panel.waitForTimeout(300);
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__res !== null, null, { timeout: 10000 });
  const served = await page.evaluate(() => window.__res);
  eq('页面拿到的 body 与规则文本一致', served, PRETTY);
  check(
    '规则确实命中（body 里是 rule 不是 server）',
    typeof served === 'string' && served.includes('"from"') && served.includes('rule'),
    String(served).slice(0, 60),
  );
  check(
    '确实是多行（没被压缩）',
    typeof served === 'string' && served.split('\n').length > 1,
    `${String(served).split('\n').length} 行`,
  );

  // ---------- 2~3. 变体编辑器：打开不格式化 / 直接保存不改写 ----------
  console.log('\n[2] 打开变体编辑器（压缩 JSON）');
  await seedRules(worker, ruleList(COMPACT), {}, panel);
  await panel.reload({ waitUntil: 'domcontentloaded' });
  await panel.waitForTimeout(1200);

  // 响应体的真相在响应方案里（规则级扁平字段只是空占位，不再被读写）
  const readStored = () =>
    panel.evaluate(async () => {
      const rule = (await chrome.storage.local.get('ajaxDataList')).ajaxDataList[0].interfaceList[0];
      return rule.responses?.[rule.responses.length - 1]?.responseText;
    });
  // 响应体编辑器入口：变体行铅笔 → 「编辑响应变体」（规则弹窗已不含响应侧）
  const openModal = async () => {
    await panel.locator('.at-variant').first().locator('.ajax-tools-textarea-edit').click();
    await panel.waitForTimeout(1500);
  };
  const modalLines = () => panel.evaluate(() => document.querySelectorAll('.monaco-editor .line-numbers').length);
  const saveModal = async () => {
    await panel.locator('.ajax-tools-modal-footer button', { hasText: /Save|保存/ }).click();
    await panel.waitForTimeout(700);
  };

  await openModal();
  check('打开后不自动格式化（压缩 JSON 仍是 1 行）', (await modalLines()) === 1, `渲染 ${await modalLines()} 行`);
  await saveModal();
  eq('直接 Save 不改写', await readStored(), COMPACT);

  // ---------- 4. 侧栏「≡ 格式化」按钮 ----------
  console.log('\n[3] 侧栏格式化按钮');
  eq('格式化前仍是压缩文本', await readStored(), COMPACT);
  // 方案正文默认收起：先展开，内联编辑器与格式化按钮才在页面里
  await expandVariantBodies(panel);
  await panel
    .locator('.at-code-format', { hasText: /美化 JSON|Beautify|格式化|Format/ })
    .first()
    .click();
  await panel.waitForTimeout(600);
  const afterFormat = await readStored();
  eq('点击后变成多行版本', afterFormat, EXPECT_FORMATTED);

  // ---------- 5. 内联输入原样保存 ----------
  console.log('\n[4] 内联输入');
  const typed = '{"a":1,  "b":[2,3]}';
  const ta = panel.locator('.at-code textarea').first();
  await ta.click();
  // Linux/Windows 用 Control，macOS 用 Meta：写死 Meta 在 CI 上等于没全选
  await panel.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await panel.keyboard.insertText(typed);
  await panel.waitForTimeout(600);
  eq('输入内容原样落库（多余空格不丢）', await readStored(), typed);

  // ---------- 6. 已美化的规则过一遍弹窗 Save ----------
  console.log('\n[5] 已美化规则再保存');
  await seedRules(worker, ruleList(PRETTY), {}, panel);
  await panel.reload({ waitUntil: 'domcontentloaded' });
  await panel.waitForTimeout(1200);
  await openModal();
  const prettyLines = await modalLines();
  check('打开已美化规则显示多行', prettyLines > 1, `${prettyLines} 行`);
  await saveModal();
  eq('二次保存仍逐字节一致', await readStored(), PRETTY);

  await panel.close();
  await page.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
