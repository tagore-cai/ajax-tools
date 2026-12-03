/**
 * 响应变体：类型下拉常驻（二进制可切回）、条件分流、增删改。
 * 核心回归：曾经切成二进制后类型下拉消失，规则永久卡死无法切回。
 */
import { chromium } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/usr/bin/chromium';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + name + (detail ? '：' + detail : ''));
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'variant-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER, headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(worker.url()).host;
const page = await ctx.newPage();
await page.setViewportSize({ width: 1180, height: 1000 });

const seed = async (rules) => worker.evaluate(async (list) => {
  await chrome.storage.local.set({
    ajaxDataList: [{
      summaryText: '订单', collapseActiveKeys: list.map((r) => r.key), headerClass: 'ajax-tools-color-blue',
      pageUrlFilter: '', interfaceList: list,
    }],
    ajaxToolsLocale: 'zh', ajaxToolsSkin: 'light', ajaxToolsPageUrl: 'https://shop.example.com/order',
  });
}, rules);

const baseRule = {
  key: 'r1', open: true, matchType: 'normal', matchMethod: 'POST',
  request: '/api/order', requestDes: '订单', alias: '订单',
  sourceUrl: 'https://api.example.com/api/order',
  replacementMethod: '', replacementUrl: '', replacementStatusCode: '',
  headers: '', requestPayloadText: '', responseText: '{"code":0}', language: 'json',
};

const readRule = async () => {
  const list = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
  return list[0]?.interfaceList?.[0];
};

await page.goto('chrome-extension://' + extId + '/main.html', { waitUntil: 'domcontentloaded' });
await seed([baseRule]);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

console.log('\n[1] 老数据自动归一化');
check('老规则渲染出 1 个变体', await page.locator('.at-variant').count() === 1);
check('行头显示变体数 1', (await page.locator('.at-variant-count').innerText()).includes('1'));

console.log('\n[2] 添加变体');
await page.locator('.at-variant-add').click();
await page.waitForTimeout(600);
check('变体数变成 2', await page.locator('.at-variant').count() === 2);
let rule = await readRule();
check('落库 responses 有 2 项', rule?.responses?.length === 2, JSON.stringify(rule?.responses?.length));

console.log('\n[3] 类型下拉常驻（关键回归）');
const typeSelects = page.locator('.at-variant-type');
check('每个变体都有类型下拉', await typeSelects.count() === 2, String(await typeSelects.count()));

// 把第二个变体切成二进制
const secondType = typeSelects.nth(1);
await secondType.click();
await page.waitForTimeout(300);
await page.locator('.n-base-select-option', { hasText: /^BIN$/ }).first().click();
await page.waitForTimeout(700);
rule = await readRule();
check('第二个变体已切为二进制', rule?.responses?.[1]?.language === 'binary', JSON.stringify(rule?.responses?.map((v) => v.language)));
check('切二进制后类型下拉仍存在', await page.locator('.at-variant-type').count() === 2,
  '仍是 ' + (await page.locator('.at-variant-type').count()) + ' 个');

// 关键：切回 JSON
await page.keyboard.press('Escape');
await page.waitForTimeout(500);
const secondTypeAgain = page.locator('.at-variant-type').nth(1);
await secondTypeAgain.click();
await page.waitForTimeout(300);
// naive-ui 下拉是虚拟滚动：当前值是 BIN 时 JSON 被滚出可视区，先滚回顶部
await page.evaluate(() => {
  const list = document.querySelector('.n-virtual-list');
  if (list) list.scrollTop = 0;
});
await page.waitForTimeout(300);
await page.locator('.n-base-select-option', { hasText: /^JSON$/ }).first().click();
await page.waitForTimeout(700);
rule = await readRule();
check('二进制可以切回 JSON（修复卡死）', rule?.responses?.[1]?.language === 'json', JSON.stringify(rule?.responses?.map((v) => v.language)));
check('切回后二进制引用已清空', !rule?.responses?.[1]?.binaryKey);

console.log('\n[4] 条件分流（条件挂在兜底之上的那一行）');
// 新加的条件响应排在兜底前面：nth(0) 是它，nth(1) 是无条件的兜底（没有条件可编）
check('兜底行不渲染条件编辑按钮', (await page.locator('.at-variant').nth(1).locator('.at-cond-edit').count()) === 0);
check('兜底行有锁标记', (await page.locator('.at-variant').nth(1).locator('.at-fallback-chip').count()) === 1);
await page.locator('.at-variant').nth(0).locator('.at-cond-edit').click();
await page.waitForTimeout(400);
// 新行是「无条件且无内容」的惰性行，条件编辑器里不该有伪造的占位行
const condRows = await page.locator('.at-cond-panel .at-filter-row').count();
check('新行的条件编辑器是空的（没有伪造的占位条件）', condRows === 0, String(condRows));
await page.locator('.at-cond-panel .at-filter-add').click();
await page.waitForTimeout(300);
// 新条件行默认字段是 url（不需要 key），要按「查询参数」的分流场景先切字段
await page.locator('.at-cond-panel .at-filter-field').first().click();
await page.waitForTimeout(300);
await page.locator('.n-base-select-option', { hasText: '查询参数' }).first().click();
await page.waitForTimeout(300);
await page.locator('.at-cond-panel .at-filter-key input').first().fill('id');
await page.locator('.at-cond-panel .at-filter-value input').first().fill('999');
await page.waitForTimeout(400);
rule = await readRule();
check('条件行已落库', (rule?.responses?.[0]?.conditions?.length ?? 0) === 1,
  JSON.stringify(rule?.responses?.[0]?.conditions));
check('条件写的是条件行而不是兜底', (rule?.responses?.[1]?.conditions?.length ?? 0) === 0,
  JSON.stringify(rule?.responses?.[1]?.conditions));
const chip = page.locator('.at-variant').nth(0).locator('.at-cond-chip');
check('条件胶囊显示', await chip.count() === 1, await chip.innerText().catch(() => ''));

console.log('\n[5] 复制 / 删除 / 排序');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
const moreBtn = page.locator('.at-variant').nth(0).locator('.at-icon-btn').last();
await moreBtn.click();
await page.waitForTimeout(300);
await page.locator('.n-dropdown-option').filter({ hasText: '复制变体' }).first().click();
await page.waitForTimeout(600);
check('复制变体后共 3 个', await page.locator('.at-variant').count() === 3);

const before = (await readRule())?.responses?.length;
// 最后一行是兜底（不渲染删除项），要删就删中间那条副本
const midMore = page.locator('.at-variant').nth(1).locator('.at-icon-btn').last();
await midMore.click();
await page.waitForTimeout(300);
await page.locator('.n-dropdown-option').filter({ hasText: '删除变体' }).first().click();
await page.waitForTimeout(600);
rule = await readRule();
check('删除变体生效', rule?.responses?.length === before - 1, before + ' → ' + rule?.responses?.length);

console.log('\n[6] 至少保留一个变体');
const solo = [{ ...baseRule, responses: [{ id: 'only', name: '', open: true, conditions: [], conditionMode: 'all', responseText: '{}', language: 'json' }] }];
await seed(solo);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
await page.locator('.at-variant').first().locator('.at-icon-btn').last().click();
await page.waitForTimeout(300);
// 兜底是响应表的地板：结构约束用「不渲染」表达，不是置灰（置灰读起来像 bug）
const delCount = await page.locator('.n-dropdown-option').filter({ hasText: '删除变体' }).count();
const moveCount = await page.locator('.n-dropdown-option').filter({ hasText: /上移|下移/ }).count();
check('兜底行没有删除项', delCount === 0, String(delCount));
check('兜底行没有移动项', moveCount === 0, String(moveCount));
await page.keyboard.press('Escape');

await ctx.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log('\n' + (failed.length ? '\x1b[31m' + failed.length + ' 项失败\x1b[0m' : '\x1b[32m全部通过\x1b[0m') + '（' + results.length + ' 项）');
process.exit(failed.length ? 1 : 0);
