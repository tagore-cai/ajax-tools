<script setup lang="ts">
/**
 * 右侧面板顶栏 —— 从 content.ts 的手动 createElement 迁移而来。
 * 只负责渲染与交互，所有会改动宿主 DOM 的动作通过 emit 交给 content script 执行
 * （content script 运行在 ISOLATED world，能操作宿主 DOM；iframe 内的 Vue 不能）。
 */
import { ref, onMounted, onBeforeUnmount } from 'vue';

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'zoom', small: boolean): void;
  (e: 'pip'): void;
  (e: 'theme', mode: ThemeMode): void;
  (e: 'discussions'): void;
  (e: 'codenet'): void;
  (e: 'newtab'): void;
}>();

type ThemeMode = 'light' | 'dark';

const zoomOut = ref(true);
const mode = ref<ThemeMode>('light');
const pipNew = ref(true);
const codeNetNew = ref(true);
/** 全局页面拦截开关：与 main 面板共用 ajaxToolsSwitchOn，storage 变化由 content 自动同步到页面 */
const interceptionOn = ref(true);
let onStorageChanged: ((changes: Record<string, { newValue?: unknown }>, namespace: string) => void) | null = null;

function toggleInterception() {
  interceptionOn.value = !interceptionOn.value;
  void browser.storage.local.set({ ajaxToolsSwitchOn: interceptionOn.value });
}

const zoomIcon = () => (zoomOut.value ? 'c-icon-reduce' : 'c-icon-fullscreen');
const themeIcon = () => (mode.value === 'dark' ? 'c-icon-taiyang' : 'c-icon-heiyemoshi');

function onZoom() {
  zoomOut.value = !zoomOut.value;
  emit('zoom', zoomOut.value);
}
function onTheme() {
  mode.value = mode.value === 'dark' ? 'light' : 'dark';
  emit('theme', mode.value);
}
function onPip() {
  pipNew.value = false; // 点击后移除"新功能"红点
  emit('pip');
}
function onCodeNet() {
  codeNetNew.value = false;
  emit('codenet');
}

onMounted(() => {
  browser.storage.local.get([
    'ajaxToolsSkin',
    'ajaxToolsPipBtnNewHideFlag',
    'ajaxToolsCodeNetBtnNewHideFlag',
    'ajaxToolsSwitchOn',
  ]).then((raw) => {
    const result = raw as Record<string, unknown>;
    mode.value = (result.ajaxToolsSkin as ThemeMode) ?? 'light';
    emit('theme', mode.value); // 同步初始主题到容器
    pipNew.value = !result.ajaxToolsPipBtnNewHideFlag;
    codeNetNew.value = !result.ajaxToolsCodeNetBtnNewHideFlag;
    interceptionOn.value = result.ajaxToolsSwitchOn !== false;
  });
  onStorageChanged = (changes, namespace) => {
    if (namespace !== 'local' || !changes.ajaxToolsSwitchOn) return;
    interceptionOn.value = changes.ajaxToolsSwitchOn.newValue !== false;
  };
  browser.storage.onChanged.addListener(onStorageChanged);
});

onBeforeUnmount(() => {
  if (onStorageChanged) browser.storage.onChanged.removeListener(onStorageChanged);
});
</script>

<template>
  <header class="ajax-interceptor-action-bar">
    <div>
      <i class="c-iconfont c-icon-close ajax-interceptor-icon ajax-interceptor-mr-8"
         title="Close" @click="emit('close')" />
      <span
        class="ajax-interceptor-toggle ajax-interceptor-mr-8"
        :class="{ off: !interceptionOn }"
        :title="interceptionOn ? '关闭全局页面拦截' : '开启全局页面拦截'"
        @click="toggleInterception"
      >拦截 {{ interceptionOn ? 'ON' : 'OFF' }}</span>
      <i class="c-iconfont ajax-interceptor-icon ajax-interceptor-mr-8"
         :class="zoomIcon()" :title="zoomOut ? 'Zoom out' : 'Zoom in'" @click="onZoom" />
      <i class="c-iconfont c-icon-zoomout ajax-interceptor-icon"
         :class="{ 'ajax-interceptor-new': pipNew }"
         title="Picture in picture" @click="onPip" />
    </div>
    <div>
      <i class="c-iconfont ajax-interceptor-icon ajax-interceptor-mr-8"
         :class="themeIcon()" :title="mode === 'dark' ? 'Light' : 'Dark'" @click="onTheme" />
      <i class="c-iconfont c-icon-xiaoxi ajax-interceptor-icon ajax-interceptor-mr-8"
         title="Discussions" @click="emit('discussions')" />
      <i class="c-iconfont c-icon-code ajax-interceptor-icon ajax-interceptor-mr-8"
         :class="{ 'ajax-interceptor-new': codeNetNew }"
         title="Open the Declarative Network Request Configuration page" @click="onCodeNet" />
      <i class="c-iconfont c-icon-codelibrary ajax-interceptor-icon"
         title="Open a new tab" @click="emit('newtab')" />
    </div>
  </header>
</template>
