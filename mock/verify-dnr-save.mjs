#!/usr/bin/env node
/**
 * DNR 保存回归：双编辑页冲突 + 慢保存时新草稿不被标记为已保存。
 *
 * 用法：node mock/verify-dnr-save.mjs
 * 前置：pnpm build
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const rule = (id) => ({
  id,
  priority: 1,
  action: { type: 'block' },
  condition: { urlFilter: `|https://example.com/api/${id}`, resourceTypes: ['xmlhttprequest'] },
});

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed++;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}

async function replaceEditor(page, rules) {
  const text = JSON.stringify(rules, null, 2);
  const done = await page.evaluate((value) => {
    const editor = window.__ajaxToolsMonaco;
    if (!editor?.setValue) return false;
    editor.setValue(value);
    return true;
  }, text);
  if (!done) throw new Error('monaco-editor-not-found');
  await page.waitForTimeout(150);
}

async function save(page) {
  await page.locator('[data-testid="dnr-save"]').click();
  await page.waitForTimeout(250);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-dnr-save-'));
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
  const url = `chrome-extension://${extId}/dnr.html?e2e=1`;
  await worker.evaluate(
    async (rules) => {
      const old = await chrome.declarativeNetRequest.getDynamicRules();
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: old.map((item) => item.id),
        addRules: rules,
      });
      await chrome.storage.local.remove('ajaxToolsDnrRevision');
    },
    [rule(1), rule(2)],
  );

  const first = await ctx.newPage();
  const second = await ctx.newPage();
  await Promise.all([
    first.goto(url, { waitUntil: 'domcontentloaded' }),
    second.goto(url, { waitUntil: 'domcontentloaded' }),
  ]);
  await Promise.all([
    first.waitForSelector('.monaco-editor', { timeout: 10000 }),
    second.waitForSelector('.monaco-editor', { timeout: 10000 }),
  ]);
  await first.waitForTimeout(800);
  await second.waitForTimeout(800);

  await replaceEditor(first, [rule(3)]);
  await save(first);
  await first.waitForSelector('.at-editor-status.is-ok', { timeout: 8000 });
  let saved = await worker.evaluate(async () =>
    (await chrome.declarativeNetRequest.getDynamicRules()).map((item) => item.id),
  );
  check('第一页保存生效', saved.length === 1 && saved[0] === 3, JSON.stringify(saved));

  await replaceEditor(second, [rule(4)]);
  await save(second);
  await second.waitForSelector('.at-editor-status.is-error', { timeout: 8000 });
  saved = await worker.evaluate(async () =>
    (await chrome.declarativeNetRequest.getDynamicRules()).map((item) => item.id),
  );
  const conflictTitle = await second
    .locator('.at-editor-status')
    .getAttribute('title')
    .catch(() => '');
  check('旧编辑页保存被拒绝', saved.length === 1 && saved[0] === 3, JSON.stringify(saved));
  check('冲突提示可读', /其他编辑器|another editor/i.test(conflictTitle), String(conflictTitle));

  await second.reload({ waitUntil: 'domcontentloaded' });
  await second.waitForSelector('.monaco-editor', { timeout: 10000 });
  await second.waitForTimeout(800);
  await second.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (...args) => {
      const message = args[0];
      if (message?.type === 'ajaxTools_dnr' && message.action === 'save') {
        return new Promise((resolve, reject) => setTimeout(() => original(...args).then(resolve, reject), 900));
      }
      return original(...args);
    };
  });
  await replaceEditor(second, [rule(5)]);
  await save(second);
  await replaceEditor(second, [rule(6)]);
  await second.waitForTimeout(1000);
  const draft = await second.evaluate(() => window.__ajaxToolsMonaco?.getValue() ?? '');
  check('慢保存完成后新草稿仍在编辑器', JSON.parse(draft)[0]?.id === 6, String(draft).slice(0, 80));
  await save(second);
  await second.waitForSelector('.at-editor-status.is-ok', { timeout: 8000 });
  saved = await worker.evaluate(async () =>
    (await chrome.declarativeNetRequest.getDynamicRules()).map((item) => item.id),
  );
  check('继续保存最终写入新草稿', saved.length === 1 && saved[0] === 6, JSON.stringify(saved));

  await first.close();
  await second.close();
} finally {
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
