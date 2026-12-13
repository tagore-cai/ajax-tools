<template>
  <div class="un-stream-panel">
    <div class="un-stream-hint">{{ t('captureHint') }}</div>
    <div v-if="!filteredGroups.length" class="un-stream-empty">
      <AppIcon name="activity" :size="18" />
      <div>{{ t('noFrames') }}</div>
    </div>
    <template v-else>
      <div class="un-stream-meta">
        <span>{{ t('connections') }}: {{ filteredGroups.length }} · {{ t('frames') }}: {{ frameCount }}</span>
        <button type="button" class="ajax-tools-devtools-text-btn" :aria-expanded="allExpanded" @click="toggleAll">
          {{ t(allExpanded ? 'collapseAll' : 'expandAll') }}
        </button>
      </div>
      <n-collapse v-model:expanded-names="expandedNames">
        <n-collapse-item v-for="group in filteredGroups" :key="group.id" :name="group.id">
          <template #header>
            <div class="un-group-header">
              <span class="un-group-status" :class="{ closed: group.closed }"></span>
              <span class="un-group-url" :title="group.url">{{ group.url }}</span>
              <span class="un-group-badge">↑{{ group.sent }} ↓{{ group.received }}</span>
              <span v-if="group.mock" class="un-group-mock" :title="t('mockTagTip')">MOCK</span>
              <button
                type="button"
                class="ajax-tools-devtools-text-btn un-group-add"
                :title="t('addToIntercept')"
                :aria-label="t('addToIntercept')"
                @click.stop="emit('add', group)"
              >
                <AppIcon name="plus" :size="14" />
              </button>
            </div>
          </template>
          <div v-if="group.mock" class="un-mock-send" @click.stop>
            <n-input
              v-model:value="mockInput[group.id]"
              size="small"
              :placeholder="t('mockFramePlaceholder')"
              @keyup.enter="driveMock(group, 'send')"
            />
            <n-button size="small" type="primary" @click="driveMock(group, 'send')">↑ {{ t('mockSend') }}</n-button>
            <n-button size="small" @click="driveMock(group, 'push')">↓ {{ t('mockPush') }}</n-button>
          </div>
          <div v-if="mockTip[group.id]" class="un-mock-tip">{{ mockTip[group.id] }}</div>
          <n-virtual-list
            v-if="group.frames.length"
            :items="group.frames"
            :item-size="72"
            style="height: 360px; max-width: 100%"
          >
            <template #default="{ item }">
              <div class="un-frame" :class="['un-frame-' + item.direction]" style="padding: 6px 8px">
                <span class="un-frame-dir">{{
                  item.direction === 'send'
                    ? '↑ ' + t('send')
                    : item.direction === 'recv'
                      ? '↓ ' + t('recv')
                      : item.direction
                }}</span>
                <pre class="un-frame-body un-frame-body-virtual">{{
                  item.isBase64 ? '[' + t('binary') + ' base64] ' + item.body : item.body
                }}</pre>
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
import type { WsGroup } from '../composables/useCapture';
import AppIcon from '../../../components/ui/AppIcon.vue';
import { t } from '../../../utils/i18n';
import { strToRegExp } from '@ajax-tools/rule-engine';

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

/**
 * 默认全部折叠：连接一多自动展开会把帧列表刷满屏，反而找不到要看的连接。
 * 这里只做「清理已消失连接的展开态」，不再自动展开新连接。
 */
watch(
  () => props.groups.map((group) => group.id),
  (ids) => {
    const currentIds = new Set(ids);
    if (expandedNames.value.some((id) => !currentIds.has(id))) {
      expandedNames.value = expandedNames.value.filter((id) => currentIds.has(id));
    }
    for (const id of Object.keys(mockInput.value)) {
      if (!currentIds.has(id)) {
        delete mockInput.value[id];
      }
    }
    for (const id of Object.keys(mockTip.value)) {
      if (!currentIds.has(id)) {
        delete mockTip.value[id];
        clearTimeout(tipTimers.get(id));
        tipTimers.delete(id);
      }
    }
  },
  { immediate: true },
);

/** 筛选正则只编译一次，不要每事件新建 */
const filterRegex = computed(() => (props.filterKey ? strToRegExp(props.filterKey) : null));

function matchesUrl(url: string): boolean {
  if (filterRegex.value && !url.match(filterRegex.value)) return false;
  if (props.filterDomain) {
    try {
      if (new URL(url).hostname !== props.filterDomain) return false;
    } catch {
      return false;
    }
  }
  return true;
}

const filteredGroups = computed(() => {
  if (props.filterType && props.filterType !== 'websocket') return [];
  const hasFilter = props.filterKey !== '' || props.filterDomain !== null;
  return (
    props.groups
      .filter((group) => matchesUrl(group.url))
      // 组内帧 URL 一致时（绝大多数情况）逐帧过滤是纯浪费；不一致才退回逐帧判断
      .map((group) =>
        group.uniformUrl ? group : { ...group, frames: group.frames.filter((frame) => matchesUrl(frame.url)) },
      )
      .filter((group) => group.frames.length || !hasFilter)
  );
});
const frameCount = computed(() => filteredGroups.value.reduce((count, group) => count + group.frames.length, 0));

/** 当前筛选结果是否已全部展开 */
const allExpanded = computed(
  () =>
    filteredGroups.value.length > 0 && filteredGroups.value.every((group) => expandedNames.value.includes(group.id)),
);

/** 一键展开 / 折叠当前筛选结果里的全部连接 */
function toggleAll(): void {
  expandedNames.value = allExpanded.value ? [] : filteredGroups.value.map((group) => group.id);
}

function setMockTip(id: string, message: string): void {
  mockTip.value[id] = message;
  clearTimeout(tipTimers.get(id));
  tipTimers.set(
    id,
    setTimeout(() => {
      delete mockTip.value[id];
      tipTimers.delete(id);
    }, 2500),
  );
}

function driveMock(group: WsGroup, mode: 'send' | 'push'): void {
  const data = (mockInput.value[group.id] ?? '').trim();
  if (!data) {
    setMockTip(group.id, t('mockNeedPayload'));
    return;
  }
  const evalInPage = (
    browser.devtools as unknown as {
      inspectedWindow?: { eval?: (code: string, callback: (result: unknown, error?: unknown) => void) => void };
    }
  )?.inspectedWindow?.eval;
  if (!evalInPage) {
    setMockTip(group.id, t('mockUnavailable'));
    return;
  }
  const code = `(() => {
    const bridge = window.__ajaxToolsMockWs;
    if (!bridge) return 'NO_BRIDGE';
    return bridge.${mode}(${JSON.stringify(group.id)}, ${JSON.stringify(data)}) ? 'OK' : 'NOT_MOCK';
  })()`;
  evalInPage(code, (result, error) => {
    if (error) {
      setMockTip(group.id, t('mockExecFailed') + String((error as { value?: string }).value ?? error));
      return;
    }
    if (result === 'OK') {
      setMockTip(group.id, mode === 'send' ? t('mockSent') : t('mockPushed'));
      return;
    }
    if (result === 'NO_BRIDGE') {
      setMockTip(group.id, t('mockNoBridge'));
      return;
    }
    setMockTip(group.id, t('mockNotMock'));
  });
}

onBeforeUnmount(() => {
  for (const timer of tipTimers.values()) clearTimeout(timer);
});
</script>
