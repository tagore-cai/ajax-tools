/**
 * 变体编辑器拆分：点变体铅笔只看到变体字段，不再混入规则级字段。
 */
import { chromium } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { upgradeGroups } from './ruleFixture.mjs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/usr/bin/chromium';
const results = [];
const check = (n, ok, d = '') => {
  results.push({ n, ok });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + n + (d ? '：' + d : ''));
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 've-'));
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
          matchMethod: 'POST',
          request: '/api/order/detail',
          requestDes: '订单详情',
          alias: '订单详情',
          sourceUrl: 'https://api.example.com/api/order/detail',
          replacementMethod: '',
          replacementUrl: '',
          replacementStatusCode: '',
          headers: '',
          requestPayloadText: '',
          responseText: '{"a":1}',
          language: 'json',
          responses: [
            {
              id: 'v1',
              name: '默认响应',
              open: true,
              conditionMode: 'all',
              conditions: [{ id: 'c1', field: 'query', key: 'id', op: 'eq', value: '999' }],
              responseText: '{"a":1}',
              language: 'json',
              responseHeaders: 'content-type: application/json',
              statusCode: '200',
            },
          ],
        },
      ],
    },
  ]),
);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1400);

console.log('\n[1] 点变体铅笔');
await page.locator('.at-variant').first().locator('.ajax-tools-textarea-edit').click();
await page.waitForTimeout(1500);
check('弹窗打开', (await page.locator('.n-modal').count()) === 1);
const title = await page.locator('.n-modal .n-card-header__main').innerText();
check('标题是「编辑响应方案」', title.includes('响应方案'), title);

console.log('\n[2] 只含变体字段');
check('有条件区', (await page.locator('.n-modal .at-filter-list').count()) >= 1);
check('有响应头输入', (await page.locator('.n-modal .at-ve-headers-input').count()) === 1);
check('有状态码输入', (await page.locator('.n-modal .at-ve-status input').count()) === 1);
check('有变体名输入', (await page.locator('.n-modal .at-identity-alias input').count()) === 1);
check('有响应体编辑器（Monaco）', (await page.locator('.n-modal .monaco-editor').count()) >= 1);

console.log('\n[3] 不含规则级字段');
const tabs = await page.locator('.n-modal .n-tabs-tab').allInnerTexts();
check('没有标签页（不混入筛选/请求/请求体）', tabs.length === 0, JSON.stringify(tabs));
const allInputs = await page.evaluate(() =>
  [...document.querySelectorAll('.n-modal input')].map((i) => i.placeholder).filter(Boolean),
);
check('没有别名占位符', !allInputs.includes('可选别名'), JSON.stringify(allInputs));
check('没有页面范围输入', !allInputs.some((p) => String(p).includes('页面')), JSON.stringify(allInputs));
check('URL 只读展示', (await page.locator('.n-modal .at-identity-request').count()) === 1);

console.log('\n[4] 在 Monaco 里改响应体并保存');
// 这是本用例的核心：编辑器只 emit didChangeContent，父组件若去监听 update:text，
// 打字内容永远进不了 responseText，保存时落的是打开时的旧值 —— 静默丢编辑。
const TYPED_BODY = '{"typed":123}';
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
const bodyEditor = page.locator('.n-modal .monaco-editor').first();
await bodyEditor.locator('.view-lines').click();
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
// 用「粘贴」而不是 insertText：Monaco 会对逐字符插入触发自动补全括号/引号，
// 粘进去的才是原文，断言才能逐字节比对。
await page.evaluate((text) => navigator.clipboard.writeText(text), TYPED_BODY);
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
await page.waitForTimeout(300);
check(
  '编辑器内容已更新',
  (await bodyEditor.innerText()).includes('"typed":123'),
  (await bodyEditor.innerText()).slice(0, 40),
);

console.log('\n[5] 改条件并保存');
// 全屏编辑器默认把条件 / 响应头折叠成摘要条，先展开再改条件
await page.locator('.n-modal .at-ve-meta-bar').click();
await page.waitForTimeout(250);
await page.locator('.n-modal .at-filter-value input').first().fill('888');
await page.locator('.ajax-tools-modal-footer button', { hasText: /保存|Save/ }).click();
await page.waitForTimeout(900);
const saved = await worker.evaluate(async () => {
  const l = (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? [];
  return l[0]?.interfaceList?.[0]?.responses?.[0];
});
check('条件已写入变体', saved?.conditions?.[0]?.value === '888', JSON.stringify(saved?.conditions));
check('变体名保留', saved?.name === '默认响应', String(saved?.name));
check('Monaco 里的响应体已落库（不是旧值 {"a":1}）', saved?.responseText === TYPED_BODY, String(saved?.responseText));

console.log('\n[6] 规则级字段未被改动');
const rule = await worker.evaluate(async () => {
  const l = (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? [];
  return l[0]?.interfaceList?.[0];
});
check('别名未变', rule?.alias === '订单详情', String(rule?.alias));
check('URL 未变', rule?.request === '/api/order/detail', String(rule?.request));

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
