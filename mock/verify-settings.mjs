#!/usr/bin/env node
/**
 * 设置导出 / 导入验证。
 *
 *   1. 写入一组设置 → 「导出设置」→ 校验文件结构（format / version / settings）
 *   2. 把设置改成相反值 → 「导入设置」→ 校验全部恢复（含语言）
 *   3. 导入一个坏文件 → 设置保持不动（不能把用户配置洗掉）
 *
 * 用法：node mock/verify-settings.mjs      # 失败退出码 1
 * 前置：pnpm build
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}

const A = {
  ajaxToolsSwitchOn: false,
  ajaxToolsSwitchOnNot200: false,
  ajaxToolsTopLevelOnly: false,
  ajaxToolsSkin: 'dark',
  unetworkMergeWindow: 3000,
  locale: 'zh',
};
const B = {
  ajaxToolsSwitchOn: true,
  ajaxToolsSwitchOnNot200: true,
  ajaxToolsTopLevelOnly: true,
  ajaxToolsSkin: 'light',
  unetworkMergeWindow: 1500,
  locale: 'en',
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-settings-'));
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
  await page.setViewportSize({ width: 1100, height: 800 });

  const setSettings = (s) => worker.evaluate(async (v) => {
    const { locale, ...rest } = v;
    await chrome.storage.local.set({ ...rest, ajaxToolsLocale: locale });
  }, s);
  const readSettings = () => worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    return {
      ajaxToolsSwitchOn: all.ajaxToolsSwitchOn,
      ajaxToolsSwitchOnNot200: all.ajaxToolsSwitchOnNot200,
      ajaxToolsTopLevelOnly: all.ajaxToolsTopLevelOnly,
      ajaxToolsSkin: all.ajaxToolsSkin,
      unetworkMergeWindow: all.unetworkMergeWindow,
      locale: all.ajaxToolsLocale,
    };
  });

  await page.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);

  // ---- 1. 导出 ----
  await setSettings(A);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await page.locator('.ajax-tools-action-primary .n-button').first().click();
  await page.waitForTimeout(400);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.getByText('导出设置', { exact: true }).click(),
  ]);
  const exported = path.join(tmp, 'settings.json');
  await download.saveAs(exported);
  const json = JSON.parse(fs.readFileSync(exported, 'utf8'));
  check('导出文件带 format 标记', json.format === 'ajax-tools-settings', String(json.format));
  check('导出文件带 version', json.version === 1, String(json.version));
  check('开关状态导出正确', json.settings?.ajaxToolsSwitchOn === false && json.settings?.ajaxToolsSwitchOnNot200 === false, JSON.stringify(json.settings));
  check('皮肤/合并窗口/语言导出正确',
    json.settings?.ajaxToolsSkin === 'dark' && json.settings?.unetworkMergeWindow === 3000 && json.settings?.locale === 'zh',
    JSON.stringify({ skin: json.settings?.ajaxToolsSkin, w: json.settings?.unetworkMergeWindow, loc: json.settings?.locale }));
  check('不含规则数据', json.settings?.ajaxDataList === undefined, 'ok');

  // ---- 2. 导入 ----
  await setSettings(B);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  const before = await readSettings();
  check('导入前是 B 组设置', before.ajaxToolsSwitchOn === true && before.ajaxToolsSkin === 'light', JSON.stringify(before));
  await page.locator('.at-settings-file').setInputFiles(exported);
  await page.waitForTimeout(900);
  const after = await readSettings();
  check('导入后恢复 A 组设置', JSON.stringify(after) === JSON.stringify(A), JSON.stringify(after));
  check('界面提示已导入', dialogs.some((m) => /设置已导入|Settings imported/.test(m)), dialogs.join(' | ') || '(无弹窗)');

  // ---- 3. 坏文件不能洗掉配置 ----
  const bad = path.join(tmp, 'bad.json');
  fs.writeFileSync(bad, '{"format":"something-else","settings":{"ajaxToolsSwitchOn":true}}');
  await page.locator('.at-settings-file').setInputFiles(bad);
  await page.waitForTimeout(700);
  const afterBad = await readSettings();
  check('坏文件被拒且设置不变', JSON.stringify(afterBad) === JSON.stringify(A), JSON.stringify(afterBad));
  check('坏文件有失败提示', dialogs.some((m) => /不是有效的设置文件|Not a valid settings file/.test(m)), dialogs.at(-1) ?? '(无)');

  await page.close();
} finally {
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
