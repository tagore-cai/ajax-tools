/**
 * 轻量 i18n：基于 Vue 响应式，不引入 vue-i18n 依赖。
 * 支持中/英切换，选择持久化到 storage（ajaxToolsLocale）。
 *
 * 文案本体按语言拆在 i18n/en.ts 与 i18n/zh.ts：
 * 单文件近 900 行时改一个词要在两个大对象里翻，拆开后两边可以并排对照。
 */
import { ref, computed } from 'vue';
import { browser } from 'wxt/browser';
import { en } from './i18n/en';
import { zh } from './i18n/zh';

export type Locale = 'zh' | 'en';

export const STORAGE_KEY_LOCALE = 'ajaxToolsLocale';

const messages = { en, zh };

export type MessageKey = keyof typeof messages.en;

const current = ref<Locale>('en');
export const locale = computed(() => current.value);
/** t('key') 返回当前语言文案 */
export function t(key: MessageKey): string {
  return messages[current.value][key] ?? messages.en[key] ?? String(key);
}

/** 带占位符的文案：tf('key', { n: 3 }) 把文案里的 {n} 换成 3；没有对应参数的占位符原样保留 */
export function tf(key: MessageKey, params: Record<string, string | number>): string {
  return t(key).replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

/** 切换语言并持久化 */
export function setLocale(next: Locale): void {
  current.value = next;
  try {
    void browser.storage.local.set({ [STORAGE_KEY_LOCALE]: next }).catch(() => {});
  } catch {
    // Extension reload may invalidate the API after the UI has already changed.
  }
}

/** 从 storage 初始化语言（默认跟随浏览器语言） */
export async function initLocale(): Promise<void> {
  try {
    const result = (await browser.storage.local.get(STORAGE_KEY_LOCALE)) as Record<string, unknown>;
    const saved = result[STORAGE_KEY_LOCALE];
    if (saved === 'zh' || saved === 'en') {
      current.value = saved;
      return;
    }
  } catch {
    // Extension reload can invalidate storage while a panel is mounting.
  }
  const navLang = (navigator.language || 'en').toLowerCase();
  current.value = navLang.startsWith('zh') ? 'zh' : 'en';
}
