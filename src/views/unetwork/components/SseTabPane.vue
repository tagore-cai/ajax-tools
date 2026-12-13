<template>
  <div class="un-stream-panel">
    <div class="un-stream-hint">{{ t('captureHint') }}</div>
    <div v-if="!filteredGroups.length" class="un-stream-empty">
      <AppIcon name="activity" :size="18" />
      <div>{{ t('noEvents') }}</div>
    </div>
    <template v-else>
      <div class="un-stream-meta">
        <span>{{ t('connections') }}: {{ filteredGroups.length }} · {{ t('frames') }}: {{ eventCount }}</span>
        <button type="button" class="ajax-tools-devtools-text-btn" :aria-expanded="allExpanded" @click="toggleAll">
          {{ t(allExpanded ? 'collapseAll' : 'expandAll') }}
        </button>
      </div>
      <n-collapse v-model:expanded-names="expandedNames">
        <n-collapse-item
          v-for="group in filteredGroups"
          :key="`${group.id}:${group.totalEvents > group.events.length}`"
          :name="group.id"
        >
          <template #header>
            <div class="un-group-header">
              <span class="un-group-status sse" :class="group.state"></span>
              <span class="un-group-url" :title="group.url">{{ group.url }}</span>
              <span v-if="group.duplicated" class="un-group-conn" :title="t('connectionTip')"
                >#{{ group.ordinal }}</span
              >
              <span class="un-group-badge">{{ group.events.length }} {{ t('events') }}</span>
              <span class="un-group-badge">{{
                t(
                  group.state === 'connecting'
                    ? 'sseConnecting'
                    : group.state === 'open'
                      ? 'sseOpen'
                      : group.state === 'closed'
                        ? 'sseClosed'
                        : group.state === 'error'
                          ? 'sseError'
                          : 'sseObserved',
                )
              }}</span>
              <button
                type="button"
                v-if="group.events.length"
                class="ajax-tools-devtools-text-btn un-group-add"
                :title="t('sseConcatOpen')"
                :aria-label="t('sseConcatOpen')"
                @click.stop="openConcat(group)"
              >
                <AppIcon name="eye" :size="14" />
              </button>
              <button
                type="button"
                v-if="group.events.length"
                class="ajax-tools-devtools-text-btn un-group-add"
                :title="t('addToIntercept')"
                :aria-label="t('addToIntercept')"
                @click.stop="emit('add', group)"
              >
                <AppIcon name="plus" :size="14" />
              </button>
            </div>
          </template>
          <n-virtual-list
            v-if="group.events.length"
            :items="group.events"
            :item-size="72"
            style="height: 360px; max-width: 100%"
          >
            <template #default="{ item }">
              <div class="un-frame un-frame-recv" style="padding: 6px 8px">
                <span class="un-frame-dir">{{ item.eventName }}</span>
                <pre class="un-frame-body un-frame-body-virtual">{{ item.body }}</pre>
              </div>
            </template>
          </n-virtual-list>
          <div v-if="!group.events.length" class="un-stream-hint">
            {{ group.totalEvents ? t('sseHistoryTrimmed') : t('sseWaiting') }}
          </div>
          <div v-else-if="group.totalEvents > group.events.length" class="un-stream-hint">
            {{ t('sseHistoryTrimmed') }}
          </div>
        </n-collapse-item>
      </n-collapse>
    </template>

    <SseConcatModal :show="concatOpen" :url="concatUrl" :events="concatEvents" @close="concatOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { SseGroup } from '../composables/useCapture';
import AppIcon from '../../../components/ui/AppIcon.vue';
import SseConcatModal from '../modals/SseConcatModal.vue';
import { t } from '../../../utils/i18n';
import { strToRegExp } from '@ajax-tools/rule-engine';

const props = defineProps<{
  groups: SseGroup[];
  filterKey: string;
  filterDomain: string | null;
  filterType: string | null;
}>();

const expandedNames = ref<string[]>([]);
const emit = defineEmits<{ add: [group: SseGroup] }>();

const concatOpen = ref(false);
const concatUrl = ref('');
const concatEvents = ref<{ eventName: string; body: string }[]>([]);
function openConcat(group: SseGroup): void {
  concatUrl.value = group.url;
  concatEvents.value = group.events.map((event) => ({ eventName: event.eventName, body: event.body }));
  concatOpen.value = true;
}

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

// 组内所有事件的 URL 与组 URL 相同（分组键就是 url::connectionId），
// 所以只需按组过滤，不必逐事件 matchesUrl —— 那是每帧 O(n) 的浪费。
const filteredGroups = computed(() => {
  if (props.filterType && props.filterType !== 'sse') return [];
  return props.groups.filter((group) => matchesUrl(group.url));
});
const eventCount = computed(() => filteredGroups.value.reduce((count, group) => count + group.events.length, 0));

/** 当前筛选结果是否已全部展开 */
const allExpanded = computed(
  () =>
    filteredGroups.value.length > 0 && filteredGroups.value.every((group) => expandedNames.value.includes(group.id)),
);

/** 一键展开 / 折叠当前筛选结果里的全部连接 */
function toggleAll(): void {
  expandedNames.value = allExpanded.value ? [] : filteredGroups.value.map((group) => group.id);
}
</script>
