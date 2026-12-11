#!/usr/bin/env node
/**
 * 双通道规则专项回归（2026-12）。
 *
 * 覆盖三层：
 *   1. 归一化 / 落库：老数据补齐通道开关与请求变体，策略字段按内容推断
 *   2. 面板 UI：两条通道独立折叠 + 总开关、策略标签切换
 *   3. 端到端行为：静态短路（不发真实请求，用 /__log 证明）、脚本基于真实、
 *      只改请求（响应零触碰）、链式（改请求 + 脚本加工真实响应）、全关透传
 *
 * 用法：node mock/verify-dual-channel.mjs
 * 前置：pnpm build（产物在 .output/chrome-mv3）
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/usr/bin/chromium';
const PORT = Number(process.env.PORT || 5188);
const BASE = `http://localhost:${PORT}`;

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + name + (detail ? '：' + detail : ''));
};
const eq = (name, actual, expected) => check(name, actual === expected, `${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`);

/* ------------------------------------------------------------------ 服务 */

const ping = async () => {
  try {
    return (await fetch(`${BASE}/__ping`, { signal: AbortSignal.timeout(800) })).ok;
  } catch {
    return false;
  }
};

let server;
if (!(await ping())) {
  server = spawn(process.execPath, [path.resolve('mock/server.mjs')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60 && !(await ping()); i += 1) await new Promise((r) => setTimeout(r, 200));
}
if (!(await ping())) {
  console.error('mock 服务未就绪：' + BASE);
  process.exit(1);
}

const readLog = async () => (await fetch(`${BASE}/__log`)).json();
const clearLog = () => fetch(`${BASE}/__log/clear`);

/* ------------------------------------------------------------------ 浏览器 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-channel-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(worker.url()).host;

const seed = (rules) => worker.evaluate(async (list) => {
  await chrome.storage.local.set({
    ajaxDataList: [{
      summaryText: '订单',
      // 展开所有规则：通道体只在展开后渲染
      collapseActiveKeys: list.map((r) => r.key),
      headerClass: 'ajax-tools-color-blue',
      pageUrlFilter: '',
      interfaceList: list,
    }],
    ajaxToolsLocale: 'zh',
    ajaxToolsSkin: 'light',
    ajaxToolsPageUrl: 'https://shop.example.com/order',
    ajaxToolsSwitchOn: true,
  });
}, rules);

const readRules = async () => {
  const list = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
  return list[0]?.interfaceList ?? [];
};

/** 老数据形状：只有扁平字段，没有任何双通道字段 */
const legacyRule = (overrides = {}) => ({
  key: 'r1', open: true, matchType: 'normal', matchMethod: '',
  request: '/api/json/simple', requestDes: '订单', alias: '订单',
  sourceUrl: 'https://api.example.com/api/json/simple',
  replacementMethod: '', replacementUrl: '', replacementStatusCode: '',
  headers: '', requestPayloadText: '', responseText: '{"code":0}', language: 'json',
  ...overrides,
});

/* ================================================================ 1. 归一化 */

console.log('\n[1] 老数据归一化（零迁移）');
{
  const legacy = legacyRule({ replacementUrl: '/api/rewritten', headers: '{"x-test":"1"}' });
  await seed([legacy]);
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);

  // 归一化只发生在内存（读时补齐），所以先在 UI 上验，再靠一次开关操作落库验存储
  check('行头出现 REQ 徽标', await page.locator('.at-channel-chip.is-req').count() === 1);
  eq('两条通道头都渲染', await page.locator('.at-channel').count(), 2);
  eq('请求通道里有 1 条变体', await page.locator('.at-req-variant').count(), 1);
  eq('请求变体回显原替换 URL', await page.locator('.at-req-input').first().inputValue(), '/api/rewritten');
  eq('静态响应体的策略标签', (await page.locator('.at-strategy-chip').first().innerText()).trim(), '静态短路');

  // 请求通道关→开：触发一次落库，顺便验证「开通道自动补变体」不会重复补
  const reqSwitch = page.locator('.at-channel-req .at-channel-head .n-switch').first();
  await reqSwitch.click();
  await page.waitForTimeout(600);
  await reqSwitch.click();
  await page.waitForTimeout(700);
  let [rule] = await readRules();
  eq('请求通道落库为开', rule?.requestModifyOn, true);
  eq('响应通道落库为开', rule?.responseModifyOn, true);
  eq('请求变体落库 1 条', rule?.requestVariants?.length, 1);
  eq('归一化保留原替换 URL', rule?.requestVariants?.[0]?.replacementUrl, '/api/rewritten');
  eq('静态响应体落库为 static', rule?.responses?.[0]?.strategy, 'static');
  await page.close();
}

/* ================================================================ 2. 面板 UI */

console.log('\n[2] 通道开关与策略标签');
{
  // 脚本形式的响应：应推断为 script-real（老行为：发真实请求再加工）
  const scriptRule = legacyRule({
    key: 'r2',
    responseText: 'return { __mock: "script" }',
    language: 'javascript',
  });
  await seed([scriptRule]);
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);

  let [rule] = await readRules();
  // 归一化只在内存，先看 UI 上推断出的策略标签
  eq('脚本响应体的策略标签', (await page.locator('.at-strategy-chip').first().innerText()).trim(), '脚本基于真实');

  // 响应通道总开关：关掉后变体表隐藏，落库为 false
  const resSwitch = page.locator('.at-channel-res .at-channel-head .n-switch').first();
  await resSwitch.click();
  await page.waitForTimeout(600);
  [rule] = await readRules();
  eq('响应通道关闭落库', rule?.responseModifyOn, false);
  eq('响应通道关闭后变体表隐藏', await page.locator('.at-variant').count(), 0);
  check('行头出现「响应未改写」徽标', await page.locator('.at-channel-chip.is-off').count() === 1);
  await resSwitch.click();
  await page.waitForTimeout(600);
  [rule] = await readRules();
  eq('响应通道恢复落库', rule?.responseModifyOn, true);
  check('变体表恢复渲染', await page.locator('.at-variant').count() === 1);

  // 请求通道总开关：打开后自动补一条请求变体
  const reqSwitch = page.locator('.at-channel-req .at-channel-head .n-switch').first();
  await reqSwitch.click();
  await page.waitForTimeout(700);
  [rule] = await readRules();
  eq('请求通道打开落库', rule?.requestModifyOn, true);
  eq('打开请求通道自动补一条变体', rule?.requestVariants?.length, 1);
  check('请求改写字段出现', await page.locator('.at-req-variant').count() === 1);

  // 策略标签：脚本变体可点，脚本短路 ↔ 脚本基于真实
  const chip = page.locator('.at-strategy-chip').first();
  const before = (await chip.innerText()).trim();
  await chip.click();
  await page.waitForTimeout(600);
  [rule] = await readRules();
  const after = (await page.locator('.at-strategy-chip').first().innerText()).trim();
  check('点策略标签切换策略', before !== after, `${before} → ${after}`);
  eq('切换后落库为 script', rule?.responses?.[0]?.strategy, 'script');
  await page.locator('.at-strategy-chip').first().click();
  await page.waitForTimeout(600);
  [rule] = await readRules();
  eq('再点回 script-real', rule?.responses?.[0]?.strategy, 'script-real');
  await page.close();
}

/* ================================================================ 3. 端到端 */

console.log('\n[3] 端到端：短路 / 真实 / 改请求 / 链式');
{
  // 路径用互不包含的 token，避免 normal（包含匹配）互相串规则
  const rules = [
    // 静态短路：不发真实请求
    legacyRule({
      key: 'e-static', request: '/api/json/simple?sc=static',
      responseText: '{"__mock":"static"}',
    }),
    // 脚本基于真实：发真实请求，脚本读 originalResponse 加工
    legacyRule({
      key: 'e-script', request: '/api/json/simple?sc=script',
      language: 'javascript',
      responseText: 'return { __mock: "script-real", realName: JSON.parse(args.originalResponse).data.name }',
    }),
    // 只改请求：响应零触碰
    legacyRule({
      key: 'e-req', request: '/api/json/simple?sc=reqsrc',
      replacementStatusCode: '201',
      responseModifyOn: false,
      requestModifyOn: true,
      requestVariants: [{
        id: 'rv-req', open: true, conditions: [], conditionMode: 'all',
        replacementUrl: `${BASE}/api/json/simple?sc=reqdst`,
      }],
    }),
    // 链式：改请求 + 脚本加工真实响应；响应变体按**改后** query 分流
    legacyRule({
      key: 'e-chain', request: '/api/json/simple?sc=chainsrc',
      language: 'javascript',
      responseText: 'return { __mock: "chain", realName: JSON.parse(args.originalResponse).data.name }',
      requestModifyOn: true,
      requestVariants: [{
        id: 'rv-chain', open: true, conditions: [], conditionMode: 'all',
        replacementUrl: `${BASE}/api/json/simple?sc=chaindst`,
      }],
      responses: [
        {
          id: 'v-chain-hit', name: '改后参数命中', open: true, conditionMode: 'all',
          conditions: [{ id: 'c-chain', field: 'query', key: 'sc', op: 'eq', value: 'chaindst' }],
          responseText: 'return { __mock: "chain-hit", realName: JSON.parse(args.originalResponse).data.name }',
          language: 'javascript',
          strategy: 'script-real',
        },
        {
          id: 'v-chain-miss', name: '兜底', open: true, conditionMode: 'all', conditions: [],
          responseText: 'return { __mock: "chain-miss" }',
          language: 'javascript',
          strategy: 'script-real',
        },
      ],
    }),
    // 脚本短路（显式 strategy）：必须不发真实请求 —— 曾经 applyVariant 漏带 strategy，
    // 引擎退回按内容推断（脚本 → script-real），用户选的短路被静默忽略
    legacyRule({
      key: 'e-scriptshort', request: '/api/json/simple?sc=shortcut',
      language: 'javascript',
      responseText: 'return { __mock: "script-short" }',
      responses: [{
        id: 'v-short', open: true, conditions: [], conditionMode: 'all',
        responseText: 'return { __mock: "script-short" }',
        language: 'javascript',
        strategy: 'script',
      }],
    }),
    // 全关：请求与响应都不动
    legacyRule({ key: 'e-off', request: '/api/json/simple?sc=passthrough', responseModifyOn: false }),
  ];
  // legacyRule 里的 responseVariants 是给上面那行占位的，删掉避免污染落库
  for (const rule of rules) delete rule.responseVariants;

  await seed(rules);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ajaxToolsPageScript === true, null, { timeout: 10000 });
  await page.waitForTimeout(500);

  const grab = async (token) => page.evaluate(async (t) => {
    const res = await fetch(`/api/json/simple?sc=${t}`, { headers: { 'x-mock-header': 'probe' } });
    return { status: res.status, body: await res.text() };
  }, token);

  await clearLog();

  // 静态短路
  const stat = await grab('static');
  check('静态短路：响应体是 mock 数据', stat.body.includes('"__mock":"static"'), stat.body.slice(0, 120));
  let log = await readLog();
  eq('静态短路：没有发出真实请求', log.entries.filter((e) => e.query.includes('sc=static')).length, 0);

  // 脚本基于真实
  const scripted = await grab('script');
  check('脚本基于真实：读到真实数据', scripted.body.includes('real-server'), scripted.body.slice(0, 160));
  log = await readLog();
  eq('脚本基于真实：确实发了真实请求', log.entries.filter((e) => e.query.includes('sc=script')).length, 1);

  // 脚本短路（显式 strategy）
  await clearLog();
  const shortScript = await grab('shortcut');
  check('脚本短路：响应体由脚本生成', shortScript.body.includes('"__mock":"script-short"'), shortScript.body.slice(0, 160));
  log = await readLog();
  eq('脚本短路：没有发出真实请求', log.entries.filter((e) => e.query.includes('sc=shortcut')).length, 0);

  // 只改请求
  await clearLog();
  const reqOnly = await grab('reqsrc');
  check('只改请求：响应是真实响应', reqOnly.body.includes('"real-server"'), reqOnly.body.slice(0, 160));
  eq('只改请求：状态码未被改写（响应零触碰）', reqOnly.status, 200);
  log = await readLog();
  eq('只改请求：服务端收到改写后的 URL', log.entries.filter((e) => e.query.includes('sc=reqdst')).length, 1);
  eq('只改请求：原始 URL 没有发出去', log.entries.filter((e) => e.query.includes('sc=reqsrc')).length, 0);

  // 链式
  await clearLog();
  const chain = await grab('chainsrc');
  check('链式：脚本加工了真实响应', chain.body.includes('"__mock":"chain-hit"') && chain.body.includes('real-server'), chain.body.slice(0, 160));
  check('链式：响应变体按改后 query 分流', chain.body.includes('chain-hit') && !chain.body.includes('chain-miss'), chain.body.slice(0, 160));
  log = await readLog();
  eq('链式：服务端收到改写后的 URL', log.entries.filter((e) => e.query.includes('sc=chaindst')).length, 1);

  // 全关透传
  await clearLog();
  const off = await grab('passthrough');
  check('全关：响应原样返回', off.body.includes('"real-server"'), off.body.slice(0, 160));
  eq('全关：状态码保持真实', off.status, 200);

  await page.close();
}

/* ------------------------------------------------------------------ 收尾 */

await ctx.close();
if (server) server.kill();
fs.rmSync(tmp, { recursive: true, force: true });

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过${failed.length ? `，${failed.length} 项失败` : ''}`);
if (failed.length) process.exitCode = 1;
