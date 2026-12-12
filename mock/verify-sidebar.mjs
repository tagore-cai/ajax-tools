#!/usr/bin/env node
/**
 * 侧栏规则 / 筛选 / 拖拽 / 只读分组 / 二进制 / 类型 / 录制 / 侧栏开关 的浏览器回归。
 *
 * 真实扩展 + 真实页面；断言全部落在 DOM 与 storage 上，不依赖实现细节的类名顺序。
 *
 * 用法：BROWSER_BIN=/usr/bin/chromium node mock/verify-sidebar.mjs
 * 前置：pnpm build
 */

import fs from 'node:fs';
import { inspectedTab } from './inspected-tab.mjs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { upgradeGroups, upgradeRule } from './ruleFixture.mjs';
import { seedRules } from './panelHelpers.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
// 端口可由环境变量覆盖：并行跑多个套件时避免抢占（默认值保持不变）
const PORT = Number(process.env.PORT || 5201);
const BASE = 'http://127.0.0.1:' + PORT;

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed += 1;
  }
  console.log((ok ? '✔' : '✘') + ' ' + label + (detail ? '：' + detail : ''));
}
const eq = (label, actual, expected) =>
  check(
    label,
    JSON.stringify(actual) === JSON.stringify(expected),
    JSON.stringify(actual) + ' ≠ ' + JSON.stringify(expected),
  );

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/json')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end('{"from":"server"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><title>sidebar</title><h1>sidebar</h1>');
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

const rule = (key, extra = {}) => ({
  key,
  open: true,
  matchType: 'normal',
  matchMethod: 'POST',
  request: '/api/order/create',
  requestDes: '创建订单',
  alias: '创建订单',
  sourceUrl: 'https://api.example.com/api/order/create?from=web',
  replacementMethod: '',
  replacementUrl: '',
  replacementStatusCode: '',
  headers: '',
  requestPayloadText: '',
  responseText: '{"code":0}',
  language: 'json',
  ...extra,
});

const groups = () =>
  upgradeGroups([
    {
      summaryText: '当前页分组',
      collapseActiveKeys: ['g1-a', 'g1-b'],
      headerClass: 'ajax-tools-color-blue',
      pageUrlFilter: '',
      interfaceList: [
        rule('g1-a', {
          responses: [
            {
              id: 'g1-a-default',
              name: '默认',
              open: true,
              conditions: [],
              conditionMode: 'all',
              responseText: '{"code":0}',
              language: 'json',
            },
            {
              id: 'g1-a-branch',
              name: '条件响应',
              open: true,
              conditions: [],
              conditionMode: 'all',
              responseText: '{"branch":true}',
              language: 'json',
            },
          ],
        }),
        rule('g1-b', {
          request: '/api/order/detail',
          alias: '订单详情',
          sourceUrl: 'https://api.example.com/api/order/detail?id=1',
        }),
      ],
    },
    {
      summaryText: '第二个匹配分组',
      collapseActiveKeys: ['g2-a'],
      headerClass: 'ajax-tools-color-green',
      pageUrlFilter: '/order/',
      interfaceList: [rule('g2-a', { request: '/api/cart/list', alias: '购物车' })],
    },
    {
      summaryText: '其它页面分组',
      collapseActiveKeys: ['g3-a'],
      headerClass: 'ajax-tools-color-cyan',
      pageUrlFilter: '/cart/',
      interfaceList: [rule('g3-a', { request: '/api/coupon/list', alias: '优惠券' })],
    },
  ]);

/** 1x1 透明 PNG（二进制上传用例） */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-sidebar-'));
const server = await startServer();
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: process.env.HEADLESS !== '0',
  args: [
    '--no-first-run',
    '--disable-extensions-except=' + EXT,
    '--load-extension=' + EXT,
    '--enable-unsafe-extension-debugging',
  ],
});

try {
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
  const extId = new URL(worker.url()).host;
  const inspected = await inspectedTab(ctx, worker, 'https://shop.example.com/order/list');
  const MAIN = 'chrome-extension://' + extId + `/main.html?tabId=${inspected.tabId}`;
  const UN = 'chrome-extension://' + extId + '/unetwork.html';

  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(MAIN, { waitUntil: 'domcontentloaded' });
  await worker.evaluate(async (list) => {
    await chrome.storage.local.set({
      ajaxDataList: list,
      ajaxToolsShowUnmatchedGroups: false,
      ajaxToolsSwitchOn: true,
      ajaxToolsCaptureOn: false,
      ajaxToolsLocale: 'zh',
      iframeVisible: false,
    });
  }, groups());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);

  /* ---------- 1. 行头只展示路径 + 别名 ---------- */
  console.log('\n[1] 行头');
  // 三个分组：前两组匹配当前页面（默认显示），第三组不匹配（隐藏）
  const rowCount = await page.locator('.at-rule-item').count();
  eq('可见规则行数量', rowCount, 3);
  const row = page.locator('.at-rule-item').first();
  // 路径与别名现在是就地可编辑的 input：innerText 取不到 value，必须读 inputValue
  const rowPath = await row.locator('input.at-rule-path').inputValue();
  const rowAlias = await row.locator('input.at-rule-alias').inputValue();
  check('行头含完整路径（带查询串）', rowPath.includes('/api/order/create?from=web'), rowPath);
  check('行头含别名', rowAlias.includes('创建订单'), rowAlias);
  check('行头路径可编辑', (await row.locator('input.at-rule-path').count()) === 1);
  check('行头别名可编辑', (await row.locator('input.at-rule-alias').count()) === 1);
  check('没有旧的备注输入框', (await row.locator('.ajax-tools-iframe-request-des-input').count()) === 0);
  check(
    '行头显示响应处理分区摘要',
    (await row.locator('[data-lane-chip="response"]').count()) === 1 &&
      (await row.locator('[data-lane-chip="response"]').innerText()).includes('Mock 2'),
  );
  check('行头显示请求改写分区摘要', (await row.locator('[data-lane-chip="request"]').count()) === 1);
  check('有拖拽把手', (await row.locator('.at-drag-handle').count()) === 1);

  /* ---------- 2. 变体条件 ---------- */
  console.log('\n[2] 变体条件');
  // 两个分区里存的是响应方案列表；规则夹具预置两行，条件操作只应修改第一行
  check('当前规则有 2 个响应方案', (await row.locator('.at-variant').count()) === 2);
  await row.locator('.at-variant').first().locator('.at-cond-edit').click();
  await page.waitForTimeout(400);
  await page.locator('.at-cond-panel .at-filter-add').click();
  await page.waitForTimeout(300);
  const filterRow = page.locator('.at-cond-panel .at-filter-row').first();
  check('新增一行条件', (await filterRow.count()) === 1);
  // 字段：请求体；关系：包含；key：a.b；值：hello
  await filterRow.locator('.at-filter-field').click();
  await page.locator('.n-base-select-option', { hasText: '请求体' }).first().click();
  await filterRow.locator('.at-filter-key input').fill('a.b');
  await filterRow.locator('.at-filter-value input').fill('hello');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  const storedFilters = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return ajaxDataList[0].interfaceList[0].responses?.[0]?.conditions ?? [];
  });
  eq('条件已落库到变体', storedFilters.length, 1);
  eq(
    '条件字段/关系/值',
    [storedFilters[0]?.field, storedFilters[0]?.op, storedFilters[0]?.key, storedFilters[0]?.value],
    ['body', 'contains', 'a.b', 'hello'],
  );
  eq('变体头显示条件胶囊', (await row.locator('.at-cond-chip').innerText()).trim(), '请求体.a.b 包含 hello');

  /* ---------- 3. 类型切换 / 格式化 ---------- */
  console.log('\n[3] 类型与格式化');

  // 展开的是第 1 条（nth(1) 在「筛选弹窗保存后」列表重排过），按 key 重新定位
  const sseItem = page.locator('.at-rule-item[data-rule-key="g1-b"]');
  if ((await sseItem.locator('.at-rule-body').count()) === 0) {
    await sseItem.locator('.ajax-tools-rule-row1').click();
    await page.waitForTimeout(500);
  }
  const second = sseItem;
  await second.locator('.at-variant-type').first().click();
  await page.locator('.n-base-select-option', { hasText: /^SSE$/ }).first().click();
  await page.waitForTimeout(400);
  const storedSse = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return ajaxDataList[0].interfaceList[1];
  });
  eq('SSE 写进响应方案的执行类型', storedSse.responses?.[0]?.language, 'sse');
  eq('SSE 写进响应方案的 streamKind', storedSse.responses?.[0]?.streamKind, 'sse');
  // 正文默认收起；展开后编辑内联文本，再点「规范帧」
  await second.locator('[data-variant-body-toggle]').first().click();
  await page.waitForTimeout(250);
  await second.locator('.at-code-input').fill('event: message\ndata: {"n":1}\n\ndata: [DONE]');
  await page.waitForTimeout(500);
  await second.locator('.at-code-format', { hasText: '规范帧' }).click();
  await page.waitForTimeout(500);
  const formatted = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    const rule = ajaxDataList[0].interfaceList[1];
    return rule.responses?.[0]?.responseText ?? '';
  });
  check(
    'SSE 规范帧：data 拆行',
    formatted.includes('data: {\ndata:     "n": 1\ndata: }'),
    JSON.stringify(formatted).slice(0, 80),
  );
  check(
    'SSE 内联区不再显示帧预览',
    (await second.locator('.at-frame').count()) === 0,
    String(await second.locator('.at-frame').count()),
  );

  /* ---------- 4. 组内拖拽排序 ---------- */
  console.log('\n[4] 拖拽');
  const drag = async (fromKey, toKey, position, copy = false) =>
    page.evaluate(
      ([from, to, pos, cp]) => {
        const rows = [...document.querySelectorAll('.at-rule-item')];
        const byKey = (key) =>
          rows.find(
            (el) =>
              el.querySelector('[draggable="true"]')?.closest('.at-rule-item') === el && el.dataset.ruleKey === key,
          ) ?? null;
        // 用 data-rule-key 定位；没有就退回按顺序取
        const fromEl = byKey(from) ?? rows[Number(from)];
        const toEl = byKey(to) ?? rows[Number(to)];
        if (!fromEl || !toEl) return { error: 'row-not-found' };
        const handle = fromEl.querySelector('[draggable="true"]');
        const header = toEl.querySelector('.ajax-tools-rule-row1');
        const rect = header.getBoundingClientRect();
        const clientY = pos === 'before' ? rect.top + 2 : rect.bottom - 2;
        const dt = new DataTransfer();
        handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        header.dispatchEvent(
          new DragEvent('dragover', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientY,
            altKey: cp,
            metaKey: cp,
          }),
        );
        header.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientY,
            altKey: cp,
            metaKey: cp,
          }),
        );
        handle.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
        return { ok: true };
      },
      [fromKey, toKey, position, copy],
    );

  const orderOf = () =>
    page.evaluate(async () => {
      const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
      return (ajaxDataList[0]?.interfaceList ?? []).map((r) => r.key);
    });
  eq('初始顺序', await orderOf(), ['g1-a', 'g1-b']);
  // 把第二行拖到第一行上面（组内上移）
  const dragResult = await drag('g1-b', 'g1-a', 'before');
  await page.waitForTimeout(600);
  eq('组内拖拽后顺序', await orderOf(), ['g1-b', 'g1-a']);
  check('拖拽事件已派发', dragResult.ok === true, JSON.stringify(dragResult));

  // 跨组拖动：第一组首行 → 第二个匹配分组末尾
  await drag('g1-b', 'g2-a', 'after');
  await page.waitForTimeout(600);
  const crossGroup = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return {
      first: (ajaxDataList[0]?.interfaceList ?? []).map((r) => r.key),
      second: (ajaxDataList[1]?.interfaceList ?? []).map((r) => r.key),
    };
  });
  eq('跨组：源组剩 1 条', crossGroup.first, ['g1-a']);
  eq('跨组：目标组追加到末尾', crossGroup.second, ['g2-a', 'g1-b']);

  // 未匹配分组只是「不在本页生效」，不是无权限：必须能拖入
  await page.locator('[data-testid="toggle-unmatched"]').click();
  await page.waitForTimeout(500);
  await drag('g1-a', 'g3-a', 'after');
  await page.waitForTimeout(500);
  const afterUnmatchedDrag = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return {
      first: (ajaxDataList[0]?.interfaceList ?? []).map((r) => r.key),
      third: (ajaxDataList[2]?.interfaceList ?? []).map((r) => r.key),
    };
  });
  eq('未匹配分组可以拖入（源组已移出）', afterUnmatchedDrag.first, []);
  eq('未匹配分组可以拖入（目标组已收到）', afterUnmatchedDrag.third, ['g3-a', 'g1-a']);
  // 恢复快照，保证后续用例的前置状态与文件开头一致
  await worker.evaluate(async (list) => {
    await chrome.storage.local.set({ ajaxDataList: list, ajaxToolsShowUnmatchedGroups: false });
  }, groups());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);

  // Alt 拖拽复制
  await drag('g1-a', 'g1-a', 'after', true);
  await page.waitForTimeout(600);
  const afterCopy = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return (ajaxDataList[0]?.interfaceList ?? []).map((r) => r.key);
  });
  eq('Alt 拖拽复制：条数 +1', afterCopy.length, 3);
  check(
    '复制出的是新 key',
    afterCopy.length === 3 && afterCopy[1] !== 'g1-a' && new Set(afterCopy).size === 3,
    JSON.stringify(afterCopy),
  );

  /* ---------- 5. 菜单复制规则 ---------- */
  console.log('\n[5] 复制规则');
  await page.locator('.at-rule-item').first().locator('.at-rule-actions .at-icon-btn').click();
  await page.waitForTimeout(300);
  await page.locator('.n-dropdown-option-body__label', { hasText: '复制规则' }).first().click();
  await page.waitForTimeout(600);
  const copied = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return (ajaxDataList[0]?.interfaceList ?? []).map((r) => ({ key: r.key, alias: r.alias }));
  });
  eq('菜单复制：条数 +1', copied.length, 4);
  check(
    '副本别名带标记',
    copied.some((r) => (r.alias ?? '').includes('已复制规则')),
    JSON.stringify(copied.map((r) => r.alias)),
  );

  /* ---------- 6. 未匹配分组：默认隐藏 / 切换后只读 ---------- */
  console.log('\n[6] 未匹配分组');
  const groupTitles = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.ajax-tools-group')].map((el) => ({
        title: el.querySelector('.at-group-name input')?.value ?? '',
        readonly: el.classList.contains('is-unmatched'),
      })),
    );
  const beforeToggle = await groupTitles();
  eq(
    '未匹配分组默认不显示',
    beforeToggle.map((g) => g.title),
    ['当前页分组', '第二个匹配分组'],
  );
  const toggle = page.locator('[data-testid="toggle-unmatched"]');
  check('顶部有未匹配分组开关', (await toggle.count()) === 1);
  await toggle.click();
  await page.waitForTimeout(500);
  const afterToggle = await groupTitles();
  eq(
    '切换后全部显示',
    afterToggle.map((g) => g.title),
    ['当前页分组', '第二个匹配分组', '其它页面分组'],
  );
  check('未匹配分组有视觉标记', afterToggle[2]?.readonly === true, JSON.stringify(afterToggle[2]));
  const readonlyChecks = await page.evaluate(() => {
    const group = [...document.querySelectorAll('.ajax-tools-group')][2];
    if (!group) return null;
    return {
      nameDisabled: !!group.querySelector('.at-group-name input')?.disabled,
      switchDisabled: !!group.querySelector('.n-switch')?.classList.contains('n-switch--disabled'),
      hasBadge: !!group.querySelector('.at-unmatched-badge'),
      noAdd: !group.querySelector('.ajax-tools-add-rule'),
      noMenu: !group.querySelector('.at-icon-btn'),
    };
  });
  // 未匹配 ≠ 无权限：改名 / 开关 / 加规则 / 菜单全部必须可用
  check('组名输入可用', readonlyChecks?.nameDisabled === false, JSON.stringify(readonlyChecks));
  check('组开关可用', readonlyChecks?.switchDisabled === false, JSON.stringify(readonlyChecks));
  check('有未匹配徽标', readonlyChecks?.hasBadge === true, JSON.stringify(readonlyChecks));
  check('有添加规则按钮', readonlyChecks?.noAdd === false, JSON.stringify(readonlyChecks));
  check('有组菜单', readonlyChecks?.noMenu === false, JSON.stringify(readonlyChecks));
  await toggle.click();
  await page.waitForTimeout(400);

  /* ---------- 7. 二进制：徽标 / 上传 / 预览 ---------- */
  console.log('\n[7] 二进制');
  await page.evaluate(async (b64) => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    ajaxDataList[0].interfaceList.push({
      key: 'bin-rule',
      open: true,
      matchType: 'normal',
      matchMethod: 'GET',
      request: '/api/image',
      requestDes: '图片',
      alias: '图片',
      sourceUrl: 'https://api.example.com/api/image',
      replacementStatusCode: '',
      responseText: '',
      language: 'json',
      sseKeepOpen: false,
      lanes: { request: { enabled: true, schemes: [] }, response: { enabled: true } },
      responses: [
        {
          id: 'bin-v1',
          name: '',
          open: true,
          conditions: [],
          conditionMode: 'all',
          executionMode: 'mock',
          responseText: '',
          language: 'binary',
        },
      ],
    });
    await chrome.storage.local.set({ ajaxDataList });
    window.__PNG__ = b64;
  }, PNG.toString('base64'));
  await page.waitForTimeout(700);
  // 行头路径在 input 的 value 里，hasText 匹配不到文本节点 → 按 data-rule-key 定位
  const binKey = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    for (const g of ajaxDataList) {
      const hit = (g.interfaceList ?? []).find((r) => String(r.request ?? '').includes('/api/image'));
      if (hit) return hit.key;
    }
    return null;
  });
  const binRow = page.locator('.at-rule-item[data-rule-key="' + binKey + '"]').first();
  // 二进制类型显示在响应方案自己的下拉里；先展开父规则，正文仍默认收起
  await binRow.locator('.at-rule-method').click();
  await page.waitForTimeout(500);
  check(
    '响应方案类型下拉显示 BIN',
    (await binRow.locator('.at-variant-type').innerText()).includes('BIN'),
    await binRow.locator('.at-variant-type').innerText(),
  );
  await binRow.locator('[data-variant-body-toggle]').click();
  await page.waitForTimeout(300);
  const dropzone = binRow.locator('.at-binary-drop');
  check(
    '展开方案正文后是上传区而不是文本编辑器',
    (await dropzone.count()) === 1 && (await binRow.locator('.at-code-input').count()) === 0,
  );
  // 通过隐藏 input 上传图片
  const pngPath = path.join(tmp, 'dot.png');
  fs.writeFileSync(pngPath, PNG);
  await binRow.locator('input[type=file]').setInputFiles(pngPath);
  await page.waitForTimeout(900);
  const binStored = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    const rule = (ajaxDataList[0]?.interfaceList ?? []).find((r) => r.key === 'bin-rule');
    // 二进制引用挂在变体上（扁平字段只是老数据的读取入口）
    const variant = (rule?.responses ?? []).find((v) => v.binaryKey) ?? rule?.responses?.[0];
    return { binaryKey: variant?.binaryKey, meta: variant?.binaryMeta, language: variant?.language };
  });
  check(
    '上传后写入 binaryKey',
    typeof binStored.binaryKey === 'string' && binStored.binaryKey.length > 0,
    JSON.stringify(binStored),
  );
  eq('上传后 language=binary', binStored.language, 'binary');
  eq('元信息带文件名/大小/mime', [binStored.meta?.name, binStored.meta?.mime], ['dot.png', 'image/png']);
  check('图片预览出现', (await binRow.locator('.at-binary-preview img').count()) === 1);
  const idbHasBlob = await page.evaluate(async (key) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('ajax-tools-response-cache');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return new Promise((resolve) => {
      const tx = db.transaction('entries', 'readonly');
      const get = tx.objectStore('entries').get(key);
      get.onsuccess = () => resolve(!!get.result?.blob);
      get.onerror = () => resolve(false);
    });
  }, binStored.binaryKey);
  check('Blob 存在 IndexedDB', idbHasBlob === true);

  /* ---------- 8. U-Network：录制即时生效（不刷新） ---------- */
  console.log('\n[8] U-Network 录制');
  // 关掉拦截开关，证明「录制」不依赖拦截开启
  await worker.evaluate(async () => chrome.storage.local.set({ ajaxToolsSwitchOn: false }));
  await page.waitForSelector('.at-paused-banner');
  check('外部切换拦截开关时已打开主面板同步暂停状态', await page.locator('.at-paused-banner').isVisible());
  const appPage = await ctx.newPage();
  await appPage.goto(BASE + '/page', { waitUntil: 'domcontentloaded' });
  await appPage.waitForFunction(() => window.__ajaxToolsPageScript === true, null, { timeout: 10000 });
  const tabId = await worker.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      const full = await chrome.tabs.get(tab.id);
      if ((full.url ?? '').includes('127.0.0.1:')) return full.id;
    }
    return undefined;
  });
  const un = await ctx.newPage();
  await un.setViewportSize({ width: 1280, height: 820 });
  await un.goto(UN + '?tabId=' + tabId, { waitUntil: 'domcontentloaded' });
  await un.waitForSelector('[data-testid="record"]', { timeout: 10000 });
  await un.waitForTimeout(600);
  await un.locator('[data-testid="record"]').click();
  await un.waitForTimeout(400);
  const captureOn = await un.evaluate(
    async () => (await chrome.storage.local.get('ajaxToolsCaptureOn')).ajaxToolsCaptureOn,
  );
  eq('录制意愿已落库', captureOn, true);
  // 不刷新页面，直接发请求 → 应立刻出现在表格里
  await appPage.evaluate(() => fetch('/api/json/live?case=sidebar-live').then((r) => r.text()));
  await appPage.waitForTimeout(1500);
  // Name 列只显示末段路径，完整 URL 在 title 上：两个都收，按 URL 判定
  const liveRows = await un.evaluate(() =>
    [...document.querySelectorAll('.n-data-table-tbody tr')].map((tr) => ({
      text: tr.innerText.replace(/\s+/g, ' '),
      title: [...tr.querySelectorAll('[title]')].map((el) => el.getAttribute('title')).join(' '),
    })),
  );
  check(
    '未刷新即可捕获新请求',
    liveRows.some((row) => row.title.includes('/api/json/live')),
    JSON.stringify(liveRows).slice(0, 240),
  );

  /* ---------- 9. 侧栏按钮二次点击关闭 ---------- */
  console.log('\n[9] 侧栏开关');
  await appPage.waitForSelector('.ajax-interceptor-container', { timeout: 10000 });
  await un.locator('[data-testid="open-side-panel"]').click();
  await appPage.waitForTimeout(700);
  const tx = () =>
    appPage.evaluate(() => {
      const el = document.querySelector('.ajax-interceptor-container');
      if (!el) return NaN;
      const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(el).transform);
      return m ? Number(m[1].split(',')[4]) : getComputedStyle(el).transform === 'none' ? 0 : NaN;
    });
  const openTx = await tx();
  eq('第一次点击展开侧栏', openTx, 0);
  await un.locator('[data-testid="open-side-panel"]').click();
  await appPage.waitForTimeout(700);
  const closedTx = await tx();
  check('第二次点击关闭侧栏', closedTx !== 0, String(closedTx));
  const closedTip = await un.evaluate(() => document.querySelector('.un-side-tip')?.textContent?.trim() ?? '');
  check('关闭时有提示', closedTip.includes('关闭'), closedTip);

  /* ---------- 10. 导入到分组（已有 / 新建） ---------- */
  console.log('\n[10] 导入到分组');
  await page.bringToFront();
  await seedRules(worker, [], {}, page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  const jsonPath = path.join(tmp, 'rules.json');
  fs.writeFileSync(
    jsonPath,
    JSON.stringify([
      upgradeRule({
        key: 'imp-1',
        open: true,
        matchType: 'normal',
        matchMethod: 'GET',
        request: '/api/imported',
        requestDes: '导入规则',
        responseText: '{"ok":true}',
        language: 'json',
      }),
    ]),
  );
  const openImport = async () => {
    await page.locator('[data-testid="main-menu"]').click();
    await page.waitForTimeout(300);
    await page.locator('.n-dropdown-option-body__label', { hasText: '导入' }).first().click();
    await page.waitForTimeout(400);
  };
  await openImport();
  await page.locator('.at-har-drop input[type=file]').setInputFiles(jsonPath);
  await page.waitForTimeout(500);
  check('导入弹窗出现目标分组选择', (await page.locator('.at-import-target .at-group-picker').count()) === 1);
  await page.locator('.at-group-picker-select').click();
  await page.waitForTimeout(200);
  await page.locator('.n-base-select-option', { hasText: '＋ 新建分组' }).first().click();
  await page.waitForTimeout(200);
  await page.locator('.at-group-picker-name input').fill('导入新分组');
  await page.locator('.n-modal .n-card__footer button').last().click();
  await page.waitForTimeout(800);
  const imported = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return (ajaxDataList ?? []).map((g) => ({ name: g.summaryText, keys: (g.interfaceList ?? []).map((r) => r.key) }));
  });
  eq('新建分组导入', imported, [{ name: '导入新分组', keys: ['imp-1'] }]);

  // 再导入一次，选择已有分组
  const jsonPath2 = path.join(tmp, 'rules2.json');
  fs.writeFileSync(
    jsonPath2,
    JSON.stringify([
      upgradeRule({
        key: 'imp-2',
        open: true,
        matchType: 'normal',
        matchMethod: 'GET',
        request: '/api/imported2',
        requestDes: '第二条',
        responseText: '{"ok":2}',
        language: 'json',
      }),
    ]),
  );
  await openImport();
  await page.locator('.at-har-drop input[type=file]').setInputFiles(jsonPath2);
  await page.waitForTimeout(500);
  await page.locator('.at-group-picker-select').click();
  await page.waitForTimeout(200);
  await page.locator('.n-base-select-option', { hasText: '导入新分组' }).first().click();
  await page.locator('.n-modal .n-card__footer button').last().click();
  await page.waitForTimeout(800);
  const imported2 = await page.evaluate(async () => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    return (ajaxDataList ?? []).map((g) => ({ name: g.summaryText, keys: (g.interfaceList ?? []).map((r) => r.key) }));
  });
  eq('导入到已有分组', imported2, [{ name: '导入新分组', keys: ['imp-1', 'imp-2'] }]);

  await page.close();
  await appPage.close();
  await un.close();
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : '\n' + failed + ' 项失败');
process.exit(failed === 0 ? 0 : 1);
