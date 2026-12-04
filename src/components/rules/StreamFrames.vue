<template>
  <div v-if="frames.length" class="at-frames">
    <div class="at-frames-head">
      <span class="at-frames-count">{{ frames.length }} {{ t('framesCount') }}</span>
      <span class="at-frames-hint">{{ kind === 'sse' ? t('typeHintSse') : t('typeHintWs') }}</span>
    </div>
    <div v-for="(frame, i) in shown" :key="i" class="at-frame" :class="frame.direction ? 'dir-' + frame.direction : ''">
      <span class="at-frame-label">{{ labelOf(frame) }}</span>
      <code class="at-frame-body" :title="frame.body">{{ firstLine(frame.body) || '—' }}</code>
    </div>
    <div v-if="rest" class="at-frame-more">+{{ rest }} {{ t('frameMore') }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { parseStreamFrames } from '../../utils/rules/textKind';
import { t } from '../../utils/i18n';

/**
 * SSE / WS 帧预览：最多展示 6 条，其余折叠成 +N 帧。
 * 只读；真正的编辑仍在内联编辑器 / 大编辑器里。
 */
const props = withDefaults(defineProps<{
  text: string;
  kind: 'sse' | 'websocket';
  limit?: number;
}>(), { limit: 6 });

const frames = computed(() => parseStreamFrames(props.text, props.kind));
const shown = computed(() => frames.value.slice(0, props.limit));
const rest = computed(() => Math.max(0, frames.value.length - props.limit));

function labelOf(frame: { label: string; direction?: 'send' | 'recv' }): string {
  if (props.kind === 'websocket') return frame.direction === 'send' ? '↑ ' + t('send') : '↓ ' + t('recv');
  return frame.label;
}

function firstLine(body: string): string {
  const line = body.split('\n').find((item) => item.trim()) ?? '';
  return line.length > 120 ? line.slice(0, 120) + '…' : line;
}
</script>
<style scoped lang="scss">
.at-frames {
  display: none;
}
</style>
