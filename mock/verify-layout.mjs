#!/usr/bin/env node
/**
 * 布局回归：用 mock 数据把「高度 / 滚动 / 顶部 nav 固定」逐条验一遍。
 *
 * 覆盖四个真实入口：
 *   1. dnr.html 直接打开（标签页）
 *   2. dnr.html 由网页 window.open 打开（= 内容脚本按钮的真实机制）
 *   3. dnr.html 在 Document PiP 的 iframe 里（页内 ⧉ 按钮）
 *   4. main.html 主面板（顶部 nav 必须固定，只有内容区滚）
 *
 * 判定标准：
 *   - 编辑器区域高度 = 窗口高度 - 头部高度（容差 4px），文档本身不能出现纵向滚动；
 *   - 滚轮滚内容时，头部 / nav 的 top 不变，文档 scrollHeight 始终等于视口高；
 *   - PiP 里 iframe 必须撑满 PiP 窗口（曾经退化成 iframe 默认 150px）。
 *
 * 用法：node mock/verify-layout.mjs      # 失败时退出码 1
 * 前置：pnpm build（产物在 .output/chrome-mv3）
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { upgradeGroups } from './ruleFixture.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
// 端口可由环境变量覆盖：并行跑多个套件时避免抢占（默认值保持不变）
const PORT = Number(process.env.PORT || 5199);
// 扩展 ID 随「未打包扩展的加载路径」变化：从 service worker URL 取，别写死
let EXT_ID = '';
let DNR_URL = '';
let MAIN_URL = '';
const TOL = 4;

let failed = 0;
function check(label, actual, expected, tol = TOL) {
  const ok = Math.abs(actual - expected) <= tol;
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}: ${actual}（期望 ${expected}±${tol}）`);
}
function equal(label, actual, expected) {
  const ok = actual === expected;
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}: ${actual}（期望 ${expected}）`);
}

/** 起一个极简页面，用来复现「网页上下文 window.open 扩展页」这条真实路径 */
function startOpenerServer() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><h1>opener</h1>');
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

/** mock 数据：DNR 动态规则（每条 20+ 行，够长出滚动） */
function mockRules(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: i + 1,
    priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-Mock', operation: 'set', value: `v${i}` }] },
    condition: { urlFilter: `||mock-${i}.example.com^`, resourceTypes: ['main_frame', 'xmlhttprequest'] },
  }));
}

/** mock 数据：主面板规则分组 */
function mockGroups(groups, perGroup) {
  return Array.from({ length: groups }, (_, g) => ({
    summaryText: `Mock 分组 ${g + 1}`,
    collapseActiveKeys: Array.from({ length: perGroup }, (_, i) => `k-${g}-${i}`),
    headerClass: '',
    interfaceList: Array.from({ length: perGroup }, (_, i) => ({
      key: `k-${g}-${i}`,
      open: true,
      matchType: 'normal',
      matchMethod: '',
      request: `https://mock-${g}-${i}.example.com/api`,
      requestDes: `规则 ${g}-${i}`,
      replacementMethod: '',
      replacementUrl: '',
      replacementStatusCode: '',
      headers: '',
      requestPayloadText: '',
      responseText: '{"ok":true}',
      language: 'json',
    })),
  }));
}

const measureDnr = (frame) =>
  frame.evaluate(() => {
    const R = (s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), h: Math.round(r.height) };
    };
    const nums = [...document.querySelectorAll('.line-numbers')];
    return {
      innerH: window.innerHeight,
      header: R('.ajax-tools-monaco-editor-header'),
      monaco: R('.monaco-editor'),
      docOver: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      contentTop: document.querySelector('.lines-content')?.style.top ?? '0px',
      lastLine: nums[nums.length - 1]?.textContent ?? null,
    };
  });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-layout-'));
const server = await startOpenerServer();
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
  // ---------- 准备：写入 40 条 mock DNR 规则 ----------
  const extWorker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  EXT_ID = new URL(extWorker.url()).host;
  DNR_URL = `chrome-extension://${EXT_ID}/dnr.html`;
  MAIN_URL = `chrome-extension://${EXT_ID}/main.html`;
  const seeder = await ctx.newPage();
  await seeder.goto(DNR_URL, { waitUntil: 'domcontentloaded' });
  await seeder.waitForTimeout(900);
  const ruleCount = await seeder.evaluate(async (rules) => {
    const old = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: old.map((r) => r.id), addRules: rules });
    return (await chrome.declarativeNetRequest.getDynamicRules()).length;
  }, mockRules(40));
  await seeder.close();
  equal('mock 规则写入条数', ruleCount, 40);

  // ---------- 1. dnr 直接打开 ----------
  console.log('\n[1] dnr.html 直接打开');
  const tab = await ctx.newPage();
  await tab.setViewportSize({ width: 1200, height: 700 });
  await tab.goto(DNR_URL, { waitUntil: 'domcontentloaded' });
  await tab.waitForTimeout(1400);
  let m = await measureDnr(tab);
  check('编辑器高度', m.monaco.h, m.innerH - m.header.h);
  equal('文档纵向溢出', m.docOver, 0);

  const box = await tab.locator('.monaco-editor').first().boundingBox();
  await tab.mouse.move(box.x + 300, box.y + 250);
  await tab.mouse.wheel(0, 500);
  await tab.waitForTimeout(500);
  const after = await measureDnr(tab);
  const moved = after.contentTop !== m.contentTop;
  console.log(`${moved ? '✔' : '✘'} 滚轮能滚内容（lines-content.top ${m.contentTop} → ${after.contentTop}）`);
  if (!moved) {
    failed++;
  }
  equal('滚动后头部 top 不变', after.header.top, m.header.top, 0);
  equal('滚动后文档无溢出', after.docOver, 0);
  await tab.close();

  // ---------- 2. 网页 window.open（内容脚本按钮的真实路径） ----------
  console.log('\n[2] dnr.html 由网页 window.open 打开');
  const web = await ctx.newPage();
  await web.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  const [popup] = await Promise.all([
    web.waitForEvent('popup', { timeout: 8000 }).catch(() => null),
    web.evaluate((u) => {
      window.open(u, '_blank', 'width=820,height=620');
    }, DNR_URL),
  ]);
  if (!popup) {
    console.log('✘ 窗口没打开（chrome-extension 页被拦？）');
    failed++;
  } else {
    await popup.waitForTimeout(1600);
    const api = await popup.evaluate(() => !!chrome?.declarativeNetRequest);
    equal('扩展 API 可用（否则页面只能显示 []）', api, true);
    const p = await measureDnr(popup);
    check('编辑器高度', p.monaco.h, p.innerH - p.header.h);
    equal('文档纵向溢出', p.docOver, 0);
    await popup.close();
  }
  await web.close();

  // ---------- 3. Document PiP ----------
  console.log('\n[3] dnr.html 在 Document PiP iframe 里');
  const pipPage = await ctx.newPage();
  await pipPage.setViewportSize({ width: 1000, height: 700 });
  await pipPage.goto(DNR_URL, { waitUntil: 'domcontentloaded' });
  await pipPage.waitForTimeout(1200);
  pipPage.on('dialog', (d) => d.dismiss().catch(() => {}));
  const pip = await pipPage.evaluate(async () => {
    const api = window.documentPictureInPicture;
    if (!api) return { ok: false, reason: '不支持 documentPictureInPicture' };
    const orig = api.requestWindow.bind(api);
    api.requestWindow = async (o) => {
      const w = await orig(o);
      window.__pip = w;
      return w;
    };
    document.querySelector('[data-testid="pip"]')?.click();
    await new Promise((r) => setTimeout(r, 2200));
    const w = window.__pip;
    if (!w) return { ok: false, reason: '点了 ⧉ 但没拿到 PiP 窗口' };
    const ifr = w.document.querySelector('iframe');
    const r = ifr?.getBoundingClientRect();
    const out = { ok: true, pipH: w.innerHeight, iframeH: r ? Math.round(r.height) : -1 };
    try {
      const d = ifr.contentDocument;
      out.headerH = Math.round(
        d.querySelector('.ajax-tools-monaco-editor-header')?.getBoundingClientRect().height ?? -1,
      );
      out.monacoH = Math.round(d.querySelector('.monaco-editor')?.getBoundingClientRect().height ?? -1);
      out.docOver = d.documentElement.scrollHeight - d.documentElement.clientHeight;
    } catch (e) {
      out.access = String(e);
    }
    return out;
  });
  if (!pip.ok) {
    console.log(`✘ PiP: ${pip.reason}`);
    failed++;
  } else {
    check('iframe 高度 = PiP 窗口高度', pip.iframeH, pip.pipH, 2);
    check('PiP 内编辑器高度', pip.monacoH, pip.pipH - pip.headerH);
    equal('PiP 内文档无溢出', pip.docOver, 0);
  }
  await pipPage.close();

  // ---------- 4. main.html：nav 固定 ----------
  console.log('\n[4] main.html 顶部 nav 固定');
  const main = await ctx.newPage();
  await main.setViewportSize({ width: 900, height: 620 });
  await main.goto(MAIN_URL, { waitUntil: 'domcontentloaded' });
  await main.waitForTimeout(600);
  await main.evaluate((list) => chrome.storage.local.set({ ajaxDataList: list }), upgradeGroups(mockGroups(6, 6)));
  await main.reload({ waitUntil: 'domcontentloaded' });
  await main.waitForTimeout(1400);
  const navStart = await main.evaluate(() => {
    const R = (s) => {
      const e = document.querySelector(s);
      const r = e.getBoundingClientRect();
      return { top: Math.round(r.top), h: Math.round(r.height) };
    };
    const body = document.querySelector('.ajax-tools-iframe-body');
    return {
      nav: R('.ajax-tools-iframe-action'),
      body: R('.ajax-tools-iframe-body'),
      scrollable: body.scrollHeight - body.clientHeight,
      docOver: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    };
  });
  equal('nav 贴顶', navStart.nav.top, 0, 0);
  equal('nav 底边 = 内容区顶边', navStart.nav.h, navStart.body.top, 1);
  console.log(`${navStart.scrollable > 200 ? '✔' : '✘'} mock 内容可滚（${navStart.scrollable}px）`);
  if (navStart.scrollable <= 200) {
    failed++;
  }

  await main.evaluate(() => {
    const el = document.querySelector('.ajax-tools-iframe-body');
    el.scrollTop = el.scrollHeight;
  });
  await main.waitForTimeout(400);
  const navEnd = await main.evaluate(() => {
    const R = (s) => Math.round(document.querySelector(s).getBoundingClientRect().top);
    const body = document.querySelector('.ajax-tools-iframe-body');
    return {
      navTop: R('.ajax-tools-iframe-action'),
      bodyTop: R('.ajax-tools-iframe-body'),
      scrollTop: Math.round(body.scrollTop),
      docOver: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      winScrollY: Math.round(window.scrollY),
    };
  });
  equal('内容滚到底后 nav top', navEnd.navTop, navStart.nav.top, 0);
  equal('内容滚到底后内容区 top', navEnd.bodyTop, navStart.body.top, 0);
  equal('文档没有跟着滚', navEnd.docOver, 0);
  equal('window.scrollY', navEnd.winScrollY, 0);
  await main.close();

  // ---------- 5. 分组级折叠：折叠后只保留组头，状态跨刷新持久化 ----------
  console.log('\n[5] 分组级折叠');
  // 先通过 service worker 写 storage，再开页面：避免页面 onMounted 的迁移写回
  // 与测试写入竞态（先读旧列表、再覆盖新列表）。
  const sw = ctx.serviceWorkers()[0];
  await sw.evaluate(async (list) => chrome.storage.local.set({ ajaxDataList: list }), upgradeGroups(mockGroups(3, 4)));
  const groupPage = await ctx.newPage();
  await groupPage.setViewportSize({ width: 900, height: 620 });
  await groupPage.goto(MAIN_URL, { waitUntil: 'domcontentloaded' });
  await groupPage.waitForTimeout(1000);

  equal('分组数', await groupPage.locator('.at-group-toggle').count(), 3);
  await groupPage.locator('.at-group-toggle').evaluateAll((els) => els.forEach((el) => el.click()));
  await groupPage.waitForTimeout(500);
  const collapsedView = await groupPage.evaluate(() => ({
    rows: document.querySelectorAll('.ajax-tools-rule-row1').length,
    headers: document.querySelectorAll('.ajax-tools-iframe-body-header').length,
    allCollapsed: [...document.querySelectorAll('.ajax-tools-group')].every((el) =>
      el.classList.contains('is-collapsed'),
    ),
  }));
  equal('折叠后规则行数量', collapsedView.rows, 0);
  equal('折叠后组头数量', collapsedView.headers, 3);
  equal('分组均带 is-collapsed', collapsedView.allCollapsed, true);

  const collapsedStored = await groupPage.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return (ajaxDataList ?? []).every((g) => g.collapsed === true);
  });
  equal('折叠状态已落库', collapsedStored, true);

  await groupPage.reload({ waitUntil: 'domcontentloaded' });
  await groupPage.waitForTimeout(900);
  equal('刷新后仍只显示组头', await groupPage.locator('.ajax-tools-rule-row1').count(), 0);
  await groupPage.locator('.at-group-toggle').first().click();
  await groupPage.waitForTimeout(500);
  equal('展开首组后规则行数量', await groupPage.locator('.ajax-tools-rule-row1').count(), 4);
  await groupPage.close();

  // ---------- 6. Document PiP（独立窗口）：不能把宿主页样式搬进去 ----------
  console.log('\n[6] Document PiP 独立窗口');
  const pipHost = await ctx.newPage();
  await pipHost.setViewportSize({ width: 1200, height: 800 });
  await pipHost.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  // 模拟"重样式站点"：旧实现会把宿主页的 html/body 规则一起抄进 PiP，
  // 于是 iframe 被 min-width 撑到 980px，右对齐的按钮全部被裁掉。
  await pipHost.addStyleTag({ content: 'html, body { min-width: 980px !important; }' });
  await pipHost.waitForSelector('.ajax-interceptor-container', { timeout: 10000 });
  const worker = ctx.serviceWorkers()[0];
  const tabId = await worker.evaluate(async (origin) => {
    const tabs = await chrome.tabs.query({ url: `${origin}/*` });
    return tabs[0]?.id ?? null;
  }, `http://127.0.0.1:${PORT}`);
  if (tabId) {
    await worker.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'iframeToggle', iframeVisible: true }), tabId);
    await pipHost.waitForTimeout(600);
  }
  // 动作条按钮顺序：缩放 / 停靠 / 画中画 / 主题 / DNR / 新标签页 / 讨论区 / 关闭
  await pipHost.locator('.abar-icon').nth(2).click();
  await pipHost.waitForTimeout(2600);
  const pipInfo = await pipHost.evaluate(() => {
    const api = window.documentPictureInPicture;
    const w = api && api.window;
    if (!w) return { error: 'no-pip-window' };
    const ifr = w.document.querySelector('iframe');
    const r = ifr?.getBoundingClientRect();
    return {
      pipW: w.innerWidth,
      pipH: w.innerHeight,
      ifrW: r ? Math.round(r.width) : -1,
      ifrH: r ? Math.round(r.height) : -1,
      src: ifr?.src ?? '',
      styles: w.document.querySelectorAll('link[rel=stylesheet], style').length,
      bodyMinWidth: getComputedStyle(w.document.body).minWidth,
    };
  });
  if (pipInfo.error) {
    console.log(`✘ PiP: 打不开（${pipInfo.error}）`);
    failed++;
  } else {
    check('PiP 内 iframe 宽度 = 窗口宽度', pipInfo.ifrW, pipInfo.pipW, 1);
    check('PiP 内 iframe 高度 = 窗口高度', pipInfo.ifrH, pipInfo.pipH, 1);
    equal('iframe 带 pip=1（重载后也能判定独立窗口）', /pip=1/.test(pipInfo.src), true);
    equal('没有把宿主页样式搬进 PiP', pipInfo.bodyMinWidth === '0px' && pipInfo.styles <= 2, true);
  }
  await pipHost.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
