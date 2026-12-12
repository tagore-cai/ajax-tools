<template>
  <div class="un-http-pane">
    <div v-if="!totalCount" class="un-empty-guide">
      <div class="un-empty-icon"><AppIcon name="activity" :size="22" /></div>
      <div class="un-empty-title">{{ t('noRequests') }}</div>
      <div class="un-empty-sub">{{ t('emptyNetworkDesc') }}</div>
      <div v-if="missingSources.length" class="un-empty-warn">{{ missingSources.join('；') }}</div>
      <n-button v-if="!recording" size="small" type="primary" @click="emit('toggle-recording')">
        <template #icon><AppIcon name="play" :size="14" /></template>
        {{ t('startRecording') }}
      </n-button>
    </div>
    <template v-else>
      <NetworkCharts :records="rows" />
      <div class="un-table-wrap">
        <n-data-table
          :data="filteredRows"
          :columns="columns"
          :row-key="(row: Row) => row.key"
          :checked-row-keys="checkedRowKeys"
          :bordered="false"
          size="small"
          :scroll-x="760"
          virtual-scroll
          flex-height
          style="height: 100%"
          :row-height="28"
          @update:checked-row-keys="(keys: string[]) => emit('update:checkedRowKeys', keys)"
        >
          <template #empty>
            <div class="un-table-empty">
              <div class="un-empty-title">{{ t('noMatchRequests') }}</div>
              <div class="un-empty-sub">{{ t('noMatchDesc') }}</div>
              <n-button v-if="hasFilters" size="small" @click="emit('clear-filters')">{{ t('clearFilters') }}</n-button>
            </div>
          </template>
        </n-data-table>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { NDropdown, type DataTableColumns } from 'naive-ui';
import { computed, h, watch } from 'vue';
import type { NetworkRow } from '../lib/networkRows';
import AppIcon from '../../../components/ui/AppIcon.vue';
import NetworkCharts from './NetworkCharts.vue';
import { t } from '../../../utils/i18n';
import { addRuleOptions } from '../lib/addRuleOptions';
import { captureReadiness, readinessDescription, readinessLabel, readinessNeedsAction } from '../lib/captureReadiness';
import { strToRegExp } from '@ajax-tools/rule-engine';

type Row = NetworkRow;

const props = defineProps<{
  totalCount: number;
  rows: Row[];
  checkedRowKeys: string[];
  recording: boolean;
  missingSources: string[];
  filterKey: string;
  filterDomain: string | null;
  filterType: string | null;
  filterStatus: string | null;
  filterReadiness: string | null;
}>();

const emit = defineEmits<{
  'update:checkedRowKeys': [keys: string[]];
  'toggle-recording': [];
  'clear-filters': [];
  'shown-count': [count: number];
  'open-drawer': [row: Row];
  'add-interceptor': [row: Row];
  'add-request-rewrite': [row: Row];
}>();

const addOptions = computed(addRuleOptions);

const hasFilters = computed(() =>
  Boolean(
    props.filterKey.trim() || props.filterDomain || props.filterType || props.filterStatus || props.filterReadiness,
  ),
);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function statusClass(status: string | number): string {
  const value = Number(status);
  return value >= 500 ? '5xx' : value >= 400 ? '4xx' : value >= 300 ? '3xx' : value >= 200 ? '2xx' : 'other';
}

function matchesUrlAndDomain(url: string): boolean {
  if (props.filterKey && !url.match(strToRegExp(props.filterKey))) return false;
  if (props.filterDomain && hostOf(url) !== props.filterDomain) return false;
  return true;
}

const filteredRows = computed(() =>
  props.rows.filter((row) => {
    if (!matchesUrlAndDomain(row.request.url)) return false;
    const readiness = captureReadiness(row);
    if (props.filterReadiness === 'usable' && readinessNeedsAction(readiness)) return false;
    if (props.filterReadiness === 'problems' && !readinessNeedsAction(readiness)) return false;
    if (
      props.filterReadiness &&
      !['usable', 'problems'].includes(props.filterReadiness) &&
      props.filterReadiness !== readiness
    ) {
      return false;
    }
    if (props.filterStatus && props.filterStatus !== statusClass(row.response.status)) return false;
    if (!props.filterType) return true;
    const type = (row._resourceType || '').toLowerCase();
    if (type === 'fetch/xhr' && (props.filterType === 'fetch' || props.filterType === 'xhr')) return true;
    return props.filterType === type;
  }),
);

watch(filteredRows, (rows) => emit('shown-count', rows.length), { immediate: true });

const columns = computed<DataTableColumns<Row>>(() => [
  { type: 'selection', fixed: 'left' },
  { title: '#', key: 'index', width: 56, align: 'center', fixed: 'left' },
  {
    title: t('colName'),
    key: 'name',
    minWidth: 80,
    ellipsis: { tooltip: { placement: 'bottom-start', showArrow: false, expandTrigger: 'hover' } },
    fixed: 'left',
    render: (row) =>
      h(
        'span',
        {
          class: 'un-name-cell',
          title: row.request.url,
          'data-testid': 'open-drawer',
          onClick: () => emit('open-drawer', row),
        },
        [
          h('span', { class: 'un-name' }, pathOf(row.request.url)),
          // h('span', { class: 'un-name-host' }, hostOf(row.request.url)),
          // Mock 命中的响应没有经过真实网络：必须标出来，否则会被当成服务端返回
          ...(row.mock
            ? [h('span', { class: 'un-mock-badge', title: t('mockRowBadge'), 'data-mock': 'true' }, t('mockRowBadge'))]
            : []),
        ],
      ),
  },
  {
    title: t('colMethod'),
    key: 'method',
    width: 82,
    align: 'center',
    render: (row) =>
      h('span', { class: `un-method un-method-${String(row.request.method || '').toLowerCase()}` }, row.request.method),
  },
  {
    title: t('colStatus'),
    key: 'status',
    width: 84,
    align: 'center',
    render: (row) =>
      h('span', { class: `un-status un-status-${statusClass(row.response.status)}` }, String(row.response.status)),
  },
  { title: t('colType'), key: 'type', width: 86, align: 'center', render: (row) => row._resourceType || '' },
  {
    title: t('captureReadinessColumn'),
    key: 'readiness',
    width: 142,
    render: (row) => {
      const state = captureReadiness(row);
      return h(
        'span',
        {
          class: ['un-readiness', `is-${state}`, { 'needs-action': readinessNeedsAction(state) }],
          title: readinessDescription(state),
          'data-readiness': state,
        },
        `${readinessNeedsAction(state) ? '△' : '✓'} ${readinessLabel(state)}`,
      );
    },
  },
  {
    fixed: 'right',
    title: t('colAction'),
    key: 'action',
    width: 72,
    align: 'center',
    render: (row) =>
      h(
        NDropdown,
        {
          trigger: 'click',
          options: addOptions.value,
          onSelect: (key: string) => {
            if (key === 'request') {
              emit('add-request-rewrite', row);
            } else {
              emit('add-interceptor', row);
            }
          },
        },
        {
          default: () =>
            h(
              'span',
              {
                class: 'ajax-tools-devtools-text-btn un-add-btn',
                title: t('rwAddRule'),
                'aria-label': t('rwAddRule'),
                'data-testid': 'add-rule',
              },
              [h(AppIcon, { name: 'plus', size: 14 })],
            ),
        },
      ),
  },
]);

function nameOf(url: string): string {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split('/').filter(Boolean).pop();
    return last ? `/${last}` : parsed.hostname;
  } catch {
    return url;
  }
}

function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname;
  } catch {
    return url;
  }
}
</script>
