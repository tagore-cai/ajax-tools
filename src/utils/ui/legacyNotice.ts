/** storage 里出现过旧结构的规则：只提示一次（标记由 background 在过滤时落下）。 */
import { browser } from 'wxt/browser';
import { showToast } from './toast';
import { t } from '../i18n';

const LEGACY_NOTICE_KEY = 'ajaxToolsLegacyNotice';

export async function notifyLegacyRulesOnce(): Promise<void> {
  try {
    const state = (await browser.storage.local.get(LEGACY_NOTICE_KEY)) as Record<string, unknown>;
    if (state[LEGACY_NOTICE_KEY] !== true) return;
    await browser.storage.local.set({ [LEGACY_NOTICE_KEY]: 'seen' });
    showToast(t('legacyRulesNotice'), 'info', 12000);
  } catch {
    /* 提示失败不影响面板 */
  }
}
