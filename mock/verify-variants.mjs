/**
 * 响应方案（响应处理分区）：行头摘要、添加 / 复制 / 删除 / 排序、条件挂在方案上、跨组复制。
 * 核心回归：曾经切成二进制后类型下拉消失，方案永久卡死无法切回。
 *
 * 新模型（v1.1）：没有自动兜底、顺序即优先级、方案可以删到空；添加方案走全屏响应编辑器。
 */
import { chromium } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log((ok ? '\x1b[32m✔\x1b[0m ' : '\x1b[31m✘\x1b[0m ') + name + (detail ? '：' + detail : ''));
};

/* ---------------- 夹具（当前模型） ---------------- */
const lane = () => ({ request: { enabled: true, schemes: [] }, response: { enabled: true } });
const v = (id, responseText, extra = {}) => ({
  id,
  name: id,
  open: true,
  conditions: [],
  conditionMode: 'all',
  executionMode: 'mock',
  responseText,
  language: 'json',
  ...extra,
});
const rule = (key, responses, extra = {}) => ({
  key,
  open: true,
  matchType: 'normal',
  matchMethod: 'POST',
  request: '/api/order',
  requestDes: '订单',
  alias: '订单',
  sourceUrl: 'https://api.example.com/api/order',
  replacementStatusCode: '',
  responseText: '',
  language: 'json',
  sseKeepOpen: false,
  lanes: lane(),
  responses,
  ...extra,
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'variant-'));
const ctx = await chromium.launchPersistentContext(tmp, {
  executablePath: BROWSER,
  headless: true,
  args: [
    '--no-first-run',
    '--disable-extensions-except=' + EXT,
    '--load-extension=' + EXT,
    '--enable-unsafe-extension-debugging',
  ],
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 15000 }));
const extId = new URL(worker.url()).host;
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error.message).slice(0, 200)));
page.on('console', (message) => {
  if (message.type() === 'error') {
    pageErrors.push(message.text().slice(0, 200));
  }
});
await page.setViewportSize({ width: 1180, height: 1000 });

/** 种规则：本套件直接写当前模型，不做旧形状升级（要精确控制方案顺序） */
const seed = async (rules) =>
  worker.evaluate(async (list) => {
    await chrome.storage.local.set({
      ajaxDataList: [
        {
          summaryText: '订单',
          collapseActiveKeys: list.map((r) => r.key),
          headerClass: 'ajax-tools-color-blue',
          pageUrlFilter: '',
          interfaceList: list,
        },
      ],
      ajaxToolsLocale: 'zh',
      ajaxToolsSkin: 'light',
      ajaxToolsPageUrl: 'https://shop.example.com/order',
    });
  }, rules);
const readGroups = () =>
  worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
const readRule = async () => (await readGroups())[0]?.interfaceList?.[0];
const reload = async () => {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
};
const row = (index) => page.locator('.at-variant').nth(index);
const openMore = async (index) => {
  await row(index).locator('.at-icon-btn').last().click();
  await page.waitForTimeout(300);
};
const pickOption = async (text) => {
  await page.locator('.n-dropdown-option').filter({ hasText: text }).first().click();
  await page.waitForTimeout(550);
};

await page.goto('chrome-extension://' + extId + '/main.html', { waitUntil: 'domcontentloaded' });
await seed([rule('r1', [v('v-base', '{"code":0}')])]);
await reload();

console.log('\n[0] 并发修改保护');
await row(0).locator('.ajax-tools-textarea-edit').click();
await page.waitForTimeout(600);
await page.locator('.at-ve-status input').fill('202');
await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList[0].interfaceList[0].responses[0].name = 'remote rename';
  await chrome.storage.local.set({ ajaxDataList });
});
await page.locator('[data-variant-save]').click();
await page.waitForTimeout(600);
check(
  '不同字段组的远端修改与本地草稿自动合并',
  (await page.locator('.at-ve-modal').count()) === 0 &&
    (await readRule()).responses[0].name === 'remote rename' &&
    (await readRule()).responses[0].statusCode === '202',
  JSON.stringify((await readRule()).responses[0]),
);
await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList[0].interfaceList[0].responses[0].name = 'v-base';
  delete ajaxDataList[0].interfaceList[0].responses[0].statusCode;
  await chrome.storage.local.set({ ajaxDataList });
});
await reload();

await row(0).locator('.ajax-tools-textarea-edit').click();
await page.waitForTimeout(600);
await page.locator('.at-ve-status input').fill('202');
await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList[0].interfaceList[0].responses[0].statusCode = '201';
  await chrome.storage.local.set({ ajaxDataList });
});
await page.locator('[data-variant-save]').click();
await page.waitForTimeout(500);
check(
  '同一方案状态码发生并发修改时阻止覆盖并保留草稿',
  (await page.locator('.at-ve-modal').count()) === 1 &&
    (await page.locator('.at-ve-status input').inputValue()) === '202' &&
    (await page.locator('[data-variant-error]').innerText()).includes('在其他位置修改'),
  await page.locator('[data-variant-error]').innerText(),
);
check('并发冲突时存储值保持远端更新', (await readRule()).responses[0].statusCode === '201');
await page.locator('.at-ve-footer button').first().click();
await page
  .locator('.n-modal:visible')
  .filter({ hasText: '放弃未保存的修改' })
  .locator('button', { hasText: '放弃修改' })
  .click();
await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  delete ajaxDataList[0].interfaceList[0].responses[0].statusCode;
  await chrome.storage.local.set({ ajaxDataList });
});
await reload();

console.log('\n[1] 规则行：两个分区与行头摘要');
check('渲染出 1 个响应方案', (await page.locator('.at-variant').count()) === 1);
const head = page.locator('.at-rule-item').first();
check(
  '行头响应摘要：Mock 1',
  (await head.locator('[data-lane-chip="response"]').innerText()).includes('Mock 1'),
  await head.locator('[data-lane-chip="response"]').innerText(),
);
check(
  '行头请求摘要：未配置',
  (await head.locator('[data-lane-chip="request"]').innerText()).includes('未配置'),
  await head.locator('[data-lane-chip="request"]').innerText(),
);
check(
  '展开后是「请求改写」「响应处理」两个分区',
  (await page.locator('[data-lane="request"]').count()) === 1 &&
    (await page.locator('[data-lane="response"]').count()) === 1,
);

console.log('\n[2] 添加响应方案：进入全屏编辑器');
await page.locator('[data-lane-add="response"]').click();
await page.waitForTimeout(1300);
check(
  '打开「添加响应方案」编辑器',
  (await page.locator('.n-modal .n-card-header__main').innerText()).includes('添加响应方案'),
  await page.locator('.n-modal .n-card-header__main').innerText(),
);
check(
  '执行结果常驻：静态 Mock',
  (await page.locator('[data-variant-execution]').innerText()).includes('静态 Mock'),
  await page.locator('[data-variant-execution]').innerText(),
);
check('规则是 POST：提示服务端副作用不会发生', (await page.locator('[data-variant-side-effect]').count()) === 1);
check(
  '匹配条件与响应设置分别可见',
  (await page.locator('[data-variant-conditions]').isVisible()) &&
    (await page.locator('[data-variant-response-settings]').isVisible()) &&
    (await page.locator('.at-ve-status input').isVisible()) &&
    (await page.locator('.at-ve-headers-input textarea').isVisible()),
);
await page.locator('[data-variant-save]').click();
await page.waitForTimeout(400);
check(
  '空方案不能保存',
  (await page.locator('[data-variant-error]').innerText()).includes('请填写响应内容'),
  await page.locator('[data-variant-error]').innerText(),
);
// 只填状态码：方案照样参与匹配，命中后返回空正文
await page.locator('.at-ve-status input').fill('99');
await page.locator('[data-variant-save]').click();
await page.waitForTimeout(250);
check(
  '非法状态码阻止保存且保留编辑器和输入值',
  (await page.locator('.at-ve-modal').count()) === 1 &&
    (await page.locator('.at-ve-status input').inputValue()) === '99' &&
    (await page.locator('[data-variant-error]').count()) === 1,
  await page.locator('[data-variant-error]').innerText(),
);
await page.locator('.at-ve-status input').fill('204');
check('正文为空且配了状态码：提示返回空正文', (await page.locator('[data-variant-empty-note]').count()) === 1);
await page.evaluate(() => {
  const runtime = globalThis.browser.runtime;
  const original = runtime.sendMessage.bind(runtime);
  window.__restoreRuleMessages = () => {
    runtime.sendMessage = original;
  };
  runtime.sendMessage = (message, ...args) => {
    if (message?.type === 'ajaxTools_rules' && message.action === 'mutate') {
      return Promise.reject(new Error('fixture-save-failure'));
    }
    return original(message, ...args);
  };
});
await page.locator('[data-variant-save]').click();
await page.waitForTimeout(450);
check(
  '存储失败时编辑器保留，重试内容仍在',
  (await page.locator('.at-ve-modal').count()) === 1 &&
    (await page.locator('.at-ve-status input').inputValue()) === '204' &&
    (await page.locator('[data-variant-error]').innerText()).includes('fixture-save-failure'),
  await page.locator('[data-variant-error]').innerText(),
);
await page.evaluate(() => window.__restoreRuleMessages?.());
await page.locator('[data-variant-save]').click();
await page.waitForTimeout(900);
check('方案数变成 2', (await page.locator('.at-variant').count()) === 2);
let stored = await readRule();
check('落库 responses 有 2 项', stored?.responses?.length === 2, JSON.stringify(stored?.responses?.length));
const added = stored?.responses?.[1] ?? {};
check(
  '新方案：静态 Mock + 明确空正文 + 状态码 204',
  added.executionMode === 'mock' &&
    added.bodyMode === 'replace' &&
    added.statusCode === '204' &&
    added.responseText === '',
  JSON.stringify(added),
);

console.log('\n[3] 类型下拉常驻（关键回归）');
const typeSelects = page.locator('.at-variant-type');
check('每个方案都有类型下拉', (await typeSelects.count()) === 2, String(await typeSelects.count()));
await typeSelects.nth(1).click();
await page.waitForTimeout(300);
await page.locator('.n-base-select-option', { hasText: /^BIN$/ }).first().click();
await page.waitForTimeout(700);
stored = await readRule();
check(
  '第二个方案已切为二进制',
  stored?.responses?.[1]?.language === 'binary',
  JSON.stringify(stored?.responses?.map((item) => item.language)),
);
check(
  '切二进制后 content-type 自动切为默认值',
  stored?.responses?.[1]?.responseHeaders === 'content-type: application/octet-stream',
  JSON.stringify(stored?.responses?.[1]?.responseHeaders),
);
check(
  '切二进制后类型下拉仍存在',
  (await page.locator('.at-variant-type').count()) === 2,
  '仍是 ' + (await page.locator('.at-variant-type').count()) + ' 个',
);
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
await page.locator('.at-variant-type').nth(1).click();
await page.waitForTimeout(300);
// naive-ui 下拉是虚拟滚动：当前值是 BIN 时 JSON 被滚出可视区，先滚回顶部
await page.evaluate(() => {
  const list = document.querySelector('.n-virtual-list');
  if (list) {
    list.scrollTop = 0;
  }
});
await page.waitForTimeout(300);
await page
  .locator('.n-base-select-option', { hasText: /^JSON$/ })
  .first()
  .click();
await page.waitForTimeout(700);
stored = await readRule();
check(
  '二进制可以切回 JSON（修复卡死）',
  stored?.responses?.[1]?.language === 'json',
  JSON.stringify(stored?.responses?.map((item) => item.language)),
);
check('切回后二进制引用已清空', !stored?.responses?.[1]?.binaryKey);
check(
  '切回 JSON 后 content-type 自动切为 application/json',
  stored?.responses?.[1]?.responseHeaders === 'content-type: application/json',
  JSON.stringify(stored?.responses?.[1]?.responseHeaders),
);

console.log('\n[4] 条件挂在方案上');
await row(1).locator('.at-cond-edit').click();
await page.locator('.at-cond-panel .at-filter-add').click();
await page.locator('.at-cond-panel .at-filter-value input').first().fill('/second-row');
await page.waitForTimeout(450);
stored = await readRule();
check(
  '第二行加条件后写在第二行',
  stored?.responses?.[1]?.conditions?.[0]?.value === '/second-row' &&
    (stored?.responses?.[0]?.conditions?.length ?? 0) === 0,
  JSON.stringify(stored?.responses?.map((item) => ({ id: item.id, conditions: item.conditions }))),
);
check('第二行显示自己刚添加的条件', (await row(1).locator('.at-cond-chip').count()) === 1);
await page.locator('.at-cond-panel-head .at-link-btn').filter({ hasText: '收起' }).click();
await page.waitForTimeout(250);
await page.setViewportSize({ width: 430, height: 1000 });
await row(1).locator('.at-cond-edit').click();
await page.waitForTimeout(350);
await page.locator('.at-cond-popover:visible').waitFor({ state: 'visible', timeout: 2000 });
const popoverBounds = await page
  .locator('.at-cond-popover:visible')
  .last()
  .evaluate((panel) => {
    const rect = panel.getBoundingClientRect();
    const add = panel.querySelector('.at-filter-add')?.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      viewport: document.documentElement.clientWidth,
      addVisible:
        !!add && add.width > 0 && add.height > 0 && add.left >= 0 && add.right <= document.documentElement.clientWidth,
    };
  });
check(
  '窄侧栏条件弹层不越界且添加按钮可见',
  popoverBounds.left >= 0 && popoverBounds.right <= popoverBounds.viewport && popoverBounds.addVisible,
  JSON.stringify(popoverBounds),
);
await page.locator('.at-cond-panel-head .at-link-btn').filter({ hasText: '收起' }).click();
await page.setViewportSize({ width: 1180, height: 1000 });
await page.waitForTimeout(250);
check(
  '每个方案都有自己的条件入口（没有锁死的兜底行）',
  (await page.locator('.at-variant .at-cond-edit').count()) === 2,
  String(await page.locator('.at-variant .at-cond-edit').count()),
);
await row(0).locator('.at-cond-edit').click();
await page.waitForTimeout(400);
// 没有条件的方案：条件编辑器里不该有伪造的占位行
const condRows = await page.locator('.at-cond-panel .at-filter-row').count();
check('无条件方案的编辑器是空的（没有伪造的占位条件）', condRows === 0, String(condRows));
await page.locator('.at-cond-panel .at-filter-add').click();
await page.waitForTimeout(300);
// 新条件行默认字段是 url，按「查询参数」的分流场景先切字段
await page.locator('.at-cond-panel .at-filter-field').first().click();
await page.waitForTimeout(300);
await page.locator('.n-base-select-option', { hasText: '查询参数' }).first().click();
await page.waitForTimeout(300);
await page.locator('.at-cond-panel .at-filter-key input').first().fill('id');
await page.locator('.at-cond-panel .at-filter-value input').first().fill('999');
await page.waitForTimeout(450);
stored = await readRule();
check(
  '条件行已落库到第一行',
  stored?.responses?.[0]?.conditions?.length === 1 && stored?.responses?.[0]?.conditions?.[0]?.value === '999',
  JSON.stringify(stored?.responses?.[0]?.conditions),
);
check(
  '第二行条件没有被改动',
  stored?.responses?.[1]?.conditions?.[0]?.value === '/second-row',
  JSON.stringify(stored?.responses?.[1]?.conditions),
);
check(
  '条件胶囊显示',
  (await row(0).locator('.at-cond-chip').count()) === 1,
  await row(0)
    .locator('.at-cond-chip')
    .innerText()
    .catch(() => ''),
);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
// 行头：左侧身份信息两行，右侧分区摘要列两行；摘要列整体与行头垂直居中
const headerGeometry = await page
  .locator('.at-rule-item')
  .first()
  .evaluate((item) => {
    const box = (selector) => item.querySelector(selector)?.getBoundingClientRect();
    const main = ['.at-rule-method', 'input.at-rule-path', 'input.at-rule-alias', '.at-filter-chip'].map((selector) =>
      Math.round(box(selector)?.height ?? 0),
    );
    const header = box('.at-rule-header');
    const summary = box('.at-rule-chips');
    const headerMiddle = (header?.top ?? 0) + (header?.height ?? 0) / 2;
    const summaryMiddle = (summary?.top ?? 0) + (summary?.height ?? 0) / 2;
    const chips = ['[data-lane-chip="request"]', '[data-lane-chip="response"]'].map((selector) => {
      const rect = box(selector);
      return {
        height: Math.round(rect?.height ?? 0),
        top: Math.round((rect?.top ?? 0) * 10) / 10,
        left: Math.round((rect?.left ?? 0) * 10) / 10,
        right: Math.round((rect?.right ?? 0) * 10) / 10,
      };
    });
    return {
      main,
      chips,
      summaryOffset: Math.round((summaryMiddle - headerMiddle) * 10) / 10,
    };
  });
check(
  '折叠规则行的输入框与徽标高度统一为 22px',
  headerGeometry.main.length === 4 && headerGeometry.main.every((height) => height === 22),
  JSON.stringify(headerGeometry.main),
);
check(
  '两个分区摘要等高、左对齐且整组在行头内垂直居中',
  headerGeometry.chips[0]?.height === headerGeometry.chips[1]?.height &&
    headerGeometry.chips.every(
      (chip) =>
        Math.abs(chip.left - headerGeometry.chips[0].left) <= 1 &&
        Math.abs(chip.right - headerGeometry.chips[0].right) <= 1,
    ) &&
    Math.abs(headerGeometry.summaryOffset) <= 1 &&
    headerGeometry.chips[1].top - headerGeometry.chips[0].top >= headerGeometry.chips[0].height + 2 &&
    headerGeometry.chips[1].top - headerGeometry.chips[0].top <= headerGeometry.chips[0].height + 4,
  JSON.stringify(headerGeometry),
);

console.log('\n[5] 复制 / 删除 / 排序');
await openMore(0);
await pickOption('复制方案');
check(
  '复制方案后共 3 个',
  (await page.locator('.at-variant').count()) === 3,
  String(await page.locator('.at-variant').count()),
);
stored = await readRule();
const duplicateIndex = stored.responses.findIndex(
  (item) => item.id !== 'v-base' && item.conditions?.[0]?.value === '999',
);
check(
  '副本紧跟在原方案之后',
  duplicateIndex === 1,
  JSON.stringify(stored.responses.map((item) => [item.id, item.conditions?.[0]?.value])),
);
await openMore(duplicateIndex);
await pickOption('删除方案');
stored = await readRule();
check(
  '删除方案生效',
  stored?.responses?.length === 2 && stored.responses[0].id === 'v-base',
  JSON.stringify(stored?.responses?.map((item) => item.id)),
);
// 排序：只在同阶段内交换；列表顺序就是命中顺序
await openMore(0);
await pickOption('下移');
stored = await readRule();
check(
  '下移后顺序交换',
  stored?.responses?.[0]?.conditions?.[0]?.value === '/second-row' &&
    stored?.responses?.[1]?.conditions?.[0]?.value === '999',
  JSON.stringify(stored?.responses?.map((item) => item.conditions?.[0]?.value)),
);

console.log('\n[6] 方案可以删到空（没有兜底地板）');
await seed([rule('r1', [v('only', '{}')])]);
await reload();
await openMore(0);
check(
  '最后一个方案也有删除项',
  (await page.locator('.n-dropdown-option').filter({ hasText: '删除方案' }).count()) === 1,
);
await pickOption('删除方案');
stored = await readRule();
check('最后一个方案删除后 responses 为空', stored?.responses?.length === 0, JSON.stringify(stored?.responses));
check(
  '删空后行头显示「响应 · 未配置」',
  (await page.locator('[data-lane-chip="response"]').innerText()).includes('未配置'),
  await page.locator('[data-lane-chip="response"]').innerText(),
);
check(
  '删空后分区仍在，且有添加入口与空状态',
  (await page.locator('[data-lane-add="response"]').count()) === 1 &&
    (await page.locator('[data-lane="response"]').innerText()).includes('暂无方案'),
  await page.locator('[data-lane="response"]').innerText(),
);
check('删空后没有方案行', (await page.locator('.at-variant').count()) === 0);
// 持久化：重开面板仍是空
await reload();
check('重开面板后仍然是空（不自动补兜底）', ((await readRule())?.responses?.length ?? -1) === 0);

console.log('\n[7] 跨组复制');
const sourceCondition = [{ id: 'copy-source-condition', field: 'query', key: 'id', op: 'eq', value: '8' }];
await seed([
  rule('r1', [
    v('copy-source-variant', '{"code":8}', { name: '样本分支', conditions: sourceCondition }),
    v('copy-source-default', '{"code":0}', { name: '默认' }),
  ]),
]);
await worker.evaluate(
  async (targetResponses) => {
    const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
    const source = ajaxDataList[0].interfaceList[0];
    ajaxDataList.push({
      id: 'target-group',
      summaryText: '复制目标',
      collapsed: false,
      collapseActiveKeys: ['target-rule'],
      headerClass: 'ajax-tools-color-green',
      pageUrlFilter: '',
      interfaceList: [
        {
          ...JSON.parse(JSON.stringify(source)),
          key: 'target-rule',
          alias: '目标订单',
          requestDes: '目标订单',
          responses: targetResponses,
        },
      ],
    });
    await chrome.storage.local.set({ ajaxDataList });
  },
  [v('target-default', '{"target":true}', { name: '目标默认' })],
);
await reload();
const initialRules = await readGroups();
const sourceRuleBeforeCopy = initialRules[0].interfaceList[0];
await openMore(0);
await page.locator('.n-dropdown-option').filter({ hasText: '复制到其他分组' }).click();
await page.waitForTimeout(400);
await page.locator('.at-copy-field .n-base-selection').first().click();
await page
  .locator('.n-base-select-option')
  .filter({ hasText: /^复制目标$/ })
  .click();
await page.waitForTimeout(200);
await page.locator('.at-copy-mode .n-radio').filter({ hasText: '只复制这个变体' }).click();
await page.waitForTimeout(200);
await page.locator('.at-copy-field .n-base-selection').nth(1).click();
await page.locator('.n-base-select-option', { hasText: '目标订单' }).click();
await page.waitForTimeout(350);
const copyPreview = await page
  .locator('.at-copy-counts')
  .innerText()
  .catch(() => '');
const copyWarnings = await page.locator('.at-copy-warning').allInnerTexts();
const copyConfirm = page.locator('.n-modal .n-card__footer button').last();
const copyConfirmEnabled = await copyConfirm.isEnabled();
if (copyConfirmEnabled) {
  await copyConfirm.click();
}
await page.waitForTimeout(700);
const copiedGroups = await readGroups();
const sourceRuleAfterCopy = copiedGroups[0].interfaceList.find((item) => item.key === sourceRuleBeforeCopy.key);
const targetRuleAfterCopy = copiedGroups[1].interfaceList.find((item) => item.key === 'target-rule');
check(
  '单方案复制：目标新增一行、追加在末尾，源规则不变',
  copyConfirmEnabled &&
    targetRuleAfterCopy.responses.length === 2 &&
    targetRuleAfterCopy.responses.at(-1).conditions[0].value === '8' &&
    JSON.stringify(sourceRuleAfterCopy) === JSON.stringify(sourceRuleBeforeCopy),
  `${copyPreview} · ${JSON.stringify(copyWarnings)} · confirm=${copyConfirmEnabled} · 目标 ${targetRuleAfterCopy.responses.length} 个响应`,
);

await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList.push({
    id: 'full-group',
    summaryText: '完整复制目标',
    collapsed: false,
    collapseActiveKeys: [],
    headerClass: 'ajax-tools-color-purple',
    interfaceList: [],
  });
  await chrome.storage.local.set({ ajaxDataList });
});
await reload();
const sourceBeforeFullCopy = (await readGroups())[0].interfaceList[0];
await page.locator('.at-rule-item').first().locator('.at-rule-actions .at-icon-btn').click();
await page.locator('.n-dropdown-option').filter({ hasText: '复制整条规则到' }).click();
await page.waitForTimeout(350);
await page.locator('.at-copy-field .n-base-selection').first().click();
await page.locator('.n-base-select-option', { hasText: '完整复制目标' }).click();
await page.waitForTimeout(350);
const fullCopyConfirm = page.locator('.n-modal .n-card__footer button').last();
const fullCopyEnabled = await fullCopyConfirm.isEnabled();
if (fullCopyEnabled) {
  await fullCopyConfirm.click();
}
await page.waitForTimeout(650);
const fullCopied = await readGroups();
const fullTarget = fullCopied[2].interfaceList[0];
check(
  '整条规则复制包含全部响应方案且源不变',
  fullCopyEnabled &&
    fullTarget.responses.length === sourceBeforeFullCopy.responses.length &&
    fullTarget.responses.map((item) => item.responseText).join('|') ===
      sourceBeforeFullCopy.responses.map((item) => item.responseText).join('|') &&
    fullTarget.key !== sourceBeforeFullCopy.key &&
    fullTarget.responses.every((item, index) => item.id !== sourceBeforeFullCopy.responses[index].id) &&
    JSON.stringify(fullCopied[0].interfaceList[0]) === JSON.stringify(sourceBeforeFullCopy),
  `目标方案 ${fullTarget.responses.length}`,
);

// 无条件方案 ↔ 目标已有无条件方案：同条件冲突，必须由用户选处理方式
await openMore(1);
await page.locator('.n-dropdown-option').filter({ hasText: '复制到其他分组' }).click();
await page.waitForTimeout(400);
await page.locator('.at-copy-field .n-base-selection').first().click();
await page
  .locator('.n-base-select-option')
  .filter({ hasText: /^复制目标$/ })
  .click();
await page.waitForTimeout(200);
await page.locator('.at-copy-mode .n-radio').filter({ hasText: '只复制这个变体' }).click();
await page.waitForTimeout(200);
await page.locator('.at-copy-field .n-base-selection').nth(1).click();
await page.locator('.n-base-select-option', { hasText: '目标订单' }).click();
await page.waitForTimeout(350);
check(
  '同条件冲突：未选择处理方式前不能确认',
  !(await page.locator('.n-modal .n-card__footer button').last().isEnabled()),
);
await page.locator('.at-copy-fallback .n-radio').filter({ hasText: '新增停用备选' }).click();
await page.waitForTimeout(350);
check(
  '选择「新增停用备选」后可以确认，且选择不会被预览重算清空',
  (await page.locator('.n-modal .n-card__footer button').last().isEnabled()) &&
    (await page.locator('.at-copy-fallback .n-radio--checked').count()) === 1,
);
await page.locator('.n-modal .n-card__footer button').last().click();
await page.waitForTimeout(700);
const afterConflictCopy = (await readGroups())[1].interfaceList.find((item) => item.key === 'target-rule');
check(
  '停用备选追加到末尾，目标原有方案不动',
  afterConflictCopy.responses.length === 3 &&
    afterConflictCopy.responses.at(-1).open === false &&
    afterConflictCopy.responses[0].responseText === '{"target":true}',
  JSON.stringify(afterConflictCopy.responses.map((item) => [item.open, item.responseText])),
);

await page.getByTestId('main-menu').click();
await page.locator('.n-dropdown-option').filter({ hasText: '最近操作' }).click();
await page.waitForTimeout(500);
await page
  .locator('.at-operation-row')
  .filter({ hasText: '已复制规则到其他分组' })
  .getByRole('button', { name: '撤销' })
  .click();
await page.waitForTimeout(500);
const afterUndoCopy = await readGroups();
check(
  '操作历史撤销整条复制且保留源规则',
  afterUndoCopy[2].interfaceList.length === 0 &&
    JSON.stringify(afterUndoCopy[0].interfaceList[0]) === JSON.stringify(sourceBeforeFullCopy),
  `目标规则数 ${afterUndoCopy[2].interfaceList.length}`,
);

await worker.evaluate(async () => {
  const { ajaxDataList } = await chrome.storage.local.get('ajaxDataList');
  ajaxDataList[1].interfaceList
    .find((item) => item.key === 'target-rule')
    .responses.find((item) => item.conditions.length).responseText = '{"edited-after-copy":true}';
  await chrome.storage.local.set({ ajaxDataList });
});
await page.waitForTimeout(500);
await page
  .locator('.at-operation-row')
  .filter({ hasText: '已复制响应到其他分组' })
  .first()
  .getByRole('button', { name: '撤销' })
  .click();
await page.waitForTimeout(500);
const afterUndoConflict = await readGroups();
check(
  '撤销冲突保留后续编辑',
  afterUndoConflict[1].interfaceList
    .find((item) => item.key === 'target-rule')
    .responses.some((item) => item.responseText === '{"edited-after-copy":true}'),
  '编辑仍保留',
);

console.log('\n[8] 顺序即优先级：无条件方案排在前面的遮挡提示');
await seed([
  rule('r1', [
    v('v-uncond', '{"row":"A"}'),
    v('v-cond', '{"row":"cond"}', { conditions: [{ id: 'c-order', field: 'query', key: 'id', op: 'eq', value: '1' }] }),
  ]),
]);
await reload();
check(
  '渲染顺序 = 存储顺序（不重排）',
  JSON.stringify((await readRule())?.responses?.map((item) => item.id)) === JSON.stringify(['v-uncond', 'v-cond']),
  JSON.stringify((await readRule())?.responses?.map((item) => item.id)),
);
check(
  '前面的无条件方案接住全部请求：后面的条件方案标为被遮挡',
  (await row(1).innerText()).includes('被更靠前'),
  (await row(1).innerText()).replace(/\s+/g, ' ').slice(0, 120),
);
check(
  '排在前面的无条件方案没有被遮挡提示',
  !(await row(0).innerText()).includes('被更靠前'),
  (await row(0).innerText()).replace(/\s+/g, ' ').slice(0, 120),
);
await openMore(1);
await pickOption('上移');
check(
  '用户上移后顺序随之变化',
  JSON.stringify((await readRule())?.responses?.map((item) => item.id)) === JSON.stringify(['v-cond', 'v-uncond']),
  JSON.stringify((await readRule())?.responses?.map((item) => item.id)),
);
// 条件方案排到无条件方案前面：两条都有效（前者只接住自己的条件），不再有“被遮挡”
check(
  '条件方案上移到最前：无条件方案仍然有效，两条都没有遮挡提示',
  !(await row(0).innerText()).includes('被更靠前') && !(await row(1).innerText()).includes('被更靠前'),
  `${(await row(0).innerText()).replace(/\s+/g, ' ').slice(0, 50)} | ${(await row(1).innerText()).replace(/\s+/g, ' ').slice(0, 50)}`,
);

check('全程没有页面异常', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 4)));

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
