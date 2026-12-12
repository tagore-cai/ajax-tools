/**
 * 未匹配分组：不应因为「当前页不匹配」而失去任何编辑能力。
 * 这是回归测试——曾经整组被锁死（改名/页面范围/组规则/开关/删除/加规则/拖拽全禁）。
 */
import { chromium } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { inspectedTab } from './inspected-tab.mjs';
import { upgradeGroups } from './ruleFixture.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/usr/bin/chromium';
const PAGE_URL = 'https://shop.example.com/order/list';

const rule = (key, o = {}) => ({
  key,
  open: true,
  matchType: 'normal',
  matchMethod: 'GET',
  request: '/api/x',
  requestDes: 'x',
  alias: 'x',
  sourceUrl: 'https://api.example.com/api/x',
  replacementMethod: '',
  replacementUrl: '',
  replacementStatusCode: '',
  headers: '',
  requestPayloadText: '',
  responseText: '{"ok":1}',
  language: 'json',
  ...o,
});

const matched = {
  summaryText: '本页匹配',
  collapseActiveKeys: [],
  headerClass: 'ajax-tools-color-blue',
  pageUrlFilter: '',
  interfaceList: [rule('m1', { request: '/api/order/list', alias: '订单列表' })],
};
const unmatched = {
  summaryText: '其它页面',
  collapseActiveKeys: ['u1'],
  headerClass: 'ajax-tools-color-cyan',
  pageUrlFilter: '/cart/',
  interfaceList: [rule('u1', { request: '/api/cart/list', alias: '购物车' })],
};

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + name + (detail ? '：' + detail : ''));
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unmatched-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
const extId = new URL(worker.url()).host;
const inspected = await inspectedTab(ctx, worker, PAGE_URL);
const page = await ctx.newPage();
await page.setViewportSize({ width: 1180, height: 900 });

const readGroups = () =>
  worker.evaluate(async () => {
    const s = await chrome.storage.local.get('ajaxDataList');
    return s.ajaxDataList ?? [];
  });

await page.goto('chrome-extension://' + extId + `/main.html?tabId=${inspected.tabId}`, {
  waitUntil: 'domcontentloaded',
});
await worker.evaluate(
  async (payload) => {
    await chrome.storage.local.set({
      ajaxDataList: payload.groups,
      ajaxToolsShowUnmatchedGroups: true,
      ajaxToolsLocale: 'zh',
      ajaxToolsSkin: 'light',
    });
  },
  { groups: upgradeGroups([matched, unmatched]) },
);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const cards = page.locator('.ajax-tools-group');
const unmatchedCard = cards.nth(1);

check('未匹配组可见', (await unmatchedCard.count()) === 1);
check(
  '未匹配组带标记',
  (await unmatchedCard.locator('.at-unmatched-badge').count()) === 1,
  await unmatchedCard
    .locator('.at-unmatched-badge')
    .innerText()
    .catch(() => ''),
);

// 1) 改名
const nameInput = unmatchedCard.locator('.at-group-name input');
check('组名输入框可编辑', !(await nameInput.isDisabled().catch(() => true)));
await nameInput.fill('改名成功');
await page.waitForTimeout(600);
let groups = await readGroups();
check('改名已落库', groups[1]?.summaryText === '改名成功', JSON.stringify(groups[1]?.summaryText));

// 2) 页面范围可改
const scopeBtn = unmatchedCard.locator('.at-scope-chip');
check('页面范围按钮存在', (await scopeBtn.count()) === 1);
await scopeBtn.click();
await page.waitForTimeout(400);
const scopeInput = page.locator('.at-scope-panel input').first();
check('页面范围输入框可编辑', !(await scopeInput.isDisabled().catch(() => true)));
await page.keyboard.press('Escape');
await page.waitForTimeout(300);

// 3) 组开关可用
const groupSwitch = unmatchedCard.locator('.n-switch').first();
check('组开关可点', (await groupSwitch.count()) === 1);
await groupSwitch.click();
await page.waitForTimeout(600);
groups = await readGroups();
check(
  '组开关落库（全部禁用）',
  groups[1]?.interfaceList.every((r) => r.open === false),
  JSON.stringify(groups[1]?.interfaceList.map((r) => r.open)),
);
await groupSwitch.click();
await page.waitForTimeout(600);

// 4) 加规则
const addBtn = unmatchedCard.locator('.ajax-tools-add-rule');
check('加规则按钮可见', (await addBtn.count()) === 1);
await addBtn.click();
await page.waitForTimeout(700);
groups = await readGroups();
check('加规则成功', groups[1]?.interfaceList.length === 2, '共 ' + (groups[1]?.interfaceList.length ?? 0) + ' 条');

// 5) 组菜单含删除
const menuBtn = unmatchedCard.locator('.ajax-tools-iframe-body-header .at-icon-btn').last();
await menuBtn.click();
await page.waitForTimeout(400);
const menuText = await page
  .locator('.n-dropdown-option')
  .allInnerTexts()
  .catch(() => []);
check('组菜单可打开', menuText.length > 0, menuText.join(' / '));
check(
  '组菜单含删除',
  menuText.some((x) => x.includes('删除')),
);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);

// 6) 规则可编辑（开关 + 展开）
const ruleSwitch = unmatchedCard.locator('.at-rule-item .n-switch').first();
check('规则开关可点', (await ruleSwitch.count()) === 1);
const beforeOpen = (await readGroups())[1]?.interfaceList[0]?.open;
await ruleSwitch.click();
await page.waitForTimeout(600);
groups = await readGroups();
check(
  '规则开关落库（取反）',
  groups[1]?.interfaceList[0]?.open === !beforeOpen,
  beforeOpen + ' → ' + groups[1]?.interfaceList[0]?.open,
);

// 7) 拖拽可用（把手可拖）
const handle = unmatchedCard.locator('.at-drag-handle').first();
check(
  '拖拽把手可拖',
  (await handle.getAttribute('draggable')) === 'true',
  String(await handle.getAttribute('draggable')),
);

// 8) 删除组真的能删
const before = (await readGroups()).length;
await menuBtn.click();
await page.waitForTimeout(400);
await page.locator('.n-dropdown-option').filter({ hasText: '删除' }).first().click();
await page.waitForTimeout(800);
groups = await readGroups();
check('删除组生效', groups.length === before - 1, before + ' → ' + groups.length);

await ctx.close();
fs.rmSync(tmp, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
console.log(
  '\n' +
    (failed.length ? '\x1b[31m' + failed.length + ' 项失败\x1b[0m' : '\x1b[32m全部通过\x1b[0m') +
    '（' +
    results.length +
    ' 项）',
);
process.exit(failed.length ? 1 : 0);
