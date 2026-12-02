<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';

/**
 * 轻量代码编辑器：高亮层（pre）+ 透明文本域（textarea）叠在一起。
 *
 * 为什么不用 Monaco：侧栏里每条规则都有一个编辑框，Monaco 多实例在扩展页会死锁主线程
 * （MonacoEditor.vue 里有记录）；CodeMirror 要额外多 6 个依赖，和已有的 Monaco 打包体积重叠。
 * 这里的实现零依赖、实例随便开，代价是只做着色 + 自动缩进，不做补全 / 折叠。
 * 需要重型编辑时点 ✎ 打开 Monaco 弹窗。
 */
const props = withDefaults(defineProps<{
  modelValue?: string;
  placeholder?: string;
  readonly?: boolean;
  /** json 走着色；text 原样显示 */
  language?: 'json' | 'text';
  height?: number;
  /** 右上角是否显示「格式化」按钮（只有 json 才有意义） */
  formatable?: boolean;
}>(), {
  modelValue: '',
  language: 'json',
  height: 112,
  formatable: false,
});

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'blur'): void;
  (e: 'format'): void;
}>();

const taRef = ref<HTMLTextAreaElement | null>(null);
const hlRef = ref<HTMLElement | null>(null);
const gutterRef = ref<HTMLElement | null>(null);

const lineCount = computed(() => props.modelValue.split('\n').length);

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 单趟扫描着色：字符串（后跟冒号的算 key）、数字、true/false/null、括号标点 */
const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],])/g;

function highlight(text: string): string {
  if (props.language !== 'json') return escapeHtml(text);
  let out = '';
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    out += escapeHtml(text.slice(last, at));
    if (m[1]) {
      const isKey = Boolean(m[2]);
      out += `<span class="${isKey ? 'at-code-key' : 'at-code-str'}">${escapeHtml(m[1])}</span>`;
      if (m[2]) out += escapeHtml(m[2]);
    } else if (m[3]) {
      out += `<span class="at-code-lit">${m[3]}</span>`;
    } else if (m[4]) {
      out += `<span class="at-code-num">${m[4]}</span>`;
    } else if (m[5]) {
      out += `<span class="at-code-punc">${escapeHtml(m[5])}</span>`;
    }
    last = at + m[0].length;
  }
  out += escapeHtml(text.slice(last));
  // 末尾换行时给个占位，避免最后一行塌掉导致高度跳动
  return `${out}\n`;
}

const highlighted = computed(() => highlight(props.modelValue));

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
  if (gutterRef.value) gutterRef.value.scrollTop = ta.scrollTop;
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
    const next = `${ta.value.slice(0, s)}  ${ta.value.slice(e)}`;
    emitValue(next);
    void nextTick(() => setCaret(s + 2));
    return;
  }
  if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
  const s = ta.selectionStart;
  const before = ta.value.slice(0, s);
  const after = ta.value.slice(ta.selectionEnd);
  const lineStart = before.lastIndexOf('\n') + 1;
  const indent = (/^[ \t]*/.exec(before.slice(lineStart))?.[0]) ?? '';
  const opensBlock = /[[{]\s*$/.test(before);
  // 光标正好在 } ] 前面时不多加一层，避免要手动删缩进
  const extra = opensBlock && !/^\s*[\]}]/.test(after) ? '  ' : '';
  event.preventDefault();
  const insert = `\n${indent}${extra}`;
  emitValue(before + insert + after);
  void nextTick(() => setCaret(s + insert.length));
}

defineExpose({ focus: () => taRef.value?.focus() });
</script>

<template>
  <div class="at-code" :style="{ height: `${height}px` }">
    <div ref="gutterRef" class="at-code-gutter" aria-hidden="true">
      <div v-for="n in lineCount" :key="n">{{ n }}</div>
    </div>
    <div class="at-code-body">
      <pre ref="hlRef" class="at-code-hl" aria-hidden="true"><code v-html="highlighted" /></pre>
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
      />
      <button
        v-if="formatable"
        type="button"
        class="at-code-format"
        title="格式化 JSON（不会自动触发）"
        @mousedown.prevent
        @click="emit('format')"
      >≡ 格式化</button>
    </div>
  </div>
</template>
