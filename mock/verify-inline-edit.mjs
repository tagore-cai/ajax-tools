/**
 * 行头就地编辑：路径与别名可直接改，不需要打开弹窗翻标签页。
 * 曾经这两个是只读文本，用户的实际感受就是「不能修改」。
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inline-'));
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
  async ({ list }) => {
    await chrome.storage.local.set({
      ajaxToolsLocale: 'zh',
      ajaxToolsSkin: 'light',
      ajaxToolsPageUrl: 'https://shop.example.com/order',
      ajaxDataList: list,
    });
  },
  {
    list: upgradeGroups([
      {
        summaryText: '新建分组',
        collapseActiveKeys: [],
        headerClass: 'ajax-tools-color-blue',
        pageUrlFilter: '',
        interfaceList: [
          {
            key: 'r1',
            open: true,
            matchType: 'normal',
            matchMethod: 'POST',
            request: '/collect',
            requestDes: 'POST /collect',
            alias: 'POST /collect',
            sourceUrl: 'https://api.example.com/collect',
            responseText: '',
            language: 'text',
          },
          {
            key: 'legacy-regex',
            open: true,
            matchType: 'regex',
            matchMethod: 'GET',
            request: '^https://openminds\\.one/api/v1/auth/me(?:\\?[^#]+)?$',
            requestDes: 'GET + ^https://openminds\\.one/api/v1/auth/me(?:\\?[^#]+)?$',
            responseText: '',
            language: 'text',
          },
        ],
      },
    ]),
  },
);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const readRule = async () => {
  const list = await worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
  return list[0]?.interfaceList?.[0];
};

const row = page.locator('.at-rule-item').first();
const pathInput = row.locator('input.at-rule-path');
const aliasInput = row.locator('input.at-rule-alias');

console.log('\n[1] 行头是输入框而不是只读文本');
check('路径是可编辑输入框', (await pathInput.count()) === 1);
check('别名是可编辑输入框', (await aliasInput.count()) === 1);
check('路径回显 /collect', (await pathInput.inputValue()) === '/collect', await pathInput.inputValue());
check('别名回显 POST /collect', (await aliasInput.inputValue()) === 'POST /collect', await aliasInput.inputValue());

const legacyRow = page.locator('[data-rule-key="legacy-regex"]');
check(
  '旧格式别名仍保留且可编辑',
  (await legacyRow.locator('input.at-rule-alias').inputValue()) ===
    'GET + ^https://openminds\\.one/api/v1/auth/me(?:\\?[^#]+)?$',
);
check('旧格式别名旁路径仍可编辑', (await legacyRow.locator('input.at-rule-path').count()) === 1);

console.log('\n[2] 改路径');
await pathInput.fill('/collect/v2');
await pathInput.press('Enter');
await page.waitForTimeout(700);
let rule = await readRule();
check('路径已落库', rule?.request === '/collect/v2', JSON.stringify(rule?.request));
check('sourceUrl 已清理（避免行头显示旧路径）', !rule?.sourceUrl, JSON.stringify(rule?.sourceUrl));

console.log('\n[3] 改别名');
await aliasInput.fill('采集上报');
await aliasInput.press('Enter');
await page.waitForTimeout(700);
rule = await readRule();
check('别名已落库', rule?.alias === '采集上报', JSON.stringify(rule?.alias));
check('requestDes 同步', rule?.requestDes === '采集上报', JSON.stringify(rule?.requestDes));

console.log('\n[4] 行头立即反映');
check('行头别名输入框已更新', (await aliasInput.inputValue()) === '采集上报', await aliasInput.inputValue());
check('行头路径输入框已更新', (await pathInput.inputValue()) === '/collect/v2', await pathInput.inputValue());

console.log('\n[5] Esc 取消不写库');
await aliasInput.fill('不该保存');
await aliasInput.press('Escape');
await page.waitForTimeout(500);
rule = await readRule();
check('Esc 后未写库', rule?.alias === '采集上报', JSON.stringify(rule?.alias));
check('Esc 后输入框回滚', (await aliasInput.inputValue()) === '采集上报', await aliasInput.inputValue());

console.log('\n[6] 点行头输入框不会误展开/折叠');
const expandedBefore = await row.locator('.at-rule-body').count();
await pathInput.click();
await page.waitForTimeout(400);
check(
  '点击输入框不触发展开切换',
  (await row.locator('.at-rule-body').count()) === expandedBefore,
  expandedBefore + ' → ' + (await row.locator('.at-rule-body').count()),
);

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
