#!/usr/bin/env node
/**
 * 主面板全局视图切换回归。
 *
 * 覆盖：
 *   - 完整 / 仅请求 / 仅响应三种模式与 active 状态
 *   - 单视图只隐藏另一分区，不销毁实例，切换后保留分区折叠状态
 *   - 展开行隐藏重复摘要，收起行展示当前阶段的摘要
 *   - 切换不改变顶栏搜索框宽度；360/420px 与英文菜单下不横向溢出
 *   - 刷新后恢复上次选择
 *
 * 用法：node mock/verify-lane-view.mjs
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

const scheme = (id, actions) => ({
  id,
  name: id,
  enabled: true,
  conditions: [],
  conditionMode: 'all',
  actions,
});
const response = (id) => ({
  id,
  name: id,
  open: true,
  executionMode: 'mock',
  language: 'json',
  responseText: '{"ok":true}',
  conditions: [],
  conditionMode: 'all',
});
const rule = (key, label, schemes, responses) => ({
  key,
  open: true,
  request: `/api/${key}`,
  requestDes: label,
  alias: label,
  matchType: 'normal',
  matchMethod: 'POST',
  lanes: { request: { enabled: true, schemes }, response: { enabled: true } },
  responses,
});
const groups = [
  {
    id: 'lane-group',
    summaryText: '视图回归',
    headerClass: 'ajax-tools-color-blue',
    collapsed: false,
    collapseActiveKeys: ['expanded'],
    interfaceList: [
      rule('expanded', '展开的规则', [scheme('request-scheme', { method: 'PUT' })], [response('response-scheme')]),
      rule('collapsed', '收起的规则', [], [response('collapsed-response')]),
    ],
  },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-lane-view-'));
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
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(
    async ({ list }) =>
      chrome.storage.local.set({
        ajaxDataList: list,
        ajaxToolsSwitchOn: true,
        ajaxToolsSkin: 'light',
        ajaxToolsLocale: 'zh',
        ajaxToolsLaneView: 'both',
        iframeVisible: false,
      }),
    { list: groups },
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="lane-view-switch"]').waitFor();

  const optionLabels = {
    both: /完整视图|Full view/,
    request: /仅请求|Request only/,
    response: /仅响应|Response only/,
  };
  async function selectMode(mode) {
    await page.locator('[data-testid="lane-view-switch"]').click();
    const item = page.locator('.n-dropdown-option-body__label').filter({ hasText: optionLabels[mode] }).first();
    await item.waitFor({ state: 'visible' });
    await item.click();
    await page.waitForTimeout(180);
  }
  const activeMode = () => page.locator('[data-testid="lane-view-switch"]').getAttribute('data-lane-view-current');
  const storedMode = () =>
    page.evaluate(async () => (await chrome.storage.local.get('ajaxToolsLaneView')).ajaxToolsLaneView);

  check('默认完整视图', (await activeMode()) === 'both');
  check(
    '视图切换收在顶栏工具栏',
    (await page.locator('.at-topbar [data-testid="lane-view-switch"]').count()) === 1 &&
      (await page.locator('[data-testid="lane-view-bar"]').count()) === 0 &&
      (await page.locator('[data-testid="lane-view-switch"]').innerText()).includes('完整视图'),
  );
  check(
    '完整视图同时显示两阶段',
    (await page.locator('[data-rule-key="expanded"] .at-lane-request').isVisible()) &&
      (await page.locator('[data-rule-key="expanded"] .at-lane-response').isVisible()),
  );

  const initialSearchWidth = (await page.locator('.at-search').boundingBox()).width;
  const expandedInitially = await page
    .locator('[data-rule-key="expanded"]')
    .evaluate((el) => el.classList.contains('n-collapse-item--active'));
  check('首条规则默认展开', expandedInitially);

  await page.locator('[data-rule-key="expanded"] [data-lane-collapse="response"]').click();
  await page.waitForTimeout(120);
  check(
    '可折叠响应分区',
    await page
      .locator('[data-rule-key="expanded"] .at-lane-response')
      .evaluate((el) => el.classList.contains('is-collapsed')),
  );

  await selectMode('request');
  check('切到仅请求', (await activeMode()) === 'request' && (await storedMode()) === 'request');
  check(
    '仅请求隐藏响应但保留实例',
    (await page.locator('[data-rule-key="expanded"] .at-lane-request').isVisible()) &&
      !(await page.locator('[data-rule-key="expanded"] .at-lane-response').isVisible()) &&
      (await page.locator('[data-rule-key="expanded"] .at-lane-response').count()) === 1,
  );
  check(
    '请求单视图保留标题、隐藏长说明',
    (await page.locator('[data-rule-key="expanded"] .at-lane-request .at-lane-title').isVisible()) &&
      !(await page.locator('[data-rule-key="expanded"] .at-lane-request .at-lane-hint').isVisible()),
  );
  check(
    '展开行不重复显示阶段摘要',
    (await page.locator('[data-rule-key="expanded"] .at-lane-chip-inline').count()) === 0,
  );
  check(
    '收起行内联显示当前阶段摘要',
    (await page.locator('[data-rule-key="collapsed"] [data-lane-chip="request"]').isVisible()) &&
      (await page.locator('[data-rule-key="collapsed"] [data-lane-chip="response"]').count()) === 0,
  );
  const requestSearchWidth = (await page.locator('.at-search').boundingBox()).width;
  check(
    '切换视图不挤压顶栏搜索',
    Math.abs(requestSearchWidth - initialSearchWidth) <= 1,
    `${initialSearchWidth} -> ${requestSearchWidth}`,
  );

  await selectMode('both');
  check(
    '切回完整视图保留分区折叠',
    (await page.locator('[data-rule-key="expanded"] .at-lane-response').isVisible()) &&
      (await page
        .locator('[data-rule-key="expanded"] .at-lane-response')
        .evaluate((el) => el.classList.contains('is-collapsed'))),
  );
  check(
    '切换视图不改变规则展开状态',
    await page.locator('[data-rule-key="expanded"]').evaluate((el) => el.classList.contains('n-collapse-item--active')),
  );

  await selectMode('response');
  check('切到仅响应', (await activeMode()) === 'response' && (await storedMode()) === 'response');
  check(
    '仅响应只显示响应分区',
    (await page.locator('[data-rule-key="expanded"] .at-lane-response').isVisible()) &&
      !(await page.locator('[data-rule-key="expanded"] .at-lane-request').isVisible()),
  );
  check(
    '响应单视图保留阶段标题',
    await page.locator('[data-rule-key="expanded"] .at-lane-response .at-lane-title').isVisible(),
  );
  check(
    '响应收起行显示响应摘要',
    (await page.locator('[data-rule-key="collapsed"] [data-lane-chip="response"]').isVisible()) &&
      (await page.locator('[data-rule-key="collapsed"] [data-lane-chip="request"]').count()) === 0,
  );

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="lane-view-switch"]').waitFor();
  check('刷新后恢复仅响应', (await activeMode()) === 'response');

  for (const width of [420, 360]) {
    await page.setViewportSize({ width, height: 820 });
    await page.waitForTimeout(180);
    const geometry = await page.evaluate(() => {
      const topbar = document.querySelector('.at-topbar');
      const search = document.querySelector('.at-search');
      const viewButton = document.querySelector('[data-testid="lane-view-switch"]');
      const viewLabel = document.querySelector('.at-view-switch-label');
      const box = viewButton.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        topbarOverflow: topbar.scrollWidth - topbar.clientWidth,
        searchWidth: search.getBoundingClientRect().width,
        viewButtonVisible: box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= window.innerWidth,
        viewLabelHidden: getComputedStyle(viewLabel).display === 'none',
      };
    });
    check(
      `${width}px 无横向溢出`,
      geometry.docOverflow <= 1 &&
        geometry.topbarOverflow <= 1 &&
        geometry.viewButtonVisible &&
        geometry.viewLabelHidden,
      JSON.stringify(geometry),
    );
    check(`${width}px 搜索框仍可用`, geometry.searchWidth >= 44, `${geometry.searchWidth}px`);
  }

  await page.evaluate(async () => chrome.storage.local.set({ ajaxToolsLocale: 'en' }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="lane-view-switch"]').waitFor();
  await page.locator('[data-testid="lane-view-switch"]').click();
  const englishMenu = page.locator('.n-dropdown-menu').filter({ hasText: 'Response only' }).first();
  await englishMenu.waitFor({ state: 'visible' });
  const menuBox = await englishMenu.boundingBox();
  check(
    '360px 英文下拉菜单不越界',
    !!menuBox && menuBox.x >= -1 && menuBox.x + menuBox.width <= 361,
    JSON.stringify(menuBox),
  );
  await page.keyboard.press('Escape');

  await page.evaluate(async () => chrome.storage.local.set({ ajaxToolsLaneView: 'request' }));
  await page.waitForTimeout(180);
  check('其他面板修改后实时同步', (await activeMode()) === 'request');

  await page.close();
} finally {
  await ctx.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
