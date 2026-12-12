<template>
  <div class="ajax-tools-monaco-editor-container">
    <header class="ajax-tools-monaco-editor-header">
      <div class="at-editor-left">
        <slot name="left" />
        <n-select
          v-if="languageSelectOptions.length > 0"
          v-model:value="currentLang"
          size="small"
          class="ajax-tools-monaco-language-select"
          :options="languageSelectOptions.map((l) => ({ label: l, value: l }))"
          @update:value="changeLanguage"
        />
      </div>
      <div class="at-editor-right">
        <slot name="right" />
        <n-dropdown
          v-if="examples.length > 1"
          trigger="click"
          placement="bottom-end"
          :options="examples.map((eg, i) => ({ label: eg.egTitle || `${t('examples')} ${i + 1}`, key: String(i) }))"
          @select="(key: string) => requestExample(examples[Number(key)])"
        >
          <button type="button" class="at-editor-btn" :title="t('examples')">
            <AppIcon name="book" :size="13" />
            <span class="at-editor-btn-label">{{ t('examples') }}</span>
            <AppIcon name="chevron-down" :size="11" />
          </button>
        </n-dropdown>
        <button
          v-else-if="examples.length === 1"
          type="button"
          class="at-editor-btn"
          :title="t('examples')"
          @click="requestExample(examples[0])"
        >
          <AppIcon name="book" :size="13" />
          <span class="at-editor-btn-label">{{ t('examples') }}</span>
        </button>
        <button v-if="showFormat" type="button" class="at-editor-btn" :title="t('formatDoc')" @click="formatDocument">
          <AppIcon name="format" :size="13" />
          <span class="at-editor-btn-label">{{ t('formatDoc') }}</span>
        </button>
        <slot name="right-most" />
      </div>
    </header>
    <n-modal
      :show="confirmOpen"
      preset="card"
      :title="t('templateReplaceTitle')"
      style="width: 420px; max-width: calc(100vw - 32px)"
      :bordered="false"
      @update:show="onConfirmVisible"
    >
      <p class="at-code-template-confirm">{{ t('templateReplaceMessage') }}</p>
      <template #footer>
        <div class="ajax-tools-modal-footer">
          <n-button size="small" @click="onConfirmVisible(false)">{{ t('cancel') }}</n-button>
          <n-button size="small" type="primary" @click="applyPendingExample">{{ t('templateInsert') }}</n-button>
        </div>
      </template>
    </n-modal>
    <!-- 高度放在外层 wrapper：monaco.editor.create 会改写传入容器节点的 style，
         直接把 height 绑在 containerRef 上会被它冲掉（编辑器塌成 5px）。容器自身用 CSS 类撑满。 -->
    <div
      class="ajax-tools-monaco-editor-wrap"
      :class="{ 'is-fill': fill }"
      :style="fill ? undefined : { height: editorHeight as any, minHeight: 100 }"
    >
      <div ref="containerRef" class="ajax-tools-monaco-editor-host"></div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import * as monaco from 'monaco-editor/editor/editor.api';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import 'monaco-editor/language/typescript/monaco.contribution';
import 'monaco-editor/language/json/monaco.contribution';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js';
import 'monaco-editor/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/editor/contrib/format/browser/formatActions.js';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js';
import 'monaco-editor/editor/contrib/tokenization/browser/tokenization.js';
import 'monaco-editor/editor/contrib/comment/browser/comment.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import type { ExampleItem } from '../../types';
import { isDark } from '../../utils/ui/skin';
import { initLocale, t } from '../../utils/i18n';
import AppIcon from '../ui/AppIcon.vue';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    switch (label) {
      case 'json':
        return new JsonWorker();
      case 'typescript':
      case 'javascript':
        return new TsWorker();
      default:
        return new EditorWorker();
    }
  },
};

const props = withDefaults(
  defineProps<{
    language?: string;
    languageSelectOptions?: string[];
    editorHeight?: number | string;
    /** 撑满父容器剩余高度（父容器需为 flex 列）；适合整页编辑器，头部固定、内容区滚动 */
    fill?: boolean;
    /** 是否显示工具栏里的原生格式化按钮；调用方已有自己的格式化动作时可关闭 */
    showFormat?: boolean;
    text?: string;
    examples?: ExampleItem[];
    theme?: string;
    headerLeftNode?: string;
  }>(),
  {
    language: 'json',
    languageSelectOptions: () => ['json', 'javascript'],
    showFormat: true,
    text: '',
    examples: () => [],
    theme: 'vs',
  },
);

const emit = defineEmits<{
  (e: 'didChangeContent', value: string): void;
  (e: 'save'): void;
  (e: 'update:language', value: string): void;
}>();

const containerRef = ref<HTMLElement | null>(null);
// 关键：Monaco 实例必须用 shallowRef 而非 ref —— ref 会深度 Proxy 它庞大的内部对象树，
// 导致切 tab / setModelLanguage 时主线程死锁；shallowRef 只代理 .value 这一层，实例本身保持原样。
const editor = shallowRef<monaco.editor.IStandaloneCodeEditor | null>(null);
const currentLang = ref(props.language);
const confirmOpen = ref(false);
const pendingExample = ref<ExampleItem | null>(null);
let changeHandler: monaco.IDisposable | null = null;

/**
 * 把业务类型映射为 Monaco 支持的 language id。
 * 注意：下拉框显示的是**业务类型**（sse / websocket / binary ...），只有设置 model 语言时才用这里的映射，
 * 否则下拉会把内部 id（plaintext）显示给用户，类型信息就丢了。
 */
function monacoLang(type: string): string {
  if (['text/plain', 'textplain', 'text', 'sse', 'websocket', 'ws', 'binary', 'blob', 'image'].includes(type)) {
    return 'plaintext';
  }
  return type;
}

/**
 * 不用 automaticLayout / ResizeObserver：
 * Monaco 的自动布局与 n-tabs 切换互相触发会导致主线程死锁。
 * 改为手动 layout —— 由父组件在 tab 切换时调用，另在窗口 resize 时节流调用一次。
 */
function layoutEditor() {
  const el = containerRef.value;
  const inst = editor.value;
  if (!el || !inst) return;
  if (el.clientWidth === 0 || el.clientHeight === 0) return;
  inst.layout();
}
let windowResizeTimer: ReturnType<typeof setTimeout> | null = null;
function onWindowResize() {
  if (windowResizeTimer) {
    clearTimeout(windowResizeTimer);
  }
  windowResizeTimer = setTimeout(layoutEditor, 150);
}

/** Monaco 主题跟随皮肤：调用方传 'vs' 时深色下自动切 vs-dark */
const effectiveTheme = computed(() => (props.theme === 'vs' && isDark.value ? 'vs-dark' : props.theme));

onMounted(() => {
  void initLocale();
  if (!containerRef.value) return;
  monaco.editor.setTheme(effectiveTheme.value);
  const inst = monaco.editor.create(containerRef.value, {
    value: props.text || '',
    language: monacoLang(currentLang.value),
    theme: effectiveTheme.value,
    scrollBeyondLastLine: false,
    tabSize: 2,
    automaticLayout: false,
    // 弹窗里的编辑器只有 500px 高，minimap 只会增加噪音与渲染开销
    minimap: { enabled: false },
  });
  inst.addAction({
    id: 'save',
    label: 'Save',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
    contextMenuGroupId: 'navigation',
    contextMenuOrder: 1.5,
    run: () => emit('save'),
  });
  editor.value = inst;
  if (new URLSearchParams(location.search).has('e2e')) {
    (window as unknown as { __ajaxToolsMonaco?: monaco.editor.IStandaloneCodeEditor }).__ajaxToolsMonaco = inst;
  }
  changeHandler = inst.onDidChangeModelContent(() => {
    emit('didChangeContent', inst.getValue());
  });
  window.addEventListener('resize', onWindowResize);
  requestAnimationFrame(layoutEditor);
  // 不在挂载时自动 formatDocument：避免 JsonWorker 在切 tab 时与文本更新竞争
});

onBeforeUnmount(() => {
  if (windowResizeTimer) {
    clearTimeout(windowResizeTimer);
  }
  window.removeEventListener('resize', onWindowResize);
  changeHandler?.dispose();
  editor.value?.dispose();
  // 置空避免卸载后 setTimeout 等异步回调仍持有已 dispose 的实例
  editor.value = null;
});

watch(
  () => props.text,
  (val) => {
    const text = val || '';
    // 延迟到宏任务更新 Monaco：避免在 Vue 响应式更新中嵌套 Monaco 变更导致死锁
    setTimeout(() => {
      const model = editor.value?.getModel();
      if (model && model.getValue() !== text) {
        model.setValue(text);
      }
    }, 0);
  },
);
// 外部切换语言（单编辑器多 tab 场景）时同步 model 语言
watch(
  () => props.language,
  (lang) => {
    if (lang && lang !== currentLang.value) {
      currentLang.value = lang;
      const model = editor.value?.getModel();
      if (model) {
        monaco.editor.setModelLanguage(model, monacoLang(lang));
      }
    }
  },
);

watch(effectiveTheme, (theme) => {
  monaco.editor.setTheme(theme);
});

function formatDocument() {
  editor.value?.getAction('editor.action.formatDocument')?.run();
}
function changeLanguage(lang: string) {
  currentLang.value = lang;
  const model = editor.value?.getModel();
  if (model) {
    monaco.editor.setModelLanguage(model, monacoLang(lang));
  }
  emit('update:language', lang);
}
function applyExample(eg: ExampleItem) {
  if (eg.egType) {
    changeLanguage(eg.egType);
  }
  editor.value?.getModel()?.setValue(eg.egText);
}
function requestExample(eg: ExampleItem) {
  if (!editor.value) return;
  if (editor.value.getValue().trim()) {
    pendingExample.value = eg;
    confirmOpen.value = true;
    return;
  }
  applyExample(eg);
}
function onConfirmVisible(show: boolean) {
  confirmOpen.value = show;
  if (!show) {
    pendingExample.value = null;
  }
}
function applyPendingExample() {
  if (!pendingExample.value) return;
  const example = pendingExample.value;
  pendingExample.value = null;
  confirmOpen.value = false;
  applyExample(example);
}
function getValue(): string {
  return editor.value?.getValue() ?? '';
}
function getLanguageId(): string {
  return editor.value?.getModel()?.getLanguageId() ?? '';
}

defineExpose({ getValue, getLanguageId, formatDocument, layout: layoutEditor });
</script>
