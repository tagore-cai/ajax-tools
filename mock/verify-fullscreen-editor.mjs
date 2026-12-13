#!/usr/bin/env node
/**
 * 全屏变体编辑器：
 * - 内联编辑器的「放大编辑」入口能保留当前正文
 * - 弹窗真正铺满视口，Monaco 吃满剩余高度
 * - 条件/响应头摘要可展开收起
 * - Esc / 标题栏 X / 快捷键保存 / 未保存确认
 * - 430px、360px 窄侧栏下无横向溢出，底部按钮可见
 *
 * 用法：BROWSER_BIN=/usr/bin/chromium node mock/verify-fullscreen-editor.mjs
 * 前置：pnpm build
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { upgradeRule } from './ruleFixture.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
let failed = 0;
const check = (label, ok, detail = '') => {
  if (!ok) {
    failed += 1;
  }
  console.log((ok ? '✔' : '✘') + ' ' + label + (detail ? '：' + detail : ''));
};

const rule = {
  key: 'fs-1',
  open: true,
  matchType: 'normal',
  matchMethod: 'GET',
  request: '/api/fullscreen',
  requestDes: '全屏编辑器',
  alias: '全屏编辑器',
  sourceUrl: 'https://api.example.com/api/fullscreen',
  replacementMethod: '',
  replacementUrl: '',
  replacementStatusCode: '',
  headers: '',
  requestPayloadText: '',
  responseText: '',
  language: 'json',
  responses: [
    {
      id: 'fs-v1',
      name: '默认响应',
      open: true,
      conditionMode: 'all',
      conditions: [{ id: 'fs-c1', field: 'query', key: 'id', op: 'eq', value: '1' }],
      responseText: '{"a":1}',
      language: 'json',
      responseHeaders: 'content-type: application/json',
      statusCode: '200',
    },
  ],
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fullscreen-editor-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

try {
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(worker.url()).host;
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto('chrome-extension://' + extId + '/main.html?e2e=1', { waitUntil: 'domcontentloaded' });
  await worker.evaluate(async (item) => {
    await chrome.storage.local.set({
      ajaxToolsLocale: 'zh',
      ajaxToolsSkin: 'light',
      ajaxToolsPageUrl: 'https://shop.example.com/fullscreen',
      ajaxDataList: [
        {
          summaryText: '全屏',
          collapseActiveKeys: [item.key],
          headerClass: 'ajax-tools-color-blue',
          pageUrlFilter: '',
          interfaceList: [item],
        },
      ],
    });
  }, upgradeRule(rule));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1400);

  const row = page.locator('.at-variant[data-variant-id="fs-v1"]');
  await row.locator('[data-variant-body-toggle]').click();
  await page.waitForTimeout(300);
  const inlineEditor = row.locator('textarea.at-code-input');
  const fullModal = page.locator('.n-modal:visible').filter({ hasText: '编辑响应方案' });
  const discardModal = page.locator('.n-modal:visible').filter({ hasText: '放弃未保存的修改' });
  const storedText = () =>
    worker.evaluate(async () => {
      const list = (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? [];
      return list[0]?.interfaceList?.[0]?.responses?.find((item) => item.id === 'fs-v1')?.responseText;
    });

  async function openFromInline() {
    await row.locator('.at-code-expand').click();
    await page.waitForTimeout(650);
    await fullModal.waitFor({ state: 'visible', timeout: 4000 });
  }

  async function closeFullModal() {
    await page.waitForTimeout(500);
    return (await fullModal.count()) === 0;
  }

  async function setMonacoText(text) {
    await page.evaluate((value) => {
      const editor = window.__ajaxToolsMonaco;
      if (!editor) throw new Error('Monaco editor is not exposed');
      editor.setValue(value);
    }, text);
    await page.waitForTimeout(300);
  }

  console.log('\n[1] 内联放大入口与内容接力');
  check('内联编辑器有放大按钮', (await row.locator('.at-code-expand').count()) === 1);
  check('放大按钮有可读提示', (await row.locator('.at-code-expand').getAttribute('title')) === '放大编辑');
  // 先在内联编辑器里输入，再从同一个编辑器放大：不能退回 store 里的旧正文
  await inlineEditor.fill('{"inline":"kept"}');
  await page.waitForTimeout(500);
  await openFromInline();
  const monacoText = await page.evaluate(() => window.__ajaxToolsMonaco?.getValue() ?? '');
  check('放大后保留内联编辑器当前正文', monacoText === '{"inline":"kept"}', JSON.stringify(monacoText));

  console.log('\n[2] 自适应弹窗与编辑区高度');
  const modalBox = await fullModal.boundingBox();
  const viewport = page.viewportSize();
  check(
    '宽屏弹窗居中且保留编辑区高度',
    Boolean(
      modalBox &&
      viewport &&
      modalBox.width < viewport.width &&
      modalBox.width >= 1000 &&
      modalBox.height < viewport.height &&
      modalBox.height >= 780,
    ),
    JSON.stringify(modalBox),
  );
  const monacoBox = await fullModal.locator('.at-ve-monaco').boundingBox();
  check('Monaco 吃满剩余高度', Boolean(monacoBox && monacoBox.height > 500), JSON.stringify(monacoBox));
  check(
    '全屏编辑器没有横向溢出',
    await fullModal.locator('.at-ve-modal-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  check(
    'JSON 只保留一个格式化入口',
    (await fullModal.locator('.at-ve-format').count()) === 1 &&
      (await fullModal.locator('.at-editor-btn', { hasText: '格式化' }).count()) === 0,
  );

  console.log('\n[3] 条件与响应头摘要');
  const metaPanel = fullModal.locator('.at-ve-meta-panel');
  check('默认折叠', !(await metaPanel.isVisible()));
  await fullModal.locator('.at-ve-meta-bar').click();
  await page.waitForTimeout(300);
  check('点击后展开', await metaPanel.isVisible());
  check('展开后条件可编辑', await fullModal.locator('.at-filter-value input').first().isVisible());
  await fullModal.locator('.at-ve-meta-bar').click();
  await page.waitForTimeout(300);
  check('再次点击收起', !(await metaPanel.isVisible()));

  console.log('\n[4] Esc 无改动直接关闭');
  await fullModal.locator('.at-identity-alias input').focus();
  await page.keyboard.press('Escape');
  check('无改动 Esc 关闭弹窗', await closeFullModal());
  check('无改动关闭不产生确认弹窗', (await discardModal.count()) === 0);

  console.log('\n[5] Esc 有改动出现确认');
  await openFromInline();
  await setMonacoText('{"dirty":true}');
  await fullModal.locator('.at-identity-alias input').focus();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('有改动 Esc 弹出确认', await discardModal.isVisible());
  check('确认前原弹窗仍在', await fullModal.isVisible());
  await discardModal.locator('button', { hasText: '继续编辑' }).click();
  await page.waitForTimeout(350);
  check(
    '继续编辑保留弹窗与内容',
    (await fullModal.isVisible()) &&
      (await page.evaluate(() => window.__ajaxToolsMonaco?.getValue() === '{"dirty":true}')),
  );

  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  await discardModal.locator('button', { hasText: '放弃修改' }).click();
  check('放弃修改关闭弹窗', await closeFullModal());
  await page.waitForTimeout(500);
  check('放弃修改不落库', (await storedText()) === '{"inline":"kept"}', JSON.stringify(await storedText()));

  console.log('\n[6] 标题栏 X 也触发未保存确认');
  await openFromInline();
  await setMonacoText('{"dirtyByX":true}');
  await fullModal.locator('.n-card-header__close').click();
  await page.waitForTimeout(400);
  check('标题栏 X 触发确认', await discardModal.isVisible());
  await discardModal.locator('button', { hasText: '继续编辑' }).click();
  await page.waitForTimeout(300);

  console.log('\n[7] 快捷键保存');
  await page.keyboard.press(modifier + '+Enter');
  check('⌘/Ctrl + Enter 保存并关闭', await closeFullModal());
  await page.waitForTimeout(650);
  check('快捷键保存已落库', (await storedText()) === '{"dirtyByX":true}', JSON.stringify(await storedText()));

  console.log('\n[8] 430px 与 360px 窄侧栏');
  for (const size of [
    { width: 430, height: 760 },
    { width: 360, height: 640 },
  ]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    await openFromInline();
    const narrowModalBox = await fullModal.boundingBox();
    const narrowMonacoBox = await fullModal.locator('.at-ve-monaco').boundingBox();
    check(
      `${size.width}px 弹窗适配视口`,
      Boolean(
        narrowModalBox && Math.abs(narrowModalBox.width - size.width) <= 1 && narrowModalBox.height <= size.height + 1,
      ),
      JSON.stringify(narrowModalBox),
    );
    check(
      `${size.width}px Monaco 仍有足够高度`,
      Boolean(narrowMonacoBox && narrowMonacoBox.height > 260),
      JSON.stringify(narrowMonacoBox),
    );
    check(
      `${size.width}px 内容区无横向溢出`,
      await fullModal.locator('.at-ve-modal-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    check(
      `${size.width}px 页面无横向溢出`,
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    );
    const saveButton = fullModal.locator('.at-ve-footer button', { hasText: '保存' });
    const saveBox = await saveButton.boundingBox();
    check(
      `${size.width}px 保存按钮可见且在视口内`,
      (await saveButton.isVisible()) &&
        Boolean(
          saveBox &&
          saveBox.x >= 0 &&
          saveBox.x + saveBox.width <= size.width + 1 &&
          saveBox.y + saveBox.height <= size.height + 1,
        ),
      JSON.stringify(saveBox),
    );
    check(
      `${size.width}px 摘要文案可见且被截断，不挤压操作区`,
      await fullModal.locator('.at-ve-meta-summary').evaluate((el) => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.textOverflow === 'ellipsis';
      }),
    );
    await fullModal.locator('.at-identity-alias input').focus();
    await page.keyboard.press('Escape');
    check(`${size.width}px 无改动 Esc 可关闭`, await closeFullModal());
  }
} finally {
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
