<template>
  <div class="at-code" :class="'at-code-lang-' + language" :style="{ height: height + 'px' }">
    <div ref="gutterRef" class="at-code-gutter" aria-hidden="true">
      <div v-for="n in lineCount" :key="n">{{ n }}</div>
    </div>
    <div class="at-code-body">
      <pre ref="hlRef" class="at-code-hl" aria-hidden="true"><code v-html="highlighted"></code></pre>
      <textarea
        ref="taRef"
        class="at-code-input"
        :value="modelValue"
        :readonly="readonly"
        :placeholder="placeholder"
        spellcheck="false"
        wrap="off"
        autocomplete="off"
        autocapitalize="off"
        @input="onInput"
        @scroll="syncScroll"
        @keydown="onKeydown"
        @blur="emit('blur')"
      ></textarea>
      <div v-if="!readonly && (examples.length > 0 || formatable || expandable)" class="at-code-actions">
        <button
          v-if="expandable"
          type="button"
          class="at-code-format at-code-expand"
          :title="t('expandEditor')"
          :aria-label="t('expandEditor')"
          @mousedown.prevent
          @click="emit('expand')"
        >
          <AppIcon name="maximize" :size="12" />
        </button>
        <n-dropdown
          v-if="examples.length > 0"
          trigger="click"
          placement="bottom-end"
          :options="templateOptions"
          @select="onTemplateSelect"
        >
          <button type="button" class="at-code-format" :title="t('examples')">▤ {{ t('examples') }}</button>
        </n-dropdown>
        <button
          v-if="formatable"
          type="button"
          class="at-code-format"
          :title="formatLabel || t('formatDoc')"
          @mousedown.prevent
          @click="emit('format')"
        >
          ≡ {{ formatLabel || t('formatDoc') }}
        </button>
      </div>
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
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { t } from '../../../utils/i18n';
import type { ExampleItem } from '../../../types';
import AppIcon from '../../../components/ui/AppIcon.vue';

/**
 * 轻量代码编辑器：高亮层（pre）+ 透明文本域（textarea）叠在一起。
 *
 * 为什么不用 Monaco：侧栏里每条规则都有一个编辑框，Monaco 多实例在扩展页会死锁主线程
 * （MonacoEditor.vue 里有记录）；CodeMirror 要额外多 6 个依赖，和已有的 Monaco 打包体积重叠。
 * 这里的实现零依赖、实例随便开，代价是只做着色 + 自动缩进，不做补全 / 折叠。
 * 需要重型编辑时点 ✎ 打开 Monaco 弹窗。
 *
 * 2026-12：按响应体类型提供不同着色（JSON / JS / SSE / WS / 标记文本），
 * 让「文本规则」在列表里也能一眼看出格式差异。
 */
export type EditorLanguage = 'json' | 'javascript' | 'sse' | 'websocket' | 'text' | 'html' | 'xml' | 'css' | 'markdown';

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    placeholder?: string;
    readonly?: boolean;
    /** 按类型着色；text 原样显示 */
    language?: EditorLanguage;
    height?: number;
    /** 右上角是否显示格式化按钮（json/sse/ws 才有意义） */
    formatable?: boolean;
    /** 格式化按钮文案（按类型显示「美化 JSON / 规范帧」） */
    formatLabel?: string;
    /** 可插入的模板；SSE / WS 编辑器各用自己的一组 */
    examples?: ExampleItem[];
    /** 是否显示「放大编辑」入口 */
    expandable?: boolean;
  }>(),
  {
    modelValue: '',
    language: 'json',
    height: 112,
    formatable: false,
    formatLabel: '',
    examples: () => [],
    expandable: false,
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'blur'): void;
  (e: 'format'): void;
  (e: 'expand'): void;
}>();

const taRef = ref<HTMLTextAreaElement | null>(null);
const hlRef = ref<HTMLElement | null>(null);
const gutterRef = ref<HTMLElement | null>(null);
const confirmOpen = ref(false);
const pendingExample = ref<ExampleItem | null>(null);

const lineCount = computed(() => props.modelValue.split('\n').length);
const templateOptions = computed(() =>
  props.examples.map((example, index) => ({
    label: example.egTitle || `${t('examples')} ${index + 1}`,
    key: String(index),
  })),
);

function applyExample(example: ExampleItem): void {
  emitValue(example.egText);
  void nextTick(() => taRef.value?.focus());
}

function onTemplateSelect(key: string): void {
  const example = props.examples[Number(key)];
  if (!example || props.readonly) return;
  if (props.modelValue.trim()) {
    pendingExample.value = example;
    confirmOpen.value = true;
    return;
  }
  applyExample(example);
}

function onConfirmVisible(show: boolean): void {
  confirmOpen.value = show;
  if (!show) {
    pendingExample.value = null;
  }
}

function applyPendingExample(): void {
  if (!pendingExample.value) return;
  const example = pendingExample.value;
  pendingExample.value = null;
  confirmOpen.value = false;
  applyExample(example);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const JSON_TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])/g;
const JS_TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60)|\b(true|false|null|undefined|return|function|const|let|var|if|else|for|while|switch|case|break|continue|new|typeof|instanceof|this|class|extends|async|await|throw|try|catch)\b|(-?\d+(?:\.\d+)?)/g;
const HTML_TOKEN = /(<!--[\s\S]*?-->)|(<\/?)([\w:-]+)([^>]*?)(\/?>)/g;

function span(cls: string, text: string): string {
  return '<span class="' + cls + '">' + escapeHtml(text) + '</span>';
}

function highlightJson(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(JSON_TOKEN)) {
    const at = m.index ?? 0;
    out += escapeHtml(text.slice(last, at));
    if (m[1]) {
      out += span(m[2] ? 'at-code-key' : 'at-code-str', m[1]);
      if (m[2]) {
        out += escapeHtml(m[2]);
      }
    } else if (m[3]) {
      out += span('at-code-lit', m[3]);
    } else if (m[4]) {
      out += span('at-code-num', m[4]);
    } else if (m[5]) {
      out += span('at-code-punc', m[5]);
    }
    last = at + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

function highlightJs(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(JS_TOKEN)) {
    const at = m.index ?? 0;
    out += escapeHtml(text.slice(last, at));
    if (m[1]) {
      out += span('at-code-com', m[1]);
    } else if (m[2]) {
      out += span('at-code-str', m[2]);
    } else if (m[3]) {
      out += span('at-code-lit', m[3]);
    } else if (m[4]) {
      out += span('at-code-num', m[4]);
    }
    last = at + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

function highlightMarkup(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(HTML_TOKEN)) {
    const at = m.index ?? 0;
    out += escapeHtml(text.slice(last, at));
    if (m[1]) {
      out += span('at-code-com', m[1]);
    } else {
      out += span('at-code-punc', m[2] ?? '');
      out += span('at-code-key', m[3] ?? '');
      const attrs = (m[4] ?? '').replace(
        /([\w:-]+)(=)("[^"]*"|'[^']*')?/g,
        (_all, name, eq, val) =>
          '<span class="at-code-attr">' +
          escapeHtml(String(name)) +
          '</span>' +
          escapeHtml(String(eq)) +
          (val ? span('at-code-str', String(val)) : ''),
      );
      out += attrs;
      out += span('at-code-punc', m[5] ?? '');
    }
    last = at + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

function highlightStream(text: string, kind: 'sse' | 'websocket'): string {
  return text
    .split('\n')
    .map((line) => {
      if (kind === 'sse') {
        const m = /^(event|id|retry|data|:)(.*)$/.exec(line);
        if (m) return span('at-code-key', m[1]) + span('at-code-str', m[2] ?? '');
        return escapeHtml(line);
      }
      const m = /^([<>])(.*)$/.exec(line);
      if (m) return span(m[1] === '>' ? 'at-code-ws-send' : 'at-code-ws-recv', m[1]) + escapeHtml(m[2] ?? '');
      return escapeHtml(line);
    })
    .join('\n');
}

function highlightMarkdown(text: string): string {
  return text
    .replace(/^(#{1,6}\s+.*)$/gm, (all) => span('at-code-key', all))
    .replace(/\*\*([^*]+)\*\*/g, (_all, val) => '<span class="at-code-lit">**' + escapeHtml(String(val)) + '**</span>')
    .replace(
      /\x60([^\x60]+)\x60/g,
      (_all, val) => '<span class="at-code-str">\x60' + escapeHtml(String(val)) + '\x60</span>',
    );
}

function highlight(text: string): string {
  switch (props.language) {
    case 'json':
      return highlightJson(text);
    case 'javascript':
      return highlightJs(text);
    case 'sse':
      return highlightStream(text, 'sse');
    case 'websocket':
      return highlightStream(text, 'websocket');
    case 'html':
    case 'xml':
      return highlightMarkup(text);
    case 'markdown':
      return highlightMarkdown(text);
    case 'css':
      return text.replace(
        /(\/\*[\s\S]*?\*\/)|([.#]?[\w-]+)(?=\s*\{)|([\w-]+)(?=\s*:)/g,
        (_all, comment, selector, prop) =>
          comment
            ? span('at-code-com', comment)
            : selector
              ? span('at-code-key', selector)
              : span('at-code-attr', prop),
      );
    default:
      return escapeHtml(text);
  }
}

const highlighted = computed(() => highlight(props.modelValue) + '\n');

function emitValue(next: string): void {
  emit('update:modelValue', next);
}

function onInput(event: Event): void {
  emitValue((event.target as HTMLTextAreaElement).value);
}

/** 文本域与高亮层 / 行号列滚动同步（高亮层自身 overflow:hidden，靠 scrollTop 跟随） */
function syncScroll(): void {
  const ta = taRef.value;
  if (!ta) return;
  if (hlRef.value) {
    hlRef.value.scrollTop = ta.scrollTop;
    hlRef.value.scrollLeft = ta.scrollLeft;
  }
  if (gutterRef.value) {
    gutterRef.value.scrollTop = ta.scrollTop;
  }
}

function setCaret(pos: number): void {
  const ta = taRef.value;
  if (!ta) return;
  ta.selectionStart = pos;
  ta.selectionEnd = pos;
}

/** Enter 自动缩进（遇到 { [ 再加一层），Tab 插入两空格 */
function onKeydown(event: KeyboardEvent): void {
  const ta = event.target as HTMLTextAreaElement;
  if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    const next = ta.value.slice(0, s) + '  ' + ta.value.slice(e);
    emitValue(next);
    void nextTick(() => setCaret(s + 2));
    return;
  }
  if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
  const s = ta.selectionStart;
  const before = ta.value.slice(0, s);
  const after = ta.value.slice(ta.selectionEnd);
  const lineStart = before.lastIndexOf('\n') + 1;
  const indent = /^[ \t]*/.exec(before.slice(lineStart))?.[0] ?? '';
  const opensBlock = /[[{]\s*$/.test(before);
  // 光标正好在 } ] 前面时不多加一层，避免要手动删缩进
  const extra = opensBlock && !/^\s*[\]}]/.test(after) ? '  ' : '';
  event.preventDefault();
  const insert = '\n' + indent + extra;
  emitValue(before + insert + after);
  void nextTick(() => setCaret(s + insert.length));
}

defineExpose({ focus: () => taRef.value?.focus() });
</script>
