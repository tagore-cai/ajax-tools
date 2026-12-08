<template>
  <div class="un-stream-panel">
    <div class="un-stream-hint">{{ t('captureHint') }}</div>
    <div v-if="!filteredGroups.length" class="un-stream-empty">
      <AppIcon name="activity" :size="18" />
      <div>{{ t('noFrames') }}</div>
    </div>
    <template v-else>
      <div class="un-stream-meta">{{ t('connections') }}: {{ filteredGroups.length }} · {{ t('frames') }}: {{ frameCount }}</div>
      <n-collapse v-model:expanded-names="expandedNames">
        <n-collapse-item v-for="group in filteredGroups" :key="group.id" :name="group.id">
          <template #header>
            <div class="un-group-header">
              <span class="un-group-status" :class="{ closed: group.closed }"></span>
              <span class="un-group-url" :title="group.url">{{ group.url }}</span>
              <span class="un-group-badge">↑{{ group.sent }} ↓{{ group.received }}</span>
              <span v-if="group.mock" class="un-group-mock" :title="t('mockTagTip')">MOCK</span>
              <span class="ajax-tools-devtools-text-btn un-group-add" :title="t('addToIntercept')"
                    @click.stop="emit('add', group)"
              >
                <AppIcon name="plus" :size="14" />
              </span>
            </div>
          </template>
          <div v-if="group.mock" class="un-mock-send" @click.stop>
            <n-input v-model:value="mockInput[group.id]" size="small" :placeholder="t('mockFramePlaceholder')"
                     @keyup.enter="driveMock(group, 'send')"
            />
            <n-button size="small" type="primary" @click="driveMock(group, 'send')">↑ {{ t('mockSend') }}</n-button>
            <n-button size="small" @click="driveMock(group, 'push')">↓ {{ t('mockPush') }}</n-button>
          </div>
          <div v-if="mockTip[group.id]" class="un-mock-tip">{{ mockTip[group.id] }}</div>
          <n-virtual-list v-if="group.frames.length" :items="group.frames" :item-size="72" style="height:360px;max-width:100%;">
            <template #default="{ item }">
              <div class="un-frame" :class="['un-frame-' + item.direction]" style="padding:6px 8px;">
                <span class="un-frame-dir">{{ item.direction === 'send' ? '↑ ' + t('send') : item.direction === 'recv' ? '↓ ' + t('recv') : item.direction }}</span>
                <pre class="un-frame-body un-frame-body-virtual">{{ item.isBase64 ? '[' + t('binary') + ' base64] ' + item.body : item.body }}</pre>
              </div>
            </template>
          </n-virtual-list>
        </n-collapse-item>
      </n-collapse>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { WsGroup } from './useCapture';
import AppIcon from '../ui/AppIcon.vue';
import { t } from '../../utils/i18n';
import { strToRegExp } from '../../utils/rules/match';

const props = defineProps<{
  groups: WsGroup[];
  filterKey: string;
  filterDomain: string | null;
  filterType: string | null;
}>();

const expandedNames = ref<string[]>([]);
const mockInput = ref<Record<string, string>>({});
const mockTip = ref<Record<string, string>>({});
const tipTimers = new Map<string, ReturnType<typeof setTimeout>>();
const emit = defineEmits<{ add: [group: WsGroup] }>();

watch(() => props.groups.map((group) => group.id), (ids, previousIds = []) => {
  const currentIds = new Set(ids);
  const previous = new Set(previousIds);
  const added = previousIds.length ? ids.filter((id) => !previous.has(id)) : ids.slice(0, 1);
  expandedNames.value = [...new Set([...expandedNames.value.filter((id) => currentIds.has(id)), ...added])];
  for (const id of Object.keys(mockInput.value)) if (!currentIds.has(id)) delete mockInput.value[id];
  for (const id of Object.keys(mockTip.value)) if (!currentIds.has(id)) {
    delete mockTip.value[id];
    clearTimeout(tipTimers.get(id));
    tipTimers.delete(id);
  }
}, { immediate: true });

function matchesUrl(url: string): boolean {
  if (props.filterKey && !url.match(strToRegExp(props.filterKey))) return false;
  if (props.filterDomain) {
    try { if (new URL(url).hostname !== props.filterDomain) return false; } catch { return false; }
  }
  return true;
}

const filteredGroups = computed(() => {
  if (props.filterType && props.filterType !== 'websocket') return [];
  return props.groups
    .filter((group) => matchesUrl(group.url))
    .map((group) => ({ ...group, frames: group.frames.filter((frame) => matchesUrl(frame.url)) }))
    .filter((group) => group.frames.length || (props.filterKey === '' && !props.filterDomain));
});
const frameCount = computed(() => filteredGroups.value.reduce((count, group) => count + group.frames.length, 0));

function setMockTip(id: string, message: string): void {
  mockTip.value[id] = message;
  clearTimeout(tipTimers.get(id));
  tipTimers.set(id, setTimeout(() => {
    delete mockTip.value[id];
    tipTimers.delete(id);
  }, 2500));
}

function driveMock(group: WsGroup, mode: 'send' | 'push'): void {
  const data = (mockInput.value[group.id] ?? '').trim();
  if (!data) { setMockTip(group.id, t('mockNeedPayload')); return; }
  const evalInPage = (browser.devtools as unknown as {
    inspectedWindow?: { eval?: (code: string, callback: (result: unknown, error?: unknown) => void) => void };
  })?.inspectedWindow?.eval;
  if (!evalInPage) { setMockTip(group.id, t('mockUnavailable')); return; }
  const code = `(() => {
    const bridge = window.__ajaxToolsMockWs;
    if (!bridge) return 'NO_BRIDGE';
    return bridge.${mode}(${JSON.stringify(group.id)}, ${JSON.stringify(data)}) ? 'OK' : 'NOT_MOCK';
  })()`;
  evalInPage(code, (result, error) => {
    if (error) { setMockTip(group.id, t('mockExecFailed') + String((error as { value?: string }).value ?? error)); return; }
    if (result === 'OK') { setMockTip(group.id, mode === 'send' ? t('mockSent') : t('mockPushed')); return; }
    if (result === 'NO_BRIDGE') { setMockTip(group.id, t('mockNoBridge')); return; }
    setMockTip(group.id, t('mockNotMock'));
  });
}

onBeforeUnmount(() => {
  for (const timer of tipTimers.values()) clearTimeout(timer);
});
</script>
