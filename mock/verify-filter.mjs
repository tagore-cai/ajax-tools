#!/usr/bin/env node
/**
 * 页面正则过滤验证（组级 / 条目级）。
 *
 * 生效条件应当是四项串联：
 *   全局开关 && 组「页面 URL」正则命中 && 条目「页面 URL」正则命中 && request 命中请求 URL
 *
 * 用真浏览器 + 真扩展跑：服务端固定返回 {"from":"server"}，规则固定返回 {"from":"rule"}，
 * 页面里 fetch 后读到的 body 就能判定「到底有没有被拦截改写」。
 *
 * 用法：node mock/verify-filter.mjs      # 失败退出码 1
 * 前置：pnpm build
 */

import fs from 'node:fs';
import http from 'node:http';
import { upgradeGroups } from './ruleFixture.mjs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
// 端口可由环境变量覆盖：并行跑多个套件时避免抢占（默认值保持不变）
const PORT = Number(process.env.PORT || 5196);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const SERVER_BODY = '{"from":"server"}';
const RULE_BODY = '{"from":"rule"}';

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/echo')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(SERVER_BODY);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><h1>filter</h1>
<script>
  window.__res = null;
  addEventListener('load', () => setTimeout(() => {
    fetch('/api/echo').then(r => r.text()).then(t => { window.__res = t; }).catch(e => { window.__res = 'ERR:' + e; });
  }, 400));
</script>`);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

/** 组级 / 条目级过滤 + 开关，组合出各种场景 */
const buildList = (opts) => [
  {
    summaryText: 'filter group',
    collapseActiveKeys: [],
    headerClass: '',
    ...(opts.groupFilter !== undefined ? { pageUrlFilter: opts.groupFilter } : {}),
    interfaceList: [
      {
        key: 'f1',
        open: true,
        matchType: 'normal',
        matchMethod: '',
        request: opts.request ?? '/api/echo',
        requestDes: 'filter',
        replacementMethod: '',
        replacementUrl: '',
        replacementStatusCode: '',
        headers: '',
        requestPayloadText: '',
        responseText: RULE_BODY,
        language: 'json',
        ...(opts.itemFilter !== undefined ? { pageUrlFilter: opts.itemFilter } : {}),
      },
    ],
  },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-filter-'));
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
  const page = await ctx.newPage();
  await page.goto(`${ORIGIN}/page-a`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);

  /** 写入规则并重新加载页面，返回页面实际拿到的 body */
  const run = async (list, pathName = '/page-a', switchOn = true) => {
    await worker.evaluate(
      async ([l, on]) => {
        await chrome.storage.local.set({ ajaxDataList: l, ajaxToolsSwitchOn: on, ajaxToolsSwitchOnNot200: true });
      },
      [upgradeGroups(list), switchOn],
    );
    await page.goto(`${ORIGIN}${pathName}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__res !== null, null, { timeout: 10000 });
    return page.evaluate(() => window.__res);
  };

  // 0) 基线：无过滤 → 必须命中
  let body = await run(buildList({}));
  check('无过滤时命中改写', body === RULE_BODY, body);

  // 1) 组级过滤不命中 → 不拦截
  body = await run(buildList({ groupFilter: '^https://never\\.example/' }));
  check('组页面正则不命中 → 放行原响应', body === SERVER_BODY, body);

  // 2) 组级过滤命中 → 拦截
  body = await run(buildList({ groupFilter: `^${ORIGIN.replace(/\./g, '\\.')}/` }));
  check('组页面正则命中 → 改写', body === RULE_BODY, body);

  // 3) 条目级过滤不命中 → 不拦截
  body = await run(buildList({ itemFilter: '/nomatch/' }));
  check('条目页面正则不命中 → 放行', body === SERVER_BODY, body);

  // 4) 条目级过滤命中 → 拦截（用 /pattern/ 写法）
  body = await run(buildList({ itemFilter: '/page-a/' }));
  check('条目页面正则命中（/pattern/ 写法）→ 改写', body === RULE_BODY, body);

  // 5) 组命中 + 条目不命中 → 仍然放行（两层是与关系）
  body = await run(
    buildList({
      groupFilter: `^${ORIGIN.replace(/\./g, '\\.')}/`,
      itemFilter: '/another-page/',
    }),
  );
  check('组命中但条目不命中 → 放行', body === SERVER_BODY, body);

  // 6) 换到不匹配的页面路径 → 放行
  body = await run(buildList({ itemFilter: '/page-a/' }), '/page-b');
  check('访问页面换了、正则不命中 → 放行', body === SERVER_BODY, body);

  // 7) 全局开关关闭 → 放行
  body = await run(buildList({}), '/page-a', false);
  check('全局开关关闭 → 放行', body === SERVER_BODY, body);

  // 8) request 不命中 → 放行（原有语义不能被改坏）
  body = await run(buildList({ request: '/api/other' }));
  check('request 不命中请求 URL → 放行', body === SERVER_BODY, body);

  await page.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
