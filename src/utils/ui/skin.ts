/**
 * 皮肤（浅色 / 深色）统一入口。
 *
 * 三个界面（主面板 / U-Network / DNR）都调用 `initSkin()`：
 * 读 storage → 写 `document.documentElement[data-at-skin]` → 监听变化。
 * 具体配色由 CSS 变量承载（见 global.scss 顶部），naive 组件则切 `darkTheme`。
 *
 * 为什么不用 `filter: invert()`：那会把 emoji、图片、语义色（绿/红/青）一起翻转，
 * 深色下"成功"变粉、"SSE 青"变红，且无法局部修正。
 */
import { computed, ref } from 'vue';
import { browser } from 'wxt/browser';

export type Skin = 'light' | 'dark';

const STORAGE_KEY = 'ajaxToolsSkin';

/** 当前皮肤（只读用途：绑定 naive 主题、Monaco 主题） */
export const skin = ref<Skin>('light');
export const isDark = computed(() => skin.value === 'dark');

function apply(next: Skin): void {
  skin.value = next;
  document.documentElement.dataset.atSkin = next;
}

/** 切换皮肤：先更新界面再落库，避免 storage 往返造成闪烁 */
export async function setSkin(next: Skin): Promise<void> {
  apply(next);
  try {
    await browser.storage.local.set({ [STORAGE_KEY]: next });
  } catch {
    // storage 不可用时至少本次会话已生效
  }
}

/** 在页面挂载时调用一次；重复调用只多挂一个监听，行为仍然幂等 */
let listening = false;

export async function initSkin(): Promise<void> {
  try {
    const raw = (await browser.storage.local.get(STORAGE_KEY)) as Record<string, unknown>;
    apply((raw[STORAGE_KEY] as Skin) ?? 'light');
  } catch {
    apply('light');
  }
  // refreshFromStorage / 多个入口都会调用 initSkin：监听只挂一次，避免重复回调
  if (!listening) {
    try {
      if (!browser.storage?.onChanged?.addListener) return;
      browser.storage.onChanged.addListener((changes, namespace) => {
        if (namespace !== 'local' || !changes[STORAGE_KEY]) return;
        apply((changes[STORAGE_KEY].newValue as Skin) ?? 'light');
      });
      listening = true;
    } catch {
      // Extension reload may invalidate the API between reading and subscribing.
    }
  }
}
