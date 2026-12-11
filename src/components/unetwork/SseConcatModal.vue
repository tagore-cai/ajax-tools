<template>
  <n-modal
    :show="show"
    preset="card"
    :title="t('sseConcatTitle')"
    style="width:860px;max-width:96vw;"
    :bordered="false"
    @update:show="(value: boolean) => !value && emit('close')"
  >
    <template #header-extra>
      <span class="un-concat-url" :title="url">{{ url }}</span>
    </template>

    <div class="un-concat-toolbar">
      <n-radio-group :value="view" size="small" @update:value="onViewChange">
        <n-radio-button value="text">{{ t('sseConcatText') }}</n-radio-button>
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
      <template v-if="result.path"> · {{ t('sseConcatPath') }}: <code>{{ result.path }}</code></template>
      <template v-if="result.skipped"> · {{ t('sseConcatSkipped') }}: {{ result.skipped }}</template>
    </div>
    <div v-else-if="view === 'text' && result.extracted > 0" class="un-concat-hint un-concat-hint-ok">
      {{ t('sseConcatExtracted') }}: {{ result.extracted }}
      <template v-if="result.path"> · {{ t('sseConcatPath') }}: <code>{{ result.path }}</code></template>
      <template v-if="result.skipped"> · {{ t('sseConcatSkipped') }}: {{ result.skipped }}</template>
    </div>
    <div v-else-if="view === 'text'" class="un-concat-hint">
      {{ t('sseConcatNoDelta') }}
      <template v-if="result.skipped"> · {{ t('sseConcatSkipped') }}: {{ result.skipped }}</template>
    </div>

    <pre class="un-concat-body">{{ result.text || t('sseConcatEmpty') }}</pre>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="emit('close')">{{ t('close') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { t } from '../../utils/i18n';
import AppIcon from '../ui/AppIcon.vue';
import { concatSse, type SseConcatEvent, type SseConcatView } from '../../utils/capture/sseConcat';

const props = defineProps<{
  show: boolean;
  url: string;
  events: SseConcatEvent[];
}>();
const emit = defineEmits<{ close: [] }>();

const view = ref<SseConcatView>('text');
const copied = ref(false);
const eventCount = computed(() => props.events.length);
const result = computed(() => concatSse(props.events, view.value));

watch(() => props.show, (show) => {
  if (show) { copied.value = false; view.value = 'text'; }
});

function onViewChange(value: SseConcatView): void {
  view.value = value;
  copied.value = false;
}

async function copy(): Promise<void> {
  if (!result.value.text) return;
  try {
    await navigator.clipboard.writeText(result.value.text);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1800);
  } catch {
    copied.value = false;
  }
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
.un-concat-spacer { flex: 1; }
.un-concat-hint {
  margin-bottom: 8px;
  color: var(--at-amber);
  font-size: 11.5px;
}
.un-concat-hint-ok { color: var(--at-green); }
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
