/**
 * 面板类套件共用的小工具：种规则（自动升级到当前模型）、展开响应方案正文。
 *
 * 请求改写 v1.1 之后规则模型变了（两个分区 + responses），存量套件的夹具还是旧形状；
 * 种数据统一走这里，套件自己不用关心升级细节。
 */
import { upgradeGroups } from './ruleFixture.mjs';

/**
 * 把分组列表写进扩展 storage。旧形状的规则会先升级成当前模型（见 ruleFixture.mjs）。
 * settings 里可以带 ajaxToolsLocale / ajaxToolsSwitchOn 之类的其它键。
 */
export async function seedRules(worker, groups, settings = {}, senderPage) {
  if (!senderPage) throw new Error('seedRules requires an extension page as the rule mutation sender');
  await worker.evaluate(async (extra) => chrome.storage.local.set(extra), settings);
  await senderPage.evaluate(async (list) => {
    const read = await chrome.runtime.sendMessage({ type: 'ajaxTools_rules', version: 1, action: 'read' });
    if (!read?.snapshot) throw new Error('rule-read-failed');
    const mutation = {
      version: 1,
      operationId: crypto.randomUUID(),
      basedOnRevision: read.snapshot.revision,
      patches: [],
      replacement: list,
    };
    const result = await chrome.runtime.sendMessage({ type: 'ajaxTools_rules', action: 'mutate', mutation });
    if (!['applied', 'committed'].includes(result?.status)) {
      throw new Error('rule-seed-failed:' + JSON.stringify(result));
    }
  }, upgradeGroups(groups));
}

/**
 * 新模型里响应方案的正文默认收起（行上只留名称 / 条件 / 摘要）。
 * 存量套件要操作内联编辑器（textarea、格式化按钮、模板入口）之前先调用它。
 */
export async function expandVariantBodies(page, scope = page) {
  const toggles = scope.locator('[data-variant-body-toggle]');
  const count = await toggles.count();
  for (let index = 0; index < count; index += 1) {
    const toggle = toggles.nth(index);
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click();
    }
    await page.waitForTimeout(120);
  }
}

/** 读回 storage 里的规则列表 */
export async function storedRules(worker) {
  return worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList ?? []);
}
