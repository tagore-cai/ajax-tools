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
const pageWarnings = [];
page.on('console', (message) => { if (message.type() === 'warning') pageWarnings.push(message.text()); });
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
// 连续新建两个空变体后，在第二行加条件必须仍落在第二行，第一行不应被「自动归属」。
await page.locator('.at-variant-add').click();
await page.waitForTimeout(500);
check('连续添加后有两个空变体和一个默认响应', await page.locator('.at-variant').count() === 3);
await page.locator('.at-variant').nth(1).locator('.at-cond-edit').click();
await page.locator('.at-cond-panel .at-filter-add').click();
await page.locator('.at-cond-panel .at-filter-value input').first().fill('/second-row');
await page.waitForTimeout(400);
rule = await readRule();
check('第二条空变体加条件后仍在第二行', rule?.responses?.[1]?.conditions?.[0]?.value === '/second-row'
  && (rule?.responses?.[0]?.conditions?.length ?? 0) === 0,
JSON.stringify(rule?.responses?.map((row) => ({ id: row.id, conditions: row.conditions }))));
check('第二行显示自己刚添加的条件', await page.locator('.at-variant').nth(1).locator('.at-cond-chip').count() === 1);
await page.locator('.at-cond-panel-head .at-link-btn').filter({ hasText: '收起' }).click();
await page.waitForTimeout(250);
check('第一行仍是独立空变体', await page.locator('.at-variant').nth(0).locator('.at-cond-chip').count() === 0);
await page.setViewportSize({ width: 430, height: 1000 });
await page.locator('.at-variant').nth(1).locator('.at-cond-edit').click();
await page.waitForTimeout(350);
await page.locator('.at-cond-popover:visible').waitFor({ state: 'visible', timeout: 2000 });
const popoverBounds = await page.locator('.at-cond-popover:visible').last().evaluate((panel) => {
  const rect = panel.getBoundingClientRect();
  const add = panel.querySelector('.at-filter-add')?.getBoundingClientRect();
  return { left: Math.round(rect.left), right: Math.round(rect.right), viewport: document.documentElement.clientWidth,
    addVisible: !!add && add.width > 0 && add.height > 0 && add.left >= 0 && add.right <= document.documentElement.clientWidth };
});
check('窄侧栏条件弹层不越界且添加按钮可见', popoverBounds.left >= 0 && popoverBounds.right <= popoverBounds.viewport && popoverBounds.addVisible,
  JSON.stringify(popoverBounds));
await page.locator('.at-cond-panel-head .at-link-btn').filter({ hasText: '收起' }).click();
await page.setViewportSize({ width: 1180, height: 1000 });
await page.waitForTimeout(250);
check('默认响应行不渲染条件编辑按钮', (await page.locator('.at-variant').nth(2).locator('.at-cond-edit').count()) === 0);
check('默认响应行有锁标记', (await page.locator('.at-variant').nth(2).locator('.at-fallback-chip').count()) === 1);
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
check('第二行条件仍写在第二个变体', rule?.responses?.[1]?.conditions?.[0]?.value === '/second-row',
  JSON.stringify(rule?.responses?.[1]?.conditions));
check('默认响应没有条件', (rule?.responses?.[2]?.conditions?.length ?? 0) === 0,
  JSON.stringify(rule?.responses?.[2]?.conditions));
const chip = page.locator('.at-variant').nth(0).locator('.at-cond-chip');
check('条件胶囊显示', await chip.count() === 1, await chip.innerText().catch(() => ''));
const rowControlHeights = await page.locator('.at-rule-item').first().evaluate((row) => [
  '.at-rule-method', 'input.at-rule-path', 'input.at-rule-alias', '.at-filter-chip', '.at-variant-count', '.at-type-chip',
].map((selector) => Math.round(row.querySelector(selector)?.getBoundingClientRect().height ?? 0)));
check('折叠规则行输入框和徽标高度统一为 22px', rowControlHeights.length === 6 && rowControlHeights.every((height) => height === 22), JSON.stringify(rowControlHeights));

console.log('\n[5] 复制 / 删除 / 排序');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
const moreBtn = page.locator('.at-variant').nth(0).locator('.at-icon-btn').last();
await moreBtn.click();
await page.waitForTimeout(300);
await page.locator('.n-dropdown-option').filter({ hasText: '复制变体' }).first().click();
await page.waitForTimeout(600);
check('复制变体后共 4 个', await page.locator('.at-variant').count() === 4);

const before = (await readRule())?.responses?.length;
// 最后一行是兜底（不渲染删除项），要删就删中间那条副本
const midMore = page.locator('.at-variant').nth(1).locator('.at-icon-btn').last();
await midMore.click();
await page.waitForTimeout(300);
await page.locator('.n-dropdown-option').filter({ hasText: '删除变体' }).first().click();
await page.waitForTimeout(600);
rule = await readRule();
check('删除变体生效', rule?.responses?.length === before - 1, before + ' → ' + rule?.responses?.length + ' · ' + JSON.stringify(rule?.responses?.map((variant) => variant.id)) + ' · ' + await page.locator('.n-alert').allInnerTexts().catch(() => []) + ' · ' + JSON.stringify(pageWarnings));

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

console.log('\n[7] 跨组复制单个变体');
await seed([{ ...baseRule, responses: [
  { id: 'copy-source-variant', name: '样本分支', open: true, conditions: [{ id: 'copy-source-condition', field: 'query', key: 'id', op: 'eq', value: '8' }], conditionMode: 'all', responseText: '{"code":8}', language: 'json' },
  { id: 'copy-source-fallback', name: '兜底', open: true, conditions: [], conditionMode: 'all', responseText: '{"code":0}', language: 'json' },
] }]);
await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList.push({ summaryText: '复制目标', collapsed: false, collapseActiveKeys: ['target-rule'], headerClass: 'ajax-tools-color-green', interfaceList: [{ ...ajaxDataList[0].interfaceList[0], key: 'target-rule', alias: '目标订单', responses: [{ id: 'target-fallback', name: '目标兜底', open: true, conditions: [], conditionMode: 'all', responseText: '{"target":true}', language: 'json' }] }] });
  await chrome.storage.local.set({ ajaxDataList });
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
const initialRules = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
const sourceRuleBeforeCopy = initialRules[0].interfaceList[0];
await page.locator('.at-rule-item').first().locator('.at-variant').first().locator('.at-icon-btn').last().click();
await page.locator('.n-dropdown-option').filter({ hasText: '复制到其他分组' }).click();
await page.waitForTimeout(300);
const targetCopyGroup = page.locator('.at-copy-field .n-base-selection').first();
await targetCopyGroup.click();
await page.locator('.n-base-select-option').filter({ hasText: /^复制目标$/ }).click();
await page.waitForTimeout(200);
const modeCopyVariant = page.locator('.at-copy-mode .n-radio').filter({ hasText: '只复制这个变体' });
if (await modeCopyVariant.count()) await modeCopyVariant.click();
await page.locator('.at-copy-field .n-base-selection').nth(1).click();
await page.locator('.n-base-select-option', { hasText: '目标订单' }).click();
await page.waitForTimeout(300);
const copyPreview = await page.locator('.at-copy-counts').innerText().catch(() => '');
const copyWarnings = await page.locator('.at-copy-warning').allInnerTexts();
const copyConfirm = page.locator('.n-modal .n-card__footer button').last();
const copyConfirmEnabled = await copyConfirm.isEnabled();
const copyDialogText = await page.locator('.n-modal').last().innerText();
if (copyConfirmEnabled) await copyConfirm.click();
await page.waitForTimeout(700);
const copiedGroups = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
const sourceRuleAfterCopy = copiedGroups[0].interfaceList.find((rule) => rule.key === sourceRuleBeforeCopy.key);
const targetRuleAfterCopy = copiedGroups[1].interfaceList.find((rule) => rule.key === 'target-rule');
check('单变体复制新增一行且源规则不变', copyConfirmEnabled && targetRuleAfterCopy.responses.length === 2
  && targetRuleAfterCopy.responses[0].conditions[0].value === '8'
  && JSON.stringify(sourceRuleAfterCopy) === JSON.stringify(sourceRuleBeforeCopy),
`${copyPreview} · ${JSON.stringify(copyWarnings)} · confirm=${copyConfirmEnabled} · ${copyDialogText} · 目标 ${targetRuleAfterCopy.responses.length} 个响应 · 源不变 ${JSON.stringify(sourceRuleAfterCopy) === JSON.stringify(sourceRuleBeforeCopy)}`);

await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList.push({ summaryText: '完整复制目标', collapsed: false, collapseActiveKeys: [], headerClass: 'ajax-tools-color-purple', interfaceList: [] });
  await chrome.storage.local.set({ ajaxDataList });
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
const sourceBeforeFullCopy = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList[0].interfaceList[0]);
await page.locator('.at-rule-item').first().locator('.at-rule-actions .at-icon-btn').click();
await page.locator('.n-dropdown-option').filter({ hasText: '复制整条规则到' }).click();
await page.waitForTimeout(300);
await page.locator('.at-copy-field .n-base-selection').first().click();
await page.locator('.n-base-select-option', { hasText: '完整复制目标' }).click();
await page.waitForTimeout(300);
const fullCopyConfirm = page.locator('.n-modal .n-card__footer button').last();
const fullCopyEnabled = await fullCopyConfirm.isEnabled();
if (fullCopyEnabled) await fullCopyConfirm.click();
await page.waitForTimeout(600);
const fullCopied = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
const fullTarget = fullCopied[2].interfaceList[0];
check('整条规则复制包含兜底/全部变体且源不变', fullCopyEnabled && fullTarget.responses.length === sourceBeforeFullCopy.responses.length
  && fullTarget.responses.map((item) => item.responseText).join('|') === sourceBeforeFullCopy.responses.map((item) => item.responseText).join('|')
  && fullTarget.key !== sourceBeforeFullCopy.key
  && fullTarget.responses.every((item, index) => item.id !== sourceBeforeFullCopy.responses[index].id)
  && JSON.stringify(fullCopied[0].interfaceList[0]) === JSON.stringify(sourceBeforeFullCopy),
`目标变体 ${fullTarget.responses.length} · 唯一 id ${fullTarget.responses.every((item, index) => item.id !== sourceBeforeFullCopy.responses[index].id)} · 源不变 ${JSON.stringify(fullCopied[0].interfaceList[0]) === JSON.stringify(sourceBeforeFullCopy)}`);

await page.locator('.at-rule-item').first().locator('.at-variant').last().locator('.at-icon-btn').last().click();
await page.locator('.n-dropdown-option').filter({ hasText: '复制到其他分组' }).click();
await page.locator('.at-copy-field .n-base-selection').first().click();
await page.locator('.n-base-select-option').filter({ hasText: /^复制目标$/ }).click();
await page.locator('.at-copy-mode .n-radio').filter({ hasText: '只复制这个变体' }).click();
await page.locator('.at-copy-field .n-base-selection').nth(1).click();
await page.locator('.n-base-select-option', { hasText: '目标订单' }).click();
await page.locator('.at-copy-fallback .n-radio').filter({ hasText: '保留目标兜底' }).click();
await page.waitForTimeout(100);
check('复制兜底的处理选择不会被预览重算清空', await page.locator('.n-modal .n-card__footer button').last().isEnabled() && await page.locator('.at-copy-fallback .n-radio--checked').count() === 1);
await page.locator('.n-modal .n-card__footer button').first().click();

await page.getByTestId('main-menu').click();
await page.locator('.n-dropdown-option').filter({ hasText: '最近操作' }).click();
await page.locator('.at-operation-row').filter({ hasText: '已复制规则到其他分组' }).getByRole('button', { name: '撤销' }).click();
await page.waitForTimeout(500);
const afterUndoCopy = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
check('操作历史撤销整条复制且保留源规则', afterUndoCopy[2].interfaceList.length === 0
  && JSON.stringify(afterUndoCopy[0].interfaceList[0]) === JSON.stringify(sourceBeforeFullCopy),
`目标规则数 ${afterUndoCopy[2].interfaceList.length} · 源不变 ${JSON.stringify(afterUndoCopy[0].interfaceList[0]) === JSON.stringify(sourceBeforeFullCopy)}`);

await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList[1].interfaceList.find((rule) => rule.key === 'target-rule').responses.find((variant) => variant.conditions.length).responseText = '{"edited-after-copy":true}';
  await chrome.storage.local.set({ ajaxDataList });
});
await page.locator('.at-operation-row').filter({ hasText: '已复制响应到其他分组' }).getByRole('button', { name: '撤销' }).click();
await page.waitForTimeout(400);
const afterUndoConflict = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
check('撤销冲突保留后续编辑', afterUndoConflict[1].interfaceList.find((rule) => rule.key === 'target-rule').responses.some((variant) => variant.responseText === '{"edited-after-copy":true}'),
  `编辑仍保留 ${afterUndoConflict[1].interfaceList.find((rule) => rule.key === 'target-rule').responses.some((variant) => variant.responseText === '{"edited-after-copy":true}')}`);

console.log('\n[7] 新增变体插到有效兜底之前');
const orderRule = {
  ...baseRule,
  key: 'order-rule',
  request: '/api/order-order',
  alias: '新增顺序',
  requestDes: '新增顺序',
  responses: [
    {
      id: 'v-cond', name: '条件行', open: true, conditionMode: 'all',
      conditions: [{ id: 'c-order', field: 'query', key: 'id', op: 'eq', value: '1' }],
      responseText: '{"row":"cond"}', language: 'json', responseHeaders: '', statusCode: '200',
    },
    {
      id: 'v-uncond', name: '无条件 A', open: true, conditionMode: 'all', conditions: [],
      responseText: '{"row":"A"}', language: 'json', responseHeaders: '', statusCode: '200',
    },
    {
      id: 'v-fallback', name: '', open: true, conditionMode: 'all', conditions: [],
      responseText: '{"row":"fallback"}', language: 'json', responseHeaders: '', statusCode: '200',
    },
  ],
};
await seed([orderRule]);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
await page.locator('.at-variant-add').click();
await page.waitForTimeout(450);
let orderIds = (await readRule())?.responses?.map((variant) => variant.id) ?? [];
check('第一次新增插在有效兜底之前', orderIds.length === 4 && orderIds[0] === 'v-cond' && orderIds[1] === 'v-uncond' && orderIds[3] === 'v-fallback',
  JSON.stringify(orderIds));
await page.locator('.at-variant-add').click();
await page.waitForTimeout(450);
orderIds = (await readRule())?.responses?.map((variant) => variant.id) ?? [];
check('连续新增仍按底部顺序排列', orderIds.length === 5 && orderIds[0] === 'v-cond' && orderIds[1] === 'v-uncond' && orderIds[4] === 'v-fallback',
  JSON.stringify(orderIds));

await ctx.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log('\n' + (failed.length ? '\x1b[31m' + failed.length + ' 项失败\x1b[0m' : '\x1b[32m全部通过\x1b[0m') + '（' + results.length + ' 项）');
process.exit(failed.length ? 1 : 0);
