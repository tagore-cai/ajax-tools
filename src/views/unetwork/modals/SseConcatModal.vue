<template>
  <n-modal
    :show="show"
    preset="card"
    :title="t('sseConcatTitle')"
    style="width: 860px; max-width: 96vw"
    :bordered="false"
    @update:show="(value: boolean) => !value && emit('close')"
  >
    <template #header-extra>
      <span class="un-concat-url" :title="url">{{ url }}</span>
    </template>

    <div class="un-concat-toolbar">
      <n-radio-group :value="view" size="small" @update:value="onViewChange">
        <n-radio-button value="text">{{ t('sseConcatText') }}</n-radio-button>
        <n-radio-button value="final">{{ t('sseConcatFinal') }}</n-radio-button>
        <n-radio-button value="raw">{{ t('sseConcatRaw') }}</n-radio-button>
        <n-radio-button value="frames">{{ t('sseConcatFrames') }}</n-radio-button>
      </n-radio-group>
      <span class="un-concat-meta">{{ eventCount }} {{ t('events') }} · {{ result.text.length }} {{ t('chars') }}</span>
      <span class="un-concat-spacer"></span>
      <n-button size="small" :disabled="!result.text" @click="copy">
        <template #icon><AppIcon name="copy" :size="14" /></template>
        {{ copied ? t('copied') : t('copy') }}
      </n-button>
    </div>

    <div v-if="view === 'text' && result.cumulative" class="un-concat-hint un-concat-hint-ok">
      {{ t('sseConcatCumulative') }}
      <template v-if="result.path">
        · {{ t('sseConcatPath') }}: <code>{{ result.path }}</code></template
      >
      <template v-if="result.skipped"> · {{ t('sseConcatSkipped') }}: {{ result.skipped }}</template>
    </div>
    <div v-else-if="view === 'text' && result.extracted > 0" class="un-concat-hint un-concat-hint-ok">
      {{ t('sseConcatExtracted') }}: {{ result.extracted }}
      <template v-if="result.path">
        · {{ t('sseConcatPath') }}: <code>{{ result.path }}</code></template
      >
      <template v-if="result.skipped"> · {{ t('sseConcatSkipped') }}: {{ result.skipped }}</template>
    </div>
    <div v-else-if="view === 'text'" class="un-concat-hint">
      {{ t('sseConcatNoDelta') }}
      <template v-if="result.skipped"> · {{ t('sseConcatSkipped') }}: {{ result.skipped }}</template>
    </div>

    <!-- final 视图：完整帧（保留原始 JSON 结构）为主体，换行/制表符以字面 \n \t 可见 -->
    <template v-if="view === 'final' && result.fullFrame">
      <div class="un-concat-hint un-concat-hint-ok">
        {{ t('sseConcatFullFrameTip') }}
        <template v-if="result.path">
          · {{ t('sseConcatPath') }}: <code>{{ result.path }}</code></template
        >
      </div>
      <div class="un-concat-section">
        <span class="un-concat-section-title">{{ t('sseConcatFullFrame') }}</span>
        <span class="un-concat-meta">{{ result.fullFrame.length }} {{ t('chars') }}</span>
        <span class="un-concat-spacer"></span>
        <n-button size="tiny" :disabled="!result.fullFrame" @click="copyFullFrame">
          <template #icon><AppIcon name="copy" :size="12" /></template>
          {{ copiedFull ? t('copied') : t('copy') }}
        </n-button>
      </div>
      <pre class="un-concat-body un-concat-body-raw">{{ result.fullFrame }}</pre>
    </template>

    <pre v-else class="un-concat-body">{{ result.text || t('sseConcatEmpty') }}</pre>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="emit('close')">{{ t('close') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { t } from '../../../utils/i18n';
import AppIcon from '../../../components/ui/AppIcon.vue';
import { concatSse, type SseConcatEvent, type SseConcatView } from '../../../utils/capture/sseConcat';

const props = defineProps<{
  show: boolean;
  url: string;
  events: SseConcatEvent[];
}>();
const emit = defineEmits<{ close: [] }>();

const view = ref<SseConcatView>('text');
const copied = ref(false);
const copiedFull = ref(false);
const eventCount = computed(() => props.events.length);
const result = computed(() => concatSse(props.events, view.value));

watch(
  () => props.show,
  (show) => {
    if (show) {
      copied.value = false;
      copiedFull.value = false;
      view.value = 'text';
    }
  },
);

function onViewChange(value: SseConcatView): void {
  view.value = value;
  copied.value = false;
  copiedFull.value = false;
}

/**
 * DevTools 面板里 navigator.clipboard 常因文档未聚焦而 reject，
 * 失败后退回 execCommand + 临时 textarea，保证复制按钮始终可用。
 */
async function writeClipboard(text: string, flag: { value: boolean }): Promise<void> {
  if (!text) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    ok = legacyCopy(text);
  }
  if (!ok) {
    flag.value = false;
    return;
  }
  flag.value = true;
  setTimeout(() => {
    flag.value = false;
  }, 1800);
}

function legacyCopy(text: string): boolean {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  const selection = document.getSelection();
  const previousRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  try {
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
    if (previousRange && selection) {
      selection.removeAllRanges();
      selection.addRange(previousRange);
    }
  }
}

function copy(): Promise<void> {
  return writeClipboard(result.value.text, copied);
}

function copyFullFrame(): Promise<void> {
  return writeClipboard(result.value.fullFrame ?? '', copiedFull);
}
</script>

<style scoped lang="scss">
.un-concat-url {
  max-width: 460px;
  overflow: hidden;
  color: var(--at-muted);
  font-family: var(--at-mono);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.un-concat-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.un-concat-meta {
  color: var(--at-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.un-concat-spacer {
  flex: 1;
}
.un-concat-hint {
  margin-bottom: 8px;
  color: var(--at-amber);
  font-size: 11.5px;
}
.un-concat-hint-ok {
  color: var(--at-green);
}
.un-concat-section {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0 6px;
}
.un-concat-section-title {
  color: var(--at-text);
  font-size: 12px;
  font-weight: 500;
}
.un-concat-body-raw {
  max-height: 30vh;
  min-height: 90px;
}
.un-concat-body {
  max-height: 58vh;
  min-height: 180px;
  margin: 0;
  padding: 10px 12px;
  overflow: auto;
  border: 1px solid var(--at-border);
  border-radius: var(--at-radius);
  background: var(--at-surface-2);
  color: var(--at-text);
  font-family: var(--at-mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
