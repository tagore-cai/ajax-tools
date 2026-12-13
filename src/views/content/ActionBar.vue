<template>
  <header class="ajax-interceptor-action-bar" :class="{ 'is-mini': mini }">
    <div class="abar-left">
      <span class="abar-brand" :title="t('brand')">
        <span class="abar-logo"><AppIcon name="brand" :size="16" :stroke-width="2.2" /></span>
        <span class="abar-title ajax-interceptor-hide-mini">{{ t('brand') }}</span>
      </span>
      <button
        type="button"
        class="abar-toggle"
        :class="{ off: !interceptionOn }"
        :title="t('interceptToggleTip')"
        :aria-label="interceptionOn ? t('interceptOn') : t('interceptOff')"
        @click="toggleInterception"
      >
        <span class="abar-toggle-dot"></span>
        <span>{{ interceptionOn ? 'ON' : 'OFF' }}</span>
      </button>
    </div>

    <div class="abar-right">
      <button
        type="button"
        class="abar-icon"
        :title="mini ? t('zoomIn') : t('zoomOut')"
        :aria-label="mini ? t('zoomIn') : t('zoomOut')"
        @click="onZoom"
      >
        <AppIcon :name="mini ? 'zoom-in' : 'zoom-out'" :size="15" />
      </button>
      <button
        type="button"
        class="abar-icon abar-secondary"
        :title="anchor === 'right' ? t('dockLeft') : t('dockRight')"
        :aria-label="anchor === 'right' ? t('dockLeft') : t('dockRight')"
        @click="onDock"
      >
        <AppIcon :name="anchor === 'right' ? 'panel-left' : 'panel-right'" :size="15" />
      </button>
      <button
        v-if="pipSupported"
        type="button"
        class="abar-icon abar-secondary"
        :title="t('pictureInPicture')"
        :aria-label="t('pictureInPicture')"
        @click="onPip"
      >
        <AppIcon name="pip" :size="15" />
        <span v-if="pipNew" class="ajax-interceptor-new"></span>
      </button>
      <button
        type="button"
        class="abar-icon abar-secondary"
        :title="mode === 'dark' ? t('themeLight') : t('themeDark')"
        :aria-label="mode === 'dark' ? t('themeLight') : t('themeDark')"
        @click="onTheme"
      >
        <AppIcon :name="mode === 'dark' ? 'sun' : 'moon'" :size="15" />
      </button>
      <button
        type="button"
        class="abar-icon abar-secondary"
        :title="t('dnrPage')"
        :aria-label="t('dnrPage')"
        @click="onCodeNet"
      >
        <AppIcon name="layers" :size="15" />
        <span v-if="codeNetNew" class="ajax-interceptor-new"></span>
      </button>
      <button
        type="button"
        class="abar-icon abar-secondary"
        :title="t('newTab')"
        :aria-label="t('newTab')"
        @click="emit('newtab')"
      >
        <AppIcon name="external" :size="15" />
      </button>
      <button
        type="button"
        class="abar-icon abar-secondary"
        :title="t('discussions')"
        :aria-label="t('discussions')"
        @click="emit('discussions')"
      >
        <AppIcon name="message" :size="15" />
      </button>
      <button
        type="button"
        class="abar-icon abar-close"
        :title="t('closePanel')"
        :aria-label="t('closePanel')"
        @click="emit('close')"
      >
        <AppIcon name="close" :size="15" />
      </button>
    </div>
  </header>
</template>

<script setup lang="ts">
/**
 * 右侧面板顶栏。
 *
 * 只负责渲染与交互；所有会改动宿主 DOM 的动作通过 emit 交给 content script 执行
 * （content script 运行在 ISOLATED world，能操作宿主 DOM；iframe 内的 Vue 不能）。
 * 图标统一用 AppIcon 内联 SVG，不再依赖 iconfont —— 字体图标在宿主页面需要额外注入
 * 3 个字体文件，且基线/颜色和按钮里的文本对不齐。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import AppIcon from '../../components/ui/AppIcon.vue';
import { initLocale, t } from '../../utils/i18n';
import { supportsDocumentPip } from '../../utils/ui/pictureInPicture';

type PanelAnchor = 'left' | 'right';

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'zoom', small: boolean): void;
  (e: 'dock', anchor: PanelAnchor): void;
  (e: 'pip'): void;
  (e: 'theme', mode: ThemeMode): void;
  (e: 'discussions'): void;
  (e: 'codenet'): void;
  (e: 'newtab'): void;
}>();

type ThemeMode = 'light' | 'dark';

const props = withDefaults(
  defineProps<{
    /** 仅用于刷新后恢复初始迷你态；之后由顶栏自己维护 */
    initialMini?: boolean;
    /** 宿主面板当前贴左还是贴右 */
    initialAnchor?: PanelAnchor;
  }>(),
  {
    initialMini: false,
    initialAnchor: 'right',
  },
);
/** 迷你态：只有 180px 宽，隐藏次要动作，避免按钮被挤出容器 */
const mini = ref(props.initialMini);
const anchor = ref<PanelAnchor>(props.initialAnchor);
const mode = ref<ThemeMode>('light');
const pipNew = ref(true);
/** 没有 Document PiP 的浏览器（Firefox / Safari）不显示这个入口，避免点了没反应 */
const pipSupported = supportsDocumentPip();
const codeNetNew = ref(true);
/** 全局页面拦截开关：与 main 面板共用 ajaxToolsSwitchOn，storage 变化由 content 自动同步到页面 */
const interceptionOn = ref(true);
let onStorageChanged: ((changes: Record<string, { newValue?: unknown }>, namespace: string) => void) | null = null;

function persistSetting(values: Record<string, unknown>): void {
  try {
    void browser.storage?.local?.set(values).catch(() => undefined);
  } catch {
    // The current action bar remains usable when the extension is reloaded.
  }
}

function toggleInterception(): void {
  interceptionOn.value = !interceptionOn.value;
  persistSetting({ ajaxToolsSwitchOn: interceptionOn.value });
}
function onZoom(): void {
  mini.value = !mini.value;
  emit('zoom', mini.value);
}
function onDock(): void {
  anchor.value = anchor.value === 'right' ? 'left' : 'right';
  emit('dock', anchor.value);
}
function onTheme(): void {
  mode.value = mode.value === 'dark' ? 'light' : 'dark';
  emit('theme', mode.value);
  persistSetting({ ajaxToolsSkin: mode.value });
}
function onPip(): void {
  if (pipNew.value) {
    pipNew.value = false; // 点击后移除"新功能"红点
    persistSetting({ ajaxToolsPipBtnNewHideFlag: true });
  }
  emit('pip');
}
function onCodeNet(): void {
  if (codeNetNew.value) {
    codeNetNew.value = false;
    persistSetting({ ajaxToolsCodeNetBtnNewHideFlag: true });
  }
  emit('codenet');
}

let anchorObserver: MutationObserver | null = null;
onMounted(() => {
  void initLocale();
  // 迷你条拖到另一侧再展开时，宿主只改 container class；按钮图标要跟着回正
  const container = document.querySelector('.ajax-interceptor-container');
  if (container) {
    const sync = () => {
      anchor.value = container.classList.contains('is-left-anchor') ? 'left' : 'right';
    };
    sync();
    anchorObserver = new MutationObserver(sync);
    anchorObserver.observe(container, { attributes: true, attributeFilter: ['class'] });
  }
  try {
    void browser.storage.local
      .get(['ajaxToolsSkin', 'ajaxToolsPipBtnNewHideFlag', 'ajaxToolsCodeNetBtnNewHideFlag', 'ajaxToolsSwitchOn'])
      .then((raw) => {
        const result = raw as Record<string, unknown>;
        mode.value = (result.ajaxToolsSkin as ThemeMode) ?? 'light';
        emit('theme', mode.value); // 同步初始主题到容器
        pipNew.value = !result.ajaxToolsPipBtnNewHideFlag;
        codeNetNew.value = !result.ajaxToolsCodeNetBtnNewHideFlag;
        interceptionOn.value = result.ajaxToolsSwitchOn !== false;
      })
      .catch(() => undefined);
  } catch {
    // Extension reload may remove storage before the action bar finishes mounting.
  }
  onStorageChanged = (changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes.ajaxToolsSwitchOn) {
      interceptionOn.value = changes.ajaxToolsSwitchOn.newValue !== false;
    }
    // 皮肤可能由主面板 / 设置导入修改，宿主动作条要一起换色
    if (changes.ajaxToolsSkin) {
      const next = changes.ajaxToolsSkin.newValue === 'dark' ? 'dark' : 'light';
      if (next !== mode.value) {
        mode.value = next;
        emit('theme', next);
      }
    }
  };
  try {
    browser.storage.onChanged.addListener(onStorageChanged);
  } catch {
    // The existing action bar becomes inert until the host page is reloaded.
  }
});

onBeforeUnmount(() => {
  if (onStorageChanged) {
    try {
      browser.storage?.onChanged?.removeListener(onStorageChanged);
    } catch {
      // The extension context may already be invalid.
    }
  }
  anchorObserver?.disconnect();
});
</script>
