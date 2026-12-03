#!/usr/bin/env node
/**
 * 备份包（zip）往返验证。
 *
 *   1. 造数据：2 条规则（其中 1 条引用 IDB 二进制）+ 一组设置
 *   2. 「导出备份」勾选全项 → 下载 zip，校验 zip 结构与内含文件
 *   3. 清空规则 / 把设置改成相反值 / 删掉 IDB 记录
 *   4. 「导入」这个 zip → 规则、设置、二进制全部恢复
 *
 * 用法：node mock/verify-backup.mjs      # 失败退出码 1
 * 前置：pnpm build
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const DB_NAME = 'ajax-tools-response-cache';
const BIN_KEY = 'bin-verify-1';

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}

const rules = [{
  summaryText: '备份测试', collapseActiveKeys: ['r1', 'r2'], headerClass: '',
  interfaceList: [
    { key: 'r1', open: true, matchType: 'normal', matchMethod: '', request: '/api/a', requestDes: '普通规则',
      replacementMethod: '', replacementUrl: '', replacementStatusCode: '', headers: '', requestPayloadText: '',
      responseText: '{"a":1}', language: 'json' },
    { key: 'r2', open: true, matchType: 'normal', matchMethod: '', request: '/api/bin', requestDes: '二进制规则',
      replacementMethod: '', replacementUrl: '', replacementStatusCode: '', headers: '', requestPayloadText: '',
      responseText: '', language: 'binary', binaryKey: BIN_KEY },
  ],
}];
const SETTINGS_A = { ajaxToolsSwitchOn: false, ajaxToolsSkin: 'dark', unetworkMergeWindow: 3000, ajaxToolsLocale: 'zh' };
const SETTINGS_B = { ajaxToolsSwitchOn: true, ajaxToolsSkin: 'light', unetworkMergeWindow: 1500, ajaxToolsLocale: 'en' };

// 端口可由环境变量覆盖：并行跑多个套件时避免抢占（默认值保持不变）
const PORT = Number(process.env.PORT || 5195);
const SERVER_JSON = '{"from":"server"}';

/** 导入之后要真的发一次请求，确认规则不是「只是存进了 storage」 */
function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/a')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(SERVER_JSON);
      return;
    }
    if (req.url?.startsWith('/api/bin')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end('server-binary');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><h1>backup verify</h1>
<script>
  window.__a = null;
  window.__binLen = null;
  addEventListener('load', () => setTimeout(() => {
    fetch('/api/a').then(r => r.text()).then(t => { window.__a = t; }).catch(e => { window.__a = 'ERR:' + e; });
    fetch('/api/bin').then(r => r.arrayBuffer()).then(b => { window.__binLen = b.byteLength; }).catch(e => { window.__binLen = 'ERR:' + e; });
  }, 500));
</script>`);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-backup-'));
const server = await startServer();
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: process.env.HEADLESS !== '0',
  args: ['--no-first-run', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--enable-unsafe-extension-debugging'],
});

try {
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(worker.url()).host;
  const page = await ctx.newPage();
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  await page.setViewportSize({ width: 1100, height: 820 });
  await page.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);

  await worker.evaluate(async (r) => chrome.storage.local.set({ ajaxDataList: r }), rules);
  await worker.evaluate(async (s) => chrome.storage.local.set(s), SETTINGS_A);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);

  const openMenuTo = async (pattern) => {
    const opt = page.locator('.n-dropdown-option-body__label').filter({ hasText: pattern }).first();
    for (let i = 0; i < 4; i++) {
      await page.locator('[data-testid="main-menu"]').click();
      try {
        await opt.waitFor({ state: 'visible', timeout: 1500 });
        await opt.click();
        await page.waitForTimeout(600);
        return;
      } catch { /* 重试 */ }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    throw new Error(`菜单项打不开：${pattern}`);
  };

  // 先开一次导出弹窗：它会 listAllEntries()，顺带把 IDB 建好
  await openMenuTo(/导出备份|Export backup/);
  check('导出弹窗打开', await page.locator('.at-backup-list').count() === 1, '');
  await page.locator('.n-modal .ajax-tools-modal-footer button').first().click(); // 取消
  await page.waitForTimeout(300);

  // 往 IDB 放一条二进制记录（模拟用户选过本地文件）
  const putBlob = await page.evaluate(async ([dbName, key]) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const now = Date.now();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('entries', 'readwrite');
      tx.objectStore('entries').put({
        key, type: 'blob', blob: new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'application/octet-stream' }),
        hostname: 'h', ruleKey: 'r2', mime: 'application/octet-stream', url: '',
        createdAt: now, lastAccessed: now, persisted: true,
      });
      tx.oncomplete = () => resolve(null);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  }, [DB_NAME, BIN_KEY]);
  check('IDB 二进制已写入', putBlob === true, '');

  // ---- 导出 ----
  await openMenuTo(/导出备份|Export backup/);
  // naive-ui 的 n-checkbox 不是原生 input，勾选状态看 class
  const binChecked = (await page.locator('.at-backup-item').nth(2).locator('.n-checkbox.n-checkbox--checked').count()) > 0;
  check('有二进制时默认勾选', binChecked, '');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator('.n-modal .ajax-tools-modal-footer button').last().click(),
  ]);
  const zipPath = path.join(tmp, 'backup.zip');
  await download.saveAs(zipPath);
  const bytes = fs.readFileSync(zipPath);
  check('下载的是 zip（PK 头）', bytes[0] === 0x50 && bytes[1] === 0x4b, bytes.subarray(0, 2).toString('hex'));
  const asText = bytes.toString('latin1');
  check('包里有 manifest.json', asText.includes('manifest.json'), '');
  check('包里有 rules.json / settings.json', asText.includes('rules.json') && asText.includes('settings.json'), '');
  check('包里有二进制条目', asText.includes('binaries/'), '');
  const exportToast = await page.locator('.at-toast').first().innerText().catch(() => '');
  check('导出提示包含内容摘要', /备份已导出|Backup exported/.test(exportToast), exportToast);

  // ---- 清空后再导入 ----
  await worker.evaluate(async (s) => chrome.storage.local.set({ ajaxDataList: [], ...s }), SETTINGS_B);
  await page.evaluate(async (dbName) => {
    const db = await new Promise((resolve) => { const req = indexedDB.open(dbName); req.onsuccess = () => resolve(req.result); });
    await new Promise((resolve) => {
      const tx = db.transaction('entries', 'readwrite');
      tx.objectStore('entries').clear();
      tx.oncomplete = () => resolve(null);
    });
    db.close();
  }, DB_NAME);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.at-topbar', { timeout: 10000 });
  await page.waitForTimeout(1500);

  // 规则清空后处于空状态，直接用空状态里的「导入」按钮（比走下拉菜单稳定）
  await page.locator('.at-empty .n-button', { hasText: /导入|Import/ }).first().click();
  await page.waitForTimeout(600);
  await page.locator('.at-har-drop input[type=file]').setInputFiles(zipPath);
  await page.waitForTimeout(300);
  // ImportJsonModal 的 footer 没有 ajax-tools-modal-footer class，用卡片 footer 定位
  await page.locator('.n-card__footer button').last().click();
  await page.waitForTimeout(1800);

  const restored = await worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    return {
      rules: (all.ajaxDataList ?? []).reduce((n, g) => n + (g.interfaceList?.length ?? 0), 0),
      binaryKey: all.ajaxDataList?.[0]?.interfaceList?.[1]?.binaryKey,
      switchOn: all.ajaxToolsSwitchOn,
      skin: all.ajaxToolsSkin,
      window: all.unetworkMergeWindow,
      locale: all.ajaxToolsLocale,
    };
  });
  check('规则恢复（2 条）', restored.rules === 2, String(restored.rules));
  check('binaryKey 恢复', restored.binaryKey === BIN_KEY, String(restored.binaryKey));
  check('设置恢复（开关/皮肤/窗口/语言）',
    restored.switchOn === false && restored.skin === 'dark' && restored.window === 3000 && restored.locale === 'zh',
    JSON.stringify(restored));

  const blobBack = await page.evaluate(async ([dbName, key]) => {
    const db = await new Promise((resolve) => { const req = indexedDB.open(dbName); req.onsuccess = () => resolve(req.result); });
    const rec = await new Promise((resolve) => {
      const tx = db.transaction('entries', 'readonly');
      const req = tx.objectStore('entries').get(key);
      req.onsuccess = () => resolve(req.result);
    });
    db.close();
    return rec ? { size: rec.blob?.size ?? 0, type: rec.type } : null;
  }, [DB_NAME, BIN_KEY]);
  check('二进制回到 IDB（5 字节）', blobBack?.size === 5 && blobBack?.type === 'blob', JSON.stringify(blobBack));
  const restoreToast = await page.locator('.at-toast').first().innerText().catch(() => '');
  check('恢复提示出现', /备份已恢复|Backup restored/.test(restoreToast), restoreToast);

  await page.close();
  // ---- 导入的规则是否真的能拦截（不是"只进了 storage"）----
  await worker.evaluate(async () => chrome.storage.local.set({ ajaxToolsSwitchOn: true }));
  const live = await ctx.newPage();
  await live.goto(`http://127.0.0.1:${PORT}/page`, { waitUntil: 'domcontentloaded' });
  await live.waitForFunction(() => window.__a !== null && window.__binLen !== null, null, { timeout: 12000 });
  const liveResult = await live.evaluate(() => ({ a: window.__a, binLen: window.__binLen }));
  check('导入的 JSON 规则真的生效', liveResult.a === '{"a":1}', String(liveResult.a).slice(0, 40));
  check('导入的二进制规则真的生效（5 字节）', liveResult.binLen === 5, String(liveResult.binLen));
  await live.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
