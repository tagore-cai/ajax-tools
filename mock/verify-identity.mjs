/**
 * URL 与别名的可编辑性：它们曾埋在「筛选」标签页里，而弹窗默认停在「响应」页，
 * 用户找不到入口，实际表现就是「不能改」。现在提到弹窗顶部直接可改。
 */
import { chromium } from 'playwright';
import { upgradeGroups } from './ruleFixture.mjs';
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
  executablePath: BROWSER,
  headless: true,
  args: ['--no-first-run', '--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
const extId = new URL(worker.url()).host;
const page = await ctx.newPage();
await page.setViewportSize({ width: 1200, height: 900 });

await page.goto('chrome-extension://' + extId + '/main.html', { waitUntil: 'domcontentloaded' });
await worker.evaluate(
  async (list) => {
    await chrome.storage.local.set({
      ajaxToolsLocale: 'zh',
      ajaxToolsSkin: 'light',
      ajaxToolsPageUrl: 'https://shop.example.com/order',
      ajaxDataList: list,
    });
  },
  upgradeGroups([
    {
      summaryText: '订单',
      collapseActiveKeys: ['r1'],
      headerClass: 'ajax-tools-color-blue',
      pageUrlFilter: '',
      interfaceList: [
        {
          key: 'r1',
          open: true,
          matchType: 'normal',
          matchMethod: '',
          request: '/api/order/detail',
          requestDes: '订单详情',
          alias: '订单详情',
          sourceUrl: 'https://api.example.com/api/order/detail?from=web',
          replacementMethod: '',
          replacementUrl: '',
          replacementStatusCode: '',
          headers: '',
          requestPayloadText: '',
          responseText: '{"code":0}',
          language: 'json',
          responses: [
            {
              id: 'v1',
              name: '',
              open: true,
              conditions: [],
              conditionMode: 'all',
              responseText: '{"code":0}',
              language: 'json',
            },
          ],
        },
      ],
    },
  ]),
);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const readRule = async () => {
  const list = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
  return list[0]?.interfaceList?.[0];
};

console.log('\n[1] 打开弹窗默认就能看到 URL 与别名');
// 规则编辑器入口：规则行「⋯」→ 规则设置（0 页签；响应侧已移到变体表）
// （变体铅笔打开的是变体编辑器，只含变体字段，不含 URL）
await page.locator('.at-rule-item').first().locator('.at-rule-actions .at-icon-btn').click();
await page.waitForTimeout(600);
await page.locator('.n-dropdown-option', { hasText: '规则设置' }).first().click();
await page.waitForTimeout(1600);
check('规则弹窗没有标签页', (await page.locator('.n-modal .n-tabs-tab').count()) === 0);
// 规则设置只决定“什么时候管”：响应方案与请求改写方案都在规则行的两个分区里，这里一概没有
const settingsText = await page.locator('.n-modal').innerText();
check(
  '规则弹窗不编辑响应体与请求改写',
  !settingsText.includes('JSON 响应体') && !settingsText.includes('请求头') && !settingsText.includes('改写'),
  settingsText.replace(/\s+/g, ' ').slice(0, 160),
);
check(
  '规则弹窗说明动作在规则行的分区里配置',
  settingsText.includes('什么时候管'),
  settingsText.replace(/\s+/g, ' ').slice(0, 160),
);
const aliasInput = page.locator('.at-identity-alias input');
const urlInput = page.locator('.at-identity-url input');
check('弹窗打开即有别名输入框', (await aliasInput.count()) === 1);
check('弹窗打开即有 URL 输入框', (await urlInput.count()) === 1);
check('别名回显正确', (await aliasInput.inputValue()) === '订单详情', await aliasInput.inputValue());
check('URL 回显正确', (await urlInput.inputValue()) === '/api/order/detail', await urlInput.inputValue());
check('无需切标签页', (await page.locator('.at-identity-url').count()) === 1);
check(
  '主行优先展示匹配 URL',
  (await page.locator('.at-identity-url').boundingBox())?.width >
    (await page.locator('.at-identity-alias').boundingBox())?.width,
);
check(
  '空筛选不显示 0',
  (await page
    .locator('.ajax-tools-modal-identity.is-match-rule .at-identity-secondary > .at-filter-chip span')
    .count()) === 0,
);
const identityControlHeights = await page
  .locator('.ajax-tools-modal-identity')
  .evaluate((identity) =>
    [
      '.at-identity-alias',
      '.at-identity-match',
      '.at-identity-url',
      '.at-identity-method',
      '.at-identity-secondary > .at-filter-chip',
    ].map((selector) => Math.round(identity.querySelector(selector)?.getBoundingClientRect().height ?? 0)),
  );
check(
  '紧凑弹窗身份栏输入、下拉和徽标高度统一为 28px',
  identityControlHeights.length === 5 && identityControlHeights.every((height) => height === 28),
  JSON.stringify(identityControlHeights),
);
check('HTTP 状态不显示流式改写说明', !(await page.locator('.n-modal').innerText()).includes('只对普通 HTTP 规则生效'));
check('规则弹窗里没有代码编辑器', (await page.locator('.n-modal .monaco-editor').count()) === 0);
check('规则弹窗里没有请求改写表单', (await page.locator('.n-modal [data-rw-section]').count()) === 0);
check(
  '方法 * 悬浮说明为任意方法',
  (await page.locator('.at-identity-method').getAttribute('title')) === '任意方法：匹配所有请求方法（GET / POST / …）',
  (await page.locator('.at-identity-method').getAttribute('title')) ?? '',
);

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
check(
  '保存规则设置不改动两个分区里的方案',
  JSON.stringify(rule?.lanes) ===
    JSON.stringify({ request: { enabled: true, schemes: [] }, response: { enabled: true } }) &&
    rule?.responses?.length === 1,
  JSON.stringify([rule?.lanes, rule?.responses?.length]),
);

console.log('\n[5] 行头同步更新');
// 行头是 input，读 value 而不是 innerText
const rowPath = await page.locator('.at-rule-item').first().locator('input.at-rule-path').inputValue();
const rowAlias = await page.locator('.at-rule-item').first().locator('input.at-rule-alias').inputValue();
check('行头显示新别名', rowAlias === '订单详情（改）', rowAlias);
// 改 URL 后 sourceUrl 被清空，行头回落到 request，不再显示旧的 ?from=web
check('行头显示新路径', rowPath === '/api/order/v2/detail', rowPath);

console.log('\n[6] 已配置的改写内容打开时展开');
await page.locator('.at-rule-item').first().locator('.at-rule-actions .at-icon-btn').click();
await page.waitForTimeout(250);
await page.locator('.n-dropdown-option', { hasText: '规则设置' }).first().click();
await page.waitForTimeout(800);
check(
  '再次打开：别名与 URL 回显已保存的值',
  (await aliasInput.inputValue()) === '订单详情（改）' && (await urlInput.inputValue()) === '/api/order/v2/detail',
  `${await aliasInput.inputValue()} · ${await urlInput.inputValue()}`,
);
await page
  .locator('.n-modal .ajax-tools-modal-footer button', { hasText: /取消|Cancel/ })
  .first()
  .click();
await page.waitForTimeout(400);
await page.waitForTimeout(300);

console.log('\n[7] 变体编辑器不混入规则级字段');
await page.locator('.at-variant').first().locator('.ajax-tools-textarea-edit').click();
await page.waitForTimeout(1400);
check('变体编辑器没有 URL 输入框', (await page.locator('.at-identity-url input').count()) === 0);
check('变体编辑器 URL 只读展示', (await page.locator('.at-identity-request').count()) === 1);
check('变体编辑器没有标签页', (await page.locator('.n-modal .n-tabs-tab').count()) === 0);
await page.keyboard.press('Escape');
await page.waitForTimeout(600);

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
