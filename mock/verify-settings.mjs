#!/usr/bin/env node
/**
 * 设置往返验证（走统一备份包）。
 *
 * 设置不再单独导出，改为「导出备份 → 只勾设置」；
 * 导入侧仍然直接支持 .json 设置文件（方便手改/单发），这两条路径都要能用。
 *
 *   1. 只勾设置导出 zip → 里面应有 settings.json
 *   2. 改成相反值 → 导入该 zip → 全部恢复（含语言）
 *   3. 直接导入一个设置 .json → 生效
 *   4. 导入坏文件 → 设置不变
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
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}

const A = {
  ajaxToolsSwitchOn: false,
  ajaxToolsSwitchOnNot200: false,
  ajaxToolsTopLevelOnly: false,
  ajaxToolsLaneView: 'request',
  ajaxToolsSkin: 'dark',
  unetworkMergeWindow: 3000,
  ajaxToolsLocale: 'zh',
};
const B = {
  ajaxToolsSwitchOn: true,
  ajaxToolsSwitchOnNot200: true,
  ajaxToolsTopLevelOnly: true,
  ajaxToolsLaneView: 'response',
  ajaxToolsSkin: 'light',
  unetworkMergeWindow: 1500,
  ajaxToolsLocale: 'en',
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-settings-'));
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

  const setSettings = (s) => worker.evaluate(async (v) => chrome.storage.local.set(v), s);
  const readSettings = () =>
    worker.evaluate(async () => {
      const all = await chrome.storage.local.get(null);
      return {
        ajaxToolsSwitchOn: all.ajaxToolsSwitchOn,
        ajaxToolsSwitchOnNot200: all.ajaxToolsSwitchOnNot200,
        ajaxToolsTopLevelOnly: all.ajaxToolsTopLevelOnly,
        ajaxToolsLaneView: all.ajaxToolsLaneView,
        ajaxToolsSkin: all.ajaxToolsSkin,
        unetworkMergeWindow: all.unetworkMergeWindow,
        ajaxToolsLocale: all.ajaxToolsLocale,
      };
    });
  /**
   * 打开下拉并点某项：naive 的 popover 有入场动画，点完触发器要等选项真正可见；
   * 等不到再按 Esc 重试（页面刚加载时 storage 同步会重渲染，可能把下拉关掉）。
   */
  // 语言会随设置切换（导入 zh 设置后菜单变中文），所以用中英双语正则匹配
  const openMenu = async (pattern) => {
    const opt = page.locator('.n-dropdown-option-body__label').filter({ hasText: pattern }).first();
    for (let i = 0; i < 4; i++) {
      await page.locator('[data-testid="main-menu"]').click();
      try {
        await opt.waitFor({ state: 'visible', timeout: 1500 });
        await opt.click();
        await page.waitForTimeout(500);
        return;
      } catch {
        /* 没弹出来，重试 */
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    throw new Error(`菜单项打不开：${pattern}`);
  };

  // ---- 1. 只勾设置导出 ----
  await setSettings(A);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await openMenu(/导出备份|Export backup/);
  // 第一项是「规则」，取消勾选 → 只导设置
  await page.locator('.at-backup-item').first().locator('.n-checkbox').click();
  await page.waitForTimeout(200);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator('.n-modal .ajax-tools-modal-footer button').last().click(),
  ]);
  const zipPath = path.join(tmp, 'settings-only.zip');
  await download.saveAs(zipPath);
  const asText = fs.readFileSync(zipPath).toString('latin1');
  check(
    '包里有 settings.json、没有 rules.json',
    asText.includes('settings.json') && !asText.includes('rules.json'),
    '',
  );

  // ---- 2. 改成 B 后导入 zip 恢复 ----
  await setSettings(B);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await openMenu(/^(导入|Import)$/);
  await page.locator('.at-har-drop input[type=file]').setInputFiles(zipPath);
  await page.waitForTimeout(300);
  await page.locator('.n-card__footer button').last().click();
  await page.waitForTimeout(1500);
  const afterZip = await readSettings();
  check('导入 zip 后恢复 A 组设置', JSON.stringify(afterZip) === JSON.stringify(A), JSON.stringify(afterZip));

  // ---- 3. 直接导入设置 .json ----
  const settingsJson = path.join(tmp, 'settings.json');
  fs.writeFileSync(
    settingsJson,
    JSON.stringify({
      format: 'ajax-tools-settings',
      version: 1,
      settings: {
        ajaxToolsSwitchOn: true,
        ajaxToolsSkin: 'dark',
        ajaxToolsLaneView: 'both',
        ajaxToolsLocale: 'en',
      },
    }),
  );
  await setSettings({ ...B, ajaxToolsSwitchOn: false, ajaxToolsSkin: 'light' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await openMenu(/^(导入|Import)$/);
  await page.locator('.at-har-drop input[type=file]').setInputFiles(settingsJson);
  await page.waitForTimeout(300);
  await page.locator('.n-card__footer button').last().click();
  await page.waitForTimeout(1200);
  const afterJson = await readSettings();
  check(
    '直接导入设置 json 生效',
    afterJson.ajaxToolsSwitchOn === true &&
      afterJson.ajaxToolsSkin === 'dark' &&
      afterJson.ajaxToolsLaneView === 'both' &&
      afterJson.ajaxToolsLocale === 'en',
    JSON.stringify(afterJson),
  );

  // ---- 4. 坏文件不动配置 ----
  const bad = path.join(tmp, 'bad.json');
  fs.writeFileSync(bad, '{"format":"something-else","settings":{"ajaxToolsSwitchOn":false}}');
  await openMenu(/^(导入|Import)$/);
  await page.locator('.at-har-drop input[type=file]').setInputFiles(bad);
  await page.waitForTimeout(300);
  await page.locator('.n-card__footer button').last().click();
  await page.waitForTimeout(900);
  const afterBad = await readSettings();
  check(
    '坏文件不改配置',
    afterBad.ajaxToolsSwitchOn === true && afterBad.ajaxToolsSkin === 'dark',
    JSON.stringify(afterBad),
  );

  await page.close();
} finally {
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
