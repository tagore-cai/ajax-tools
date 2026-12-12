<template>
  <div class="ajax-tools-devtools-action-bar">
    <button
      type="button"
      class="un-toolbar-btn"
      :class="{ 'is-record': recording }"
      :title="recording ? t('stopTooltip') : t('recordTooltip')"
      data-testid="record"
      @click="emit('toggle-recording')"
    >
      <AppIcon :name="recording ? 'pause' : 'play'" :size="13" />
      <span>{{ recording ? t('stopRecording') : t('startRecording') }}</span>
    </button>
    <button
      type="button"
      class="un-toolbar-btn is-icon"
      :title="t('clear')"
      :aria-label="t('clear')"
      data-testid="clear"
      @click="emit('clear')"
    >
      <AppIcon name="trash" :size="14" />
    </button>
    <button
      type="button"
      class="un-toolbar-btn is-icon"
      :class="{ 'is-active': sidePanelVisible }"
      :title="sidePanelVisible ? t('closeSidePanel') : t('openSidePanel')"
      :aria-label="sidePanelVisible ? t('closeSidePanel') : t('openSidePanel')"
      :aria-pressed="sidePanelVisible"
      data-testid="open-side-panel"
      @click="emit('toggle-side-panel')"
    >
      <AppIcon name="panel-right" :size="14" />
    </button>
    <button
      type="button"
      class="un-toolbar-btn"
      :disabled="batchCount === 0"
      :title="t('batchAddTitle')"
      data-testid="batch"
      @click="emit('batch')"
    >
      <AppIcon name="layers" :size="13" />
      <span>{{ t('batchAdd') }}{{ batchCount ? ' (' + batchCount + ')' : '' }}</span>
    </button>
    <RuleOperationHistory />
    <!-- 规则执行失败：只提示、不阻断。失败不会打断请求，所以放在工具栏一角而不是弹窗 -->
    <n-popover
      v-if="ruleFailures.length"
      trigger="click"
      placement="bottom-start"
      :show-arrow="false"
      style="width: 420px; max-width: 92vw"
    >
      <template #trigger>
        <button
          type="button"
          class="un-toolbar-btn is-failure"
          data-testid="rule-failures"
          :title="t('ruleFailureTitle')"
        >
          <AppIcon name="alert" :size="13" />
          <span>{{ ruleFailures.length }} {{ t('ruleFailureCount') }}</span>
        </button>
      </template>
      <div class="un-failure-panel">
        <div class="un-failure-head">
          <strong>{{ t('ruleFailureTitle') }}</strong>
          <button
            type="button"
            class="at-link-btn"
            data-testid="rule-failures-clear"
            @click="emit('clear-rule-failures')"
          >
            {{ t('ruleFailureClear') }}
          </button>
        </div>
        <p class="un-failure-hint">{{ t('ruleFailureHint') }}</p>
        <div
          v-for="line in [...ruleFailures].reverse()"
          :key="line.id"
          class="un-failure-line"
          :data-rule-failure="line.ruleKey"
        >
          <code class="un-failure-url" :title="line.url">{{ line.url }}</code>
          <span class="un-failure-meta"
            >{{ phaseText(line.phase) }} ·
            {{ line.outcome === 'skipped' ? t('outcomeSkipped') : t('outcomeRolledBack') }}</span
          >
          <span class="un-failure-message">{{ line.message }}</span>
        </div>
      </div>
    </n-popover>
    <span v-if="sidePanelTip" class="un-side-tip">{{ sidePanelTip }}</span>
    <div class="un-toolbar-spacer"></div>
    <span v-if="recording && connected" class="un-capture-badge" :title="t('captureHint')">
      {{ t('capturing') }}
    </span>
    <n-popover trigger="click" placement="bottom-end" :show-arrow="false" style="width: 320px">
      <template #trigger>
        <button
          type="button"
          class="un-toolbar-btn is-icon"
          :title="t('unetworkSettings')"
          :aria-label="t('unetworkSettings')"
          data-testid="settings"
        >
          <AppIcon name="settings" :size="14" />
        </button>
      </template>
      <div class="un-settings">
        <div class="un-settings-label">{{ t('metaSourceLabel') }}</div>
        <div class="un-settings-tip">{{ t('metaSourceTip') }}</div>
        <n-radio-group
          :value="metaSource"
          size="small"
          @update:value="(v: 'auto' | 'capture') => emit('update:metaSource', v)"
        >
          <n-radio value="auto">{{ t('metaSourceAuto') }}</n-radio>
          <n-radio value="capture">{{ t('metaSourceCapture') }}</n-radio>
        </n-radio-group>
        <div class="un-settings-sep"></div>
        <div class="un-settings-label">{{ t('mergeWindowLabel') }}</div>
        <div class="un-settings-tip">{{ t('mergeWindowTip') }}</div>
        <n-select
          :value="mergeWindow"
          :options="mergeWindowOptions"
          size="small"
          style="width: 120px"
          @update:value="(v: number) => emit('update:mergeWindow', v)"
        />
      </div>
    </n-popover>
  </div>

  <div class="un-filter-bar">
    <n-input
      :value="filterKey"
      size="small"
      class="un-filter-key"
      :placeholder="t('filterPlaceholder')"
      clearable
      @update:value="(v: string) => emit('update:filterKey', v)"
    >
      <template #prefix><AppIcon name="search" :size="14" /></template>
    </n-input>
    <span class="un-filter-sep"></span>
    <n-select
      :value="filterDomain"
      size="small"
      :options="domainOptions"
      clearable
      :placeholder="t('filterDomain')"
      style="width: 150px"
      @update:value="(v: string | null) => emit('update:filterDomain', v)"
    />
    <n-select
      :value="filterType"
      size="small"
      :options="typeOptions"
      clearable
      :placeholder="t('filterType')"
      style="width: 110px"
      @update:value="(v: string | null) => emit('update:filterType', v)"
    />
    <n-select
      :value="filterStatus"
      size="small"
      :options="statusOptions"
      clearable
      :placeholder="t('filterStatus')"
      style="width: 130px"
      @update:value="(v: string | null) => emit('update:filterStatus', v)"
    />
    <n-select
      :value="filterReadiness"
      size="small"
      :options="readinessOptions"
      clearable
      :placeholder="t('captureReadinessColumn')"
      style="width: 150px"
      @update:value="(v: string | null) => emit('update:filterReadiness', v)"
    />
    <button v-if="hasFilters" type="button" class="un-filter-clear" @click="emit('clear-filters')">
      <AppIcon name="close" :size="12" />{{ t('clearFilters') }}
    </button>
    <span class="un-cap-badge" :title="sourceTip">{{ sourceLabel }}</span>
    <span class="un-filter-count">{{ t('showing') }} {{ shownCount }} {{ t('of') }} {{ totalCount }}</span>
  </div>
</template>

<script setup lang="ts">
import AppIcon from '../../../components/ui/AppIcon.vue';
import { t } from '../../../utils/i18n';
import RuleOperationHistory from '../../../components/rules/RuleOperationHistory.vue';
import type { RuleFailureLine } from '../composables/useCapture';
import type { RulePhase } from '../../../types';

/**
 * U-Network 顶部动作栏 + 筛选条。
 *
 * 纯展示组件：录制态、侧栏态、批量选择数、数据源标签都由父级传入，
 * 所有意图以事件上抛。这样「录制 / 侧栏 / 批量」的副作用仍然集中在 App.vue 一处。
 */
// 模板直接引用属性名，无需 props. 前缀
withDefaults(
  defineProps<{
    recording: boolean;
    connected: boolean;
    sidePanelVisible: boolean;
    sidePanelTip: string;
    batchCount: number;
    filterKey: string;
    filterDomain: string | null;
    filterType: string | null;
    filterStatus: string | null;
    filterReadiness: string | null;
    readinessOptions: { label: string; value: string }[];
    domainOptions: { label: string; value: string }[];
    typeOptions: { label: string; value: string }[];
    statusOptions: { label: string; value: string }[];
    hasFilters: boolean;
    sourceLabel: string;
    sourceTip: string;
    shownCount: number;
    totalCount: number;
    metaSource: 'auto' | 'capture';
    mergeWindow: number;
    mergeWindowOptions: { label: string; value: number }[];
    ruleFailures?: RuleFailureLine[];
  }>(),
  { ruleFailures: () => [] },
);

function phaseText(phase: RulePhase): string {
  return phase === 'mock' ? t('phaseMock') : phase === 'transform' ? t('phaseTransform') : t('phaseRequest');
}

const emit = defineEmits<{
  (e: 'clear-rule-failures'): void;
  (e: 'toggle-recording'): void;
  (e: 'clear'): void;
  (e: 'toggle-side-panel'): void;
  (e: 'batch'): void;
  (e: 'update:filterKey', value: string): void;
  (e: 'update:filterDomain', value: string | null): void;
  (e: 'update:filterType', value: string | null): void;
  (e: 'update:filterStatus', value: string | null): void;
  (e: 'update:filterReadiness', value: string | null): void;
  (e: 'clear-filters'): void;
  (e: 'update:metaSource', value: 'auto' | 'capture'): void;
  (e: 'update:mergeWindow', value: number): void;
}>();
</script>
