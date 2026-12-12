#!/usr/bin/env node
/**
 * 备份包（zip）往返验证。
 *
 *   1. 造数据：3 条规则（1 条引用规则级二进制，1 条只引用变体里的二进制）+ 一组设置
 *      —— 二进制既可以挂在规则上，也可以只挂在某个变体上，两种都要能备份回来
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
import { upgradeGroups } from './ruleFixture.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const DB_NAME = 'ajax-tools-response-cache';
const BIN_KEY = 'bin-verify-1';
/** 只挂在**变体**上的二进制 key：规则级扁平字段里没有。曾经备份只读扁平字段 → 这条永远丢 */
const VAR_BIN_KEY = 'bin-variant-only';

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}

const rules = [
  {
    summaryText: '备份测试',
    collapseActiveKeys: ['r1', 'r2'],
    headerClass: '',
    interfaceList: [
      {
        key: 'r1',
        open: true,
        matchType: 'normal',
        matchMethod: '',
        request: '/api/a',
        requestDes: '普通规则',
        replacementMethod: '',
        replacementUrl: '',
        replacementStatusCode: '',
        headers: '',
        requestPayloadText: '',
        responseText: '{"a":1}',
        language: 'json',
      },
      {
        key: 'r2',
        open: true,
        matchType: 'normal',
        matchMethod: '',
        request: '/api/bin',
        requestDes: '二进制规则',
        replacementMethod: '',
        replacementUrl: '',
        replacementStatusCode: '',
        headers: '',
        requestPayloadText: '',
        responseText: '',
        language: 'binary',
        binaryKey: BIN_KEY,
      },
      {
        key: 'r3',
        open: true,
        matchType: 'normal',
        matchMethod: '',
        request: '/api/vbin',
        requestDes: '变体二进制规则',
        replacementMethod: '',
        replacementUrl: '',
        replacementStatusCode: '',
        headers: '',
        requestPayloadText: '',
        responseText: '',
        language: 'json',
        responses: [
          {
            id: 'v1',
            name: '默认响应',
            open: true,
            conditions: [],
            conditionMode: 'all',
            responseText: '',
            language: 'binary',
            binaryKey: VAR_BIN_KEY,
          },
        ],
      },
    ],
  },
];
const SETTINGS_A = {
  ajaxToolsSwitchOn: false,
  ajaxToolsSkin: 'dark',
  unetworkMergeWindow: 3000,
  ajaxToolsLocale: 'zh',
};
const SETTINGS_B = {
  ajaxToolsSwitchOn: true,
  ajaxToolsSkin: 'light',
  unetworkMergeWindow: 1500,
  ajaxToolsLocale: 'en',
};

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
    if (req.url?.startsWith('/api/vbin')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end('server-binary-variant');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><h1>backup verify</h1>
<script>
  window.__a = null;
  window.__binLen = null;
  window.__vbinLen = null;
  addEventListener('load', () => setTimeout(() => {
    fetch('/api/a').then(r => r.text()).then(t => { window.__a = t; }).catch(e => { window.__a = 'ERR:' + e; });
    fetch('/api/bin').then(r => r.arrayBuffer()).then(b => { window.__binLen = b.byteLength; }).catch(e => { window.__binLen = 'ERR:' + e; });
    fetch('/api/vbin').then(r => r.arrayBuffer()).then(b => { window.__vbinLen = b.byteLength; }).catch(e => { window.__vbinLen = 'ERR:' + e; });
  }, 500));
</script>`);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 生成最小 stored zip，用来构造「清单声明了资源但文件缺失」的坏包 */
function makeZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const data = Buffer.from(file.data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = central.reduce((total, part) => total + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, eocd]);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-backup-'));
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
  const page = await ctx.newPage();
  const dialogs = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    d.dismiss().catch(() => {});
  });
  await page.setViewportSize({ width: 1100, height: 820 });
  await page.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);

  await worker.evaluate(async (r) => chrome.storage.local.set({ ajaxDataList: r }), upgradeGroups(rules));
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
      } catch {
        /* 重试 */
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    throw new Error(`菜单项打不开：${pattern}`);
  };

  // 先开一次导出弹窗：它会 listAllEntries()，顺带把 IDB 建好
  await openMenuTo(/导出备份|Export backup/);
  check('导出弹窗打开', (await page.locator('.at-backup-list').count()) === 1, '');
  await page.locator('.n-modal .ajax-tools-modal-footer button').first().click(); // 取消
  await page.waitForTimeout(300);

  // 往 IDB 放两条二进制记录（模拟用户选过本地文件）：
  // 一条挂在规则上，一条只挂在变体上 —— 后者是备份曾经的盲区
  const putBlob = await page.evaluate(
    async ([dbName, keys]) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      for (const [key, ruleKey, bytes] of keys) {
        const now = Date.now();
        await new Promise((resolve, reject) => {
          const tx = db.transaction('entries', 'readwrite');
          tx.objectStore('entries').put({
            key,
            type: 'blob',
            blob: new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
            hostname: 'h',
            ruleKey,
            mime: 'application/octet-stream',
            url: '',
            createdAt: now,
            lastAccessed: now,
            persisted: true,
          });
          tx.oncomplete = () => resolve(null);
          tx.onerror = () => reject(tx.error);
        });
      }
      db.close();
      return true;
    },
    [
      DB_NAME,
      [
        [BIN_KEY, 'r2', [1, 2, 3, 4, 5]],
        [VAR_BIN_KEY, 'r3', [7, 7, 7]],
      ],
    ],
  );
  check('IDB 二进制已写入', putBlob === true, '');

  // ---- 导出 ----
  await openMenuTo(/导出备份|Export backup/);
  // naive-ui 的 n-checkbox 不是原生 input，勾选状态看 class
  const binChecked =
    (await page.locator('.at-backup-item').nth(2).locator('.n-checkbox.n-checkbox--checked').count()) > 0;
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
  const exportToast = await page
    .locator('.at-toast')
    .first()
    .innerText()
    .catch(() => '');
  check('导出提示包含内容摘要', /备份已导出|Backup exported/.test(exportToast), exportToast);

  // ---- 覆盖仍在使用的资源并恢复 ----
  // 旧规则继续引用原 key；恢复过程应写入新 key，不能提前替换它们的响应。
  await worker.evaluate(
    async ([r, s]) => chrome.storage.local.set({ ajaxDataList: r, ...s }),
    [upgradeGroups(rules), SETTINGS_B],
  );
  await page.evaluate(
    async ([dbName, keys]) => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
      });
      for (const [key, ruleKey, bytes] of keys) {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('entries', 'readwrite');
          const now = Date.now();
          tx.objectStore('entries').put({
            key,
            type: 'blob',
            blob: new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
            hostname: 'h',
            ruleKey,
            mime: 'application/octet-stream',
            url: '',
            createdAt: now,
            lastAccessed: now,
            persisted: true,
          });
          tx.oncomplete = () => resolve(null);
          tx.onerror = () => reject(tx.error);
        });
      }
      db.close();
    },
    [
      DB_NAME,
      [
        [BIN_KEY, 'r2', [9, 9]],
        [VAR_BIN_KEY, 'r3', [8, 8]],
      ],
    ],
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.at-topbar', { timeout: 10000 });
  await page.waitForTimeout(1500);

  await openMenuTo(/^导入$|^Import$/);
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
      binaryKey: all.ajaxDataList?.[0]?.interfaceList?.[1]?.responses?.[0]?.binaryKey,
      variantBinaryKey: all.ajaxDataList?.[0]?.interfaceList?.[2]?.responses?.[0]?.binaryKey,
      switchOn: all.ajaxToolsSwitchOn,
      skin: all.ajaxToolsSkin,
      window: all.unetworkMergeWindow,
      locale: all.ajaxToolsLocale,
    };
  });
  check('规则恢复（3 条）', restored.rules === 3, String(restored.rules));
  check(
    '规则引用切换到隔离的新二进制 key',
    restored.binaryKey !== BIN_KEY && restored.binaryKey.startsWith('restore-'),
    String(restored.binaryKey),
  );
  check(
    '变体引用切换到隔离的新二进制 key',
    restored.variantBinaryKey !== VAR_BIN_KEY && restored.variantBinaryKey.startsWith('restore-'),
    String(restored.variantBinaryKey),
  );
  check(
    '设置恢复（开关/皮肤/窗口/语言）',
    restored.switchOn === false && restored.skin === 'dark' && restored.window === 3000 && restored.locale === 'zh',
    JSON.stringify(restored),
  );

  // 两条二进制都要读回来：规则级与仅挂在变体上的资源都使用切换后的 key。
  const blobBack = await page.evaluate(
    async ([dbName, keys]) => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
      });
      const rec = {};
      for (const key of keys) {
        rec[key] = await new Promise((resolve) => {
          const tx = db.transaction('entries', 'readonly');
          const req = tx.objectStore('entries').get(key);
          req.onsuccess = () => resolve(req.result ?? null);
        });
      }
      db.close();
      return keys.map((key) => ({ key, size: rec[key]?.blob?.size ?? -1, type: rec[key]?.type ?? null }));
    },
    [DB_NAME, [restored.binaryKey, restored.variantBinaryKey]],
  );
  const ruleBlob = blobBack?.find((b) => b.key === restored.binaryKey);
  const variantBlob = blobBack?.find((b) => b.key === restored.variantBinaryKey);
  check('规则二进制回到 IDB（5 字节）', ruleBlob?.size === 5 && ruleBlob?.type === 'blob', JSON.stringify(ruleBlob));
  check(
    '变体二进制回到 IDB（3 字节）',
    variantBlob?.size === 3 && variantBlob?.type === 'blob',
    JSON.stringify(variantBlob),
  );
  const oldResources = await page.evaluate(
    async ([dbName, keys]) => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => resolve(req.result);
      });
      const results = await Promise.all(
        keys.map(
          (key) =>
            new Promise((resolve) => {
              const request = db.transaction('entries', 'readonly').objectStore('entries').get(key);
              request.onsuccess = () => resolve(request.result ?? null);
            }),
        ),
      );
      db.close();
      return results;
    },
    [DB_NAME, [BIN_KEY, VAR_BIN_KEY]],
  );
  check(
    '规则切换后清理旧二进制资源',
    oldResources.every((entry) => entry === null),
    JSON.stringify(oldResources.map((entry) => entry?.key ?? null)),
  );
  const restoreToast = await page
    .locator('.at-toast')
    .first()
    .innerText()
    .catch(() => '');
  check('恢复提示出现', /备份已恢复|Backup restored/.test(restoreToast), restoreToast);

  // ---- 坏包预检：清单引用了不存在的二进制，必须在触碰现有状态前失败 ----
  const missingZipPath = path.join(tmp, 'missing-resource.zip');
  const missingRules = [
    {
      id: 'g-missing',
      summaryText: 'missing',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [
        {
          key: 'r-missing',
          open: true,
          matchType: 'normal',
          matchMethod: '',
          request: '/api/missing',
          requestDes: '',
          replacementMethod: '',
          replacementUrl: '',
          replacementStatusCode: '',
          headers: '',
          requestPayloadText: '',
          responseText: '',
          language: 'binary',
          binaryKey: 'absent-bin',
        },
      ],
    },
  ];
  fs.writeFileSync(
    missingZipPath,
    makeZip([
      {
        name: 'manifest.json',
        data: JSON.stringify({
          format: 'ajax-tools-backup',
          version: 1,
          contents: { rules: true, settings: false, binaries: true, bodies: false },
          assets: [
            {
              kind: 'blob',
              key: 'absent-bin',
              hostname: 'h',
              ruleKey: 'r-missing',
              mime: 'application/octet-stream',
              url: '',
              file: 'binaries/absent',
            },
          ],
        }),
      },
      {
        name: 'rules.json',
        data: JSON.stringify({ format: 'ajax-tools-rules', version: 1, ajaxDataList: missingRules }),
      },
    ]),
  );
  await openMenuTo(/^导入$|^Import$/);
  await page.locator('.at-har-drop input[type=file]').setInputFiles(missingZipPath);
  await page.waitForTimeout(300);
  await page.locator('.n-card__footer button').last().click();
  await page.waitForTimeout(900);
  const missingWarn = await page
    .locator('.at-import-warn')
    .innerText()
    .catch(() => '');
  check('缺失资源的坏包被预检拒绝', /资源缺失|缺少规则引用的资源/.test(missingWarn), missingWarn);
  const untouched = await worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    return {
      rules: (all.ajaxDataList ?? []).reduce((n, g) => n + (g.interfaceList?.length ?? 0), 0),
      switchOn: all.ajaxToolsSwitchOn,
      skin: all.ajaxToolsSkin,
    };
  });
  check(
    '坏包失败后规则/设置未被部分覆盖',
    untouched.rules === 3 && untouched.switchOn === false && untouched.skin === 'dark',
    JSON.stringify(untouched),
  );

  await page.close();
  // ---- 导入的规则是否真的能拦截（不是"只进了 storage"）----
  await worker.evaluate(async () => chrome.storage.local.set({ ajaxToolsSwitchOn: true }));
  const live = await ctx.newPage();
  await live.goto(`http://127.0.0.1:${PORT}/page`, { waitUntil: 'domcontentloaded' });
  await live.waitForFunction(() => window.__a !== null && window.__binLen !== null && window.__vbinLen !== null, null, {
    timeout: 12000,
  });
  const liveResult = await live.evaluate(() => ({ a: window.__a, binLen: window.__binLen, vbinLen: window.__vbinLen }));
  check('导入的 JSON 规则真的生效', liveResult.a === '{"a":1}', String(liveResult.a).slice(0, 40));
  check('导入的二进制规则真的生效（5 字节）', liveResult.binLen === 5, String(liveResult.binLen));
  // 命中变体里的二进制 → 长度是 blob 的 3 字节，而不是服务端字符串长度
  check('导入的变体二进制真的生效（3 字节）', liveResult.vbinLen === 3, String(liveResult.vbinLen));
  await live.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
