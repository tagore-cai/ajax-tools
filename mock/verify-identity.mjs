/**
 * URL 与别名的可编辑性：它们曾埋在「筛选」标签页里，而弹窗默认停在「响应」页，
 * 用户找不到入口，实际表现就是「不能改」。现在提到弹窗顶部直接可改。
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER, headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(worker.url()).host;
const page = await ctx.newPage();
await page.setViewportSize({ width: 1200, height: 900 });

await page.goto('chrome-extension://' + extId + '/main.html', { waitUntil: 'domcontentloaded' });
await worker.evaluate(async () => {
  await chrome.storage.local.set({
    ajaxToolsLocale: 'zh', ajaxToolsSkin: 'light', ajaxToolsPageUrl: 'https://shop.example.com/order',
    ajaxDataList: [{
      summaryText: '订单', collapseActiveKeys: ['r1'], headerClass: 'ajax-tools-color-blue', pageUrlFilter: '',
      interfaceList: [{
        key: 'r1', open: true, matchType: 'normal', matchMethod: 'POST',
        request: '/api/order/detail', requestDes: '订单详情', alias: '订单详情',
        sourceUrl: 'https://api.example.com/api/order/detail?from=web',
        replacementMethod: '', replacementUrl: '', replacementStatusCode: '',
        headers: '', requestPayloadText: '', responseText: '{"code":0}', language: 'json',
        responses: [{ id: 'v1', name: '', open: true, conditions: [], conditionMode: 'all', responseText: '{"code":0}', language: 'json' }],
      }],
    }],
  });
});
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const readRule = async () => {
  const list = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
  return list[0]?.interfaceList?.[0];
};

console.log('\n[1] 打开弹窗默认就能看到 URL 与别名');
// 规则编辑器入口：规则行「⋯」→ 匹配与请求（0 页签；响应侧已移到变体表）
// （变体铅笔打开的是变体编辑器，只含变体字段，不含 URL）
await page.locator('.at-rule-item').first().locator('.at-rule-actions .at-icon-btn').click();
await page.waitForTimeout(600);
await page.locator('.n-dropdown-option', { hasText: '匹配与请求' }).first().click();
await page.waitForTimeout(1600);
check('规则弹窗没有标签页', (await page.locator('.n-modal .n-tabs-tab').count()) === 0);
check('规则弹窗不编辑响应体', (await page.locator('.n-modal').innerText()).includes('请求头')
  && !(await page.locator('.n-modal').innerText()).includes('JSON 响应体'));
const aliasInput = page.locator('.at-identity-alias input');
const urlInput = page.locator('.at-identity-url input');
check('弹窗打开即有别名输入框', await aliasInput.count() === 1);
check('弹窗打开即有 URL 输入框', await urlInput.count() === 1);
check('别名回显正确', (await aliasInput.inputValue()) === '订单详情', await aliasInput.inputValue());
check('URL 回显正确', (await urlInput.inputValue()) === '/api/order/detail', await urlInput.inputValue());
check('无需切标签页', (await page.locator('.at-identity-url').count()) === 1);

console.log('\n[2] 修改别名');
await aliasInput.fill('订单详情（改）');
await page.waitForTimeout(300);
console.log('\n[3] 修改 URL');
await urlInput.fill('/api/order/v2/detail');
await page.waitForTimeout(300);

console.log('\n[4] 保存并落库');
await page.locator('.ajax-tools-modal-footer button', { hasText: /保存|Save/ }).click();
await page.waitForTimeout(800);
const rule = await readRule();
check('别名已落库', rule?.alias === '订单详情（改）', JSON.stringify(rule?.alias));
check('requestDes 同步（旧字段兼容）', rule?.requestDes === '订单详情（改）', JSON.stringify(rule?.requestDes));
check('URL 已落库', rule?.request === '/api/order/v2/detail', JSON.stringify(rule?.request));

console.log('\n[5] 行头同步更新');
// 行头是 input，读 value 而不是 innerText
const rowPath = await page.locator('.at-rule-item').first().locator('input.at-rule-path').inputValue();
const rowAlias = await page.locator('.at-rule-item').first().locator('input.at-rule-alias').inputValue();
check('行头显示新别名', rowAlias === '订单详情（改）', rowAlias);
// 改 URL 后 sourceUrl 被清空，行头回落到 request，不再显示旧的 ?from=web
check('行头显示新路径', rowPath === '/api/order/v2/detail', rowPath);

console.log('\n[6] 变体编辑器不混入规则级字段');
await page.locator('.at-variant').first().locator('.ajax-tools-textarea-edit').click();
await page.waitForTimeout(1400);
check('变体编辑器没有 URL 输入框', await page.locator('.at-identity-url input').count() === 0);
check('变体编辑器 URL 只读展示', await page.locator('.at-identity-request').count() === 1);
check('变体编辑器没有标签页', (await page.locator('.n-modal .n-tabs-tab').count()) === 0);
await page.keyboard.press('Escape');
await page.waitForTimeout(600);

await ctx.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
console.log('\n' + (failed.length ? '\x1b[31m' + failed.length + ' 项失败\x1b[0m' : '\x1b[32m全部通过\x1b[0m') + '（' + results.length + ' 项）');
process.exit(failed.length ? 1 : 0);
