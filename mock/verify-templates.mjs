#!/usr/bin/env node
/**
 * SSE / WS 模板：内联编辑器与全屏编辑器都能插入；已有正文必须确认；取消不覆盖；保存落库。
 * 同时回归「变体编辑器不再重复展示正文预览」。
 *
 * 用法：BROWSER_BIN=/usr/bin/chromium node mock/verify-templates.mjs
 * 前置：pnpm build
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { upgradeRule } from './ruleFixture.mjs';
import { expandVariantBodies } from './panelHelpers.mjs';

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
  key: 'tpl-1',
  open: true,
  matchType: 'normal',
  matchMethod: 'GET',
  request: '/api/template',
  requestDes: '模板示例',
  alias: '模板示例',
  sourceUrl: 'https://api.example.com/api/template',
  replacementMethod: '',
  replacementUrl: '',
  replacementStatusCode: '',
  headers: '',
  requestPayloadText: '',
  responseText: '',
  language: 'json',
  responses: [
    {
      id: 'v-sse',
      name: 'SSE 响应',
      open: true,
      conditionMode: 'all',
      conditions: [{ id: 'c-sse', field: 'query', key: 'id', op: 'eq', value: '1' }],
      responseText: 'event: old\ndata: old\n\n',
      language: 'sse',
      streamKind: 'sse',
      responseHeaders: 'content-type: text/event-stream',
      statusCode: '200',
    },
    {
      id: 'v-ws',
      name: 'WS 响应',
      open: true,
      conditionMode: 'all',
      conditions: [{ id: 'c-ws', field: 'query', key: 'id', op: 'eq', value: '2' }],
      responseText: '< old-frame\n',
      language: 'websocket',
      streamKind: 'ws',
      responseHeaders: '',
      statusCode: '200',
    },
    {
      id: 'v-json',
      name: 'JSON 响应',
      open: true,
      conditionMode: 'all',
      conditions: [{ id: 'c-json', field: 'query', key: 'id', op: 'eq', value: '3' }],
      responseText: '{"old":true}',
      language: 'json',
      responseHeaders: 'content-type: application/json',
      statusCode: '200',
    },
    {
      id: 'v-js',
      name: 'JS 响应',
      open: true,
      conditionMode: 'all',
      conditions: [{ id: 'c-js', field: 'query', key: 'id', op: 'eq', value: '4' }],
      responseText: 'return { old: true };',
      language: 'javascript',
      responseHeaders: 'content-type: application/json',
      statusCode: '200',
    },
    {
      id: 'v-fallback',
      name: '',
      open: true,
      conditionMode: 'all',
      conditions: [],
      responseText: '{"ok":true}',
      language: 'json',
      responseHeaders: 'content-type: application/json',
      statusCode: '200',
    },
  ],
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'templates-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});

try {
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(worker.url()).host;
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1200, height: 980 });
  await page.goto('chrome-extension://' + extId + '/main.html', { waitUntil: 'domcontentloaded' });
  await worker.evaluate(async (item) => {
    await chrome.storage.local.set({
      ajaxToolsLocale: 'zh',
      ajaxToolsSkin: 'light',
      ajaxToolsPageUrl: 'https://shop.example.com/template',
      ajaxDataList: [
        {
          summaryText: '模板',
          collapseActiveKeys: [item.key],
          headerClass: 'ajax-tools-color-blue',
          pageUrlFilter: '',
          interfaceList: [item],
        },
      ],
    });
  }, upgradeRule(rule));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1300);
  await expandVariantBodies(page);

  const sseRow = page.locator('.at-variant[data-variant-id="v-sse"]');
  const wsRow = page.locator('.at-variant[data-variant-id="v-ws"]');
  const jsonRow = page.locator('.at-variant[data-variant-id="v-json"]');
  const jsRow = page.locator('.at-variant[data-variant-id="v-js"]');
  const fallbackRow = page.locator('.at-variant[data-variant-id="v-fallback"]');
  check(
    '流 / JSON / JS 变体都渲染',
    (await sseRow.count()) === 1 &&
      (await wsRow.count()) === 1 &&
      (await jsonRow.count()) === 1 &&
      (await jsRow.count()) === 1,
  );
  check('内联区不再重复展示帧预览', (await page.locator('.at-variant .at-frames').count()) === 0);
  check('SSE 行有模板入口', (await sseRow.locator('.at-code-format', { hasText: '示例' }).count()) === 1);
  check('WS 行有模板入口', (await wsRow.locator('.at-code-format', { hasText: '示例' }).count()) === 1);
  check('JSON 行有 JSON 模板', (await jsonRow.locator('.at-code-format', { hasText: '示例' }).count()) === 1);
  check('JS 行有返回 JSON 的模板', (await jsRow.locator('.at-code-format', { hasText: '示例' }).count()) === 1);
  check('兜底 JSON 行也有模板', (await fallbackRow.locator('.at-code-format', { hasText: '示例' }).count()) === 1);

  async function chooseInlineTemplate(row, optionText) {
    await row.locator('.at-code-format', { hasText: '示例' }).click();
    await page.waitForTimeout(250);
    await page.locator('.n-dropdown-option:visible', { hasText: optionText }).first().click();
    await page.waitForTimeout(300);
    const confirm = page.locator('.n-modal:visible').filter({ hasText: '插入模板会覆盖当前内容' });
    await confirm.waitFor({ state: 'visible', timeout: 3000 });
    check('已有正文时弹出替换确认', (await confirm.count()) === 1);
    return confirm;
  }

  const wsBefore = await wsRow.locator('textarea.at-code-input').inputValue();
  const wsConfirm = await chooseInlineTemplate(wsRow, '连接欢迎 + 心跳推送');
  await wsConfirm.locator('button', { hasText: '取消' }).click();
  await page.waitForTimeout(250);
  check('取消不覆盖正文', (await wsRow.locator('textarea.at-code-input').inputValue()) === wsBefore);

  const wsConfirmAgain = await chooseInlineTemplate(wsRow, '连接欢迎 + 心跳推送');
  await wsConfirmAgain.locator('button', { hasText: '插入模板' }).click();
  await page.waitForTimeout(500);
  const wsValue = await wsRow.locator('textarea.at-code-input').inputValue();
  check(
    'WS 模板插入内联编辑器',
    wsValue.includes('"type":"welcome"') && wsValue.includes('"type":"tick"'),
    JSON.stringify(wsValue.slice(0, 80)),
  );
  const wsStored = await worker.evaluate(async () => {
    const list = (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? [];
    return list[0]?.interfaceList?.[0]?.responses?.find((item) => item.id === 'v-ws')?.responseText;
  });
  check('WS 模板已落库', wsStored === wsValue, JSON.stringify(wsStored?.slice(0, 60)));

  const jsConfirm = await chooseInlineTemplate(jsRow, '按 req body 返回不同 JSON');
  await jsConfirm.locator('button', { hasText: '插入模板' }).click();
  await page.waitForTimeout(500);
  const jsValue = await jsRow.locator('textarea.at-code-input').inputValue();
  check(
    'JS 模板展示 req body 读取与分支',
    jsValue.includes('payload.requestPayload') &&
      jsValue.includes("body.type === 'vip'") &&
      jsValue.includes('return {'),
    JSON.stringify(jsValue.slice(0, 120)),
  );
  check(
    'JS 模板不再使用旧的 status/response 包装',
    !jsValue.includes('"status": 200') && !jsValue.includes('"response":'),
    JSON.stringify(jsValue.slice(0, 100)),
  );
  const jsStored = await worker.evaluate(async () => {
    const list = (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? [];
    return list[0]?.interfaceList?.[0]?.responses?.find((item) => item.id === 'v-js')?.responseText;
  });
  check('JS 模板已落库', jsStored === jsValue, JSON.stringify(jsStored?.slice(0, 60)));

  const jsonConfirm = await chooseInlineTemplate(jsonRow, '列表 / 分页');
  await jsonConfirm.locator('button', { hasText: '插入模板' }).click();
  await page.waitForTimeout(500);
  const jsonValue = await jsonRow.locator('textarea.at-code-input').inputValue();
  check(
    'JSON 列表模板可插入',
    jsonValue.includes('"list"') && jsonValue.includes('"pageSize": 20'),
    JSON.stringify(jsonValue.slice(0, 100)),
  );

  const sseConfirm = await chooseInlineTemplate(sseRow, '多事件 + 结束帧');
  await sseConfirm.locator('button', { hasText: '插入模板' }).click();
  await page.waitForTimeout(500);
  const sseValue = await sseRow.locator('textarea.at-code-input').inputValue();
  check(
    'SSE 模板插入多事件与结束帧',
    sseValue.includes('event: message') && sseValue.includes('[DONE]'),
    JSON.stringify(sseValue.slice(0, 80)),
  );

  await sseRow.locator('.ajax-tools-textarea-edit').click();
  await page.waitForTimeout(1200);
  const editorModal = page.locator('.n-modal:visible').filter({ hasText: '编辑响应方案' });
  await editorModal.waitFor({ state: 'visible', timeout: 5000 });
  check('全屏编辑器不再重复展示帧预览', (await editorModal.locator('.at-frames').count()) === 0);
  check('全屏编辑器有 Monaco', (await editorModal.locator('.monaco-editor').count()) >= 1);
  check(
    'SSE 全屏编辑器不显示无意义的类型下拉',
    (await editorModal.locator('.ajax-tools-monaco-language-select').count()) === 0,
  );
  const exampleBtn = editorModal.locator('.at-editor-btn', { hasText: '示例' });
  check('全屏编辑器有模板入口', (await exampleBtn.count()) === 1);
  await exampleBtn.click();
  await page.waitForTimeout(250);
  await page.locator('.n-dropdown-option:visible', { hasText: '命名事件 + 多行 data' }).first().click();
  await page.waitForTimeout(300);
  const fullConfirm = page.locator('.n-modal:visible').filter({ hasText: '插入模板会覆盖当前内容' });
  await fullConfirm.waitFor({ state: 'visible', timeout: 3000 });
  await fullConfirm.locator('button', { hasText: '插入模板' }).click();
  await page.waitForTimeout(500);
  const monacoText = await editorModal.locator('.monaco-editor').first().innerText();
  const monacoNormalized = monacoText.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
  check(
    'SSE 模板插入全屏 Monaco',
    monacoNormalized.includes('event: update') && monacoNormalized.includes('多行 data'),
    monacoNormalized.slice(0, 100),
  );
  await editorModal.locator('.ajax-tools-modal-footer button', { hasText: '保存' }).click();
  await page.waitForTimeout(700);
  const sseStored = await worker.evaluate(async () => {
    const list = (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? [];
    return list[0]?.interfaceList?.[0]?.responses?.find((item) => item.id === 'v-sse')?.responseText;
  });
  check(
    '全屏编辑器的模板内容已保存',
    sseStored?.includes('event: update') && sseStored?.includes('多行 data'),
    JSON.stringify(sseStored?.slice(0, 80)),
  );
} finally {
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
