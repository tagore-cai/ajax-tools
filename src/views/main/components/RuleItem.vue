<template>
  <n-collapse-item
    :name="item.key"
    :data-rule-key="item.key"
    v-show="visible"
    class="at-rule-item"
    :class="{
      'is-dragging': dragging,
      'is-drop-before': dropIndicator === 'before',
      'is-drop-after': dropIndicator === 'after',
      'is-readonly': readOnly,
      'is-disabled': item.open === false,
      'is-single-lane': singleLane,
    }"
  >
    <template #header>
      <div class="ajax-tools-rule-row1 at-rule-header" @dragover="onDragOver" @drop="onDrop">
        <span
          class="at-drag-handle"
          :class="{ 'is-disabled': readOnly }"
          :draggable="!readOnly"
          :title="t('dragHandle')"
          :aria-label="t('dragHandle')"
          @dragstart="onDragStart"
          @dragend="emit('drag-end')"
          @click.stop
        >
          <AppIcon name="grip" :size="12" />
        </span>
        <div class="at-rule-primary">
          <span class="at-rule-method" :class="methodClass" :title="methodTip">{{ method }}</span>
          <!--
          路径与别名就地可编辑：它们是最常改的两个字段，过去只有只读文本，
          要改必须打开弹窗再翻到「筛选」页，实际用起来就像「不能改」。
        -->
          <input
            v-if="!readOnly"
            class="at-rule-path at-inline-edit"
            :value="pathText"
            :title="item.sourceUrl || item.request"
            :aria-label="`${t('matchingUrl')}: ${item.sourceUrl || item.request}`"
            :placeholder="t('matchingUrl')"
            spellcheck="false"
            @click.stop
            @keydown.enter="($event.target as HTMLInputElement).blur()"
            @keydown.esc="onPathEscape"
            @change="onPathCommit"
          />
          <span v-else class="at-rule-path" :title="item.sourceUrl || item.request">{{ pathText || '—' }}</span>
          <!-- 单阶段模式：把唯一展示的分区摘要并进 URL 行，URL 与请求/响应信息合并为一行 -->
          <span
            v-if="inlineLane && !expanded"
            class="at-lane-chip at-lane-chip-inline"
            :class="[inlineLane.cls, { 'is-off': inlineLane.off, 'is-empty': inlineLane.empty }]"
            :title="inlineLane.title"
            :data-lane-chip="inlineLane.kind"
          >
            <AppIcon :name="inlineLane.icon" :size="11" />
            <span>{{ inlineLane.text }}</span>
          </span>
        </div>
        <div class="at-rule-alias-row">
          <input
            v-if="!readOnly"
            class="at-rule-alias at-inline-edit"
            :value="alias"
            :title="alias || t('aliasLabel')"
            :aria-label="`${t('aliasLabel')}: ${alias}`"
            :placeholder="t('aliasPlaceholder')"
            spellcheck="false"
            @click.stop
            @keydown.enter="($event.target as HTMLInputElement).blur()"
            @keydown.esc="onAliasEscape"
            @change="onAliasCommit"
          />
          <span v-else class="at-rule-alias" :title="alias">{{ alias }}</span>
        </div>
        <!-- both 态：两个分区摘要常驻；单一态：chip 已并入 URL 行，只留执行失败标记。 -->
        <span class="at-rule-chips" :class="{ 'is-empty-single': singleLane && !failure }">
          <span
            v-if="showRequest && !singleLane"
            class="at-lane-chip lane-request"
            :class="{ 'is-off': !summary.request.laneEnabled, 'is-empty': summary.request.total === 0 }"
            :title="requestSummaryTitle"
            data-lane-chip="request"
          >
            <AppIcon name="code" :size="11" />
            <span>{{ requestSummaryText }}</span>
          </span>
          <span
            v-if="showResponse && !singleLane"
            class="at-lane-chip lane-response"
            :class="{ 'is-off': !summary.response.laneEnabled, 'is-empty': responseEmpty }"
            :title="responseSummaryTitle"
            data-lane-chip="response"
          >
            <AppIcon name="layers" :size="11" />
            <span>{{ responseSummaryText }}</span>
          </span>
          <span v-if="failure" class="at-rule-state is-failed" :title="failureTitle" data-rule-failed>
            <AppIcon name="alert" :size="11" />
            <span>{{ t('ruleFailed') }}</span>
          </span>
        </span>
        <!-- 筛选入口独立成列，避免和请求/响应配置摘要挤在一起。 -->
        <div class="at-rule-filter">
          <n-popover
            trigger="click"
            placement="bottom-start"
            :style="{ width: `${filterPopoverWidth}px`, boxSizing: 'border-box' }"
            :show-arrow="false"
            :disabled="readOnly"
            content-class="at-rule-filter-popover"
          >
            <template #trigger>
              <button
                type="button"
                class="at-filter-chip"
                :class="{ 'is-on': filterCount > 0 }"
                :title="filterTip"
                :aria-label="filterTip"
                @click.stop="measureFilterPopover"
              >
                <AppIcon name="filter" :size="11" />
                <span v-if="filterCount">{{ filterCount }}</span>
              </button>
            </template>
            <div class="at-scope-panel at-rule-filter-panel">
              <div class="at-scope-head">
                <AppIcon name="filter" :size="14" />
                <strong>{{ t('whenActive') }}</strong>
              </div>
              <p class="at-scope-hint">{{ t('gateHint') }}</p>
              <FilterListEditor
                :model-value="item.filters ?? []"
                :mode="item.filterMode ?? 'all'"
                :readonly="readOnly"
                compact
                :page-scope="false"
                @update:model-value="onFilterRows"
                @update:mode="onFilterMode"
              />
              <details class="at-scope-advanced" :open="!!item.pageUrlFilter">
                <summary>{{ t('pageScopeAdvanced') }}</summary>
                <p class="at-scope-hint">{{ t('pageScopeAdvancedHint') }}</p>
                <n-input
                  size="small"
                  :value="item.pageUrlFilter ?? ''"
                  :placeholder="t('pageFilterPlaceholder')"
                  :status="pageFilterInvalid ? 'error' : undefined"
                  :disabled="readOnly"
                  @update:value="onPageScope"
                />
                <p v-if="pageFilterInvalid" class="at-scope-error">{{ t('scopeInvalid') }}</p>
              </details>
            </div>
          </n-popover>
        </div>
      </div>
    </template>

    <template #header-extra>
      <div class="at-rule-actions" @click.stop>
        <n-switch
          size="small"
          :value="item.open !== false"
          :disabled="readOnly"
          :title="t('enableRule')"
          @update:value="(value: boolean) => setRuleOpen(value)"
        />
        <n-dropdown v-if="!readOnly" trigger="click" :options="menuItems" @select="onSelect">
          <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
            <AppIcon name="more" />
          </button>
        </n-dropdown>
      </div>
    </template>

    <div class="at-rule-body" :class="{ 'is-single-lane': singleLane }">
      <!-- 保留隐藏分区实例，切换显示模式时继续保留它自己的展开状态。 -->
      <RequestSchemeList
        v-show="showRequest"
        :item="item"
        :schemes="requestSchemes"
        :lane-enabled="item.lanes?.request.enabled !== false"
        :merged="singleLane"
        :readonly="readOnly"
        :mutate="mutate"
        @add="emit('add-request-scheme')"
        @edit="(id: string) => emit('open-request-scheme-editor', id)"
      />
      <VariantList
        v-show="showResponse"
        :item="item"
        :variants="variants"
        :lane-enabled="item.lanes?.response.enabled !== false"
        :merged="singleLane"
        :readonly="readOnly"
        :mutate="mutate"
        @add="emit('add-variant')"
        @copy-to-group="(id: string) => emit('copy-variant-to-group', id)"
        @open-variant-editor="(id: string) => emit('open-variant-editor', id)"
      />
    </div>
  </n-collapse-item>
</template>

<script setup lang="ts">
import { computed, h, ref } from 'vue';
import type {
  DefaultInterfaceObject,
  FilterMode,
  LaneView,
  RequestScheme,
  ResponseVariant,
  RuleFailureRecord,
  RuleFilter,
} from '../../../types';
import type { RuleMutator } from '../lib/ruleMutation';
import { isValidRegex, normalizeRule } from '@ajax-tools/rule-engine';
import { laneSummaryOf, requestSchemesOf } from '@ajax-tools/rule-engine';
import { t, tf } from '../../../utils/i18n';
import AppIcon from '../../../components/ui/AppIcon.vue';
import FilterListEditor from '../../../components/rules/FilterListEditor.vue';

import RequestSchemeList from './RequestSchemeList.vue';
import VariantList from './VariantList.vue';

/**
 * 侧栏单条父规则 =「什么时候管」（匹配范围）+ 两个动作分区。
 *
 * 收起态展示「method + 捕获时的完整路径 + 别名 + 两个分区摘要」；展开后是「请求改写」与
 * 「响应处理」两张有序方案表。组件只发事件，不直接改存储（数据写入由 App.vue 统一负责）。
 */
const props = withDefaults(
  defineProps<{
    item: DefaultInterfaceObject;
    groupIndex: number;
    index: number;
    /** 全局阶段视图：both 保持原样；request/response 只展示该维度并收紧布局 */
    laneView: LaneView;
    expanded?: boolean;
    readOnly?: boolean;
    dragging?: boolean;
    /** 搜索时该行是否命中（父级统一判定） */
    visible?: boolean;
    dropIndicator?: 'before' | 'after' | null;
    /** 最近一次执行失败（storage.session 汇总，规则保存后清除） */
    failure?: RuleFailureRecord;
    /** 修改这条规则：由 App 按 key 定位并持久化 */
    mutate: RuleMutator;
  }>(),
  { readOnly: false, dragging: false, dropIndicator: null, visible: true, expanded: false, failure: undefined },
);

const emit = defineEmits<{
  (e: 'add-request-scheme'): void;
  (e: 'open-request-scheme-editor', id: string): void;
  (e: 'open-editor'): void;
  (e: 'open-filters'): void;
  (e: 'delete'): void;
  (e: 'duplicate'): void;
  (e: 'copy-to-group'): void;
  (e: 'move', placement: 'up' | 'down' | 'top' | 'bottom'): void;
  (e: 'add-variant'): void;
  (e: 'copy-variant-to-group', id: string): void;
  (e: 'open-variant-editor', id: string): void;
  (e: 'drag-start', event: DragEvent): void;
  (e: 'drag-over', position: 'before' | 'after'): void;
  (e: 'drop', position: 'before' | 'after', copy: boolean): void;
  (e: 'drag-end'): void;
}>();

/** 响应方案列表：读时保证有数组（空数组 = 响应处理区没有方案） */
const variants = computed<ResponseVariant[]>(() => normalizeRule(props.item).responses);
const requestSchemes = computed<RequestScheme[]>(() => requestSchemesOf(props.item));
/** 两个分区的计数：方案数、启用数、分区是否开着 */
const summary = computed(() => laneSummaryOf(props.item));

/* ---------- 全局阶段视图（纯展示） ---------- */
/** 是否单阶段聚焦（仅请求 / 仅响应）：此时行头收紧、分区折叠与规则折叠合并 */
const singleLane = computed(() => props.laneView !== 'both');
const showRequest = computed(() => props.laneView !== 'response');
const showResponse = computed(() => props.laneView !== 'request');

/** 行头摘要文案：请求 = 启用数 / 配置数；响应 = Mock 数 · JS 数；分区停用明确标字 */
const requestSummaryText = computed(() => {
  const { request } = summary.value;
  if (!request.laneEnabled) return `${t('laneRequest')} · ${t('laneDisabled')}`;
  if (request.total === 0) return t('laneRequestUnconfigured');
  return `${t('laneRequest')} ${request.enabled}/${request.total}`;
});
const requestSummaryTitle = computed(() => {
  const { request } = summary.value;
  if (!request.laneEnabled) return `${t('laneRequest')} · ${t('laneOffNote')}`;
  return tf('ruleRequestSummary', { a: request.enabled, b: request.total });
});
const responseEmpty = computed(() => summary.value.response.enabled === 0 && summary.value.response.laneEnabled);
const responseSummaryText = computed(() => {
  const { response } = summary.value;
  if (!response.laneEnabled) return `${t('laneResponse')} · ${t('laneDisabled')}`;
  if (responseEmpty.value) return t('laneResponseUnconfigured');
  const modes = [`${t('mockBadge')} ${response.mocks}`];
  if (response.transforms) {
    modes.push(`${t('transformBadge')} ${response.transforms}`);
  }
  return `${t('laneResponse')} ${modes.join(' · ')}`;
});
const responseSummaryTitle = computed(() => {
  const { response } = summary.value;
  if (!response.laneEnabled) return `${t('laneResponse')} · ${t('laneOffNote')}`;
  return tf('ruleResponseSummary', { a: response.mocks, b: response.transforms });
});

/**
 * 单阶段模式下，唯一展示的分区摘要内联到 URL 行（URL 与请求/响应信息合并成一行）。
 * both 模式返回 null，行头保持原有两列布局不变。
 */
const inlineLane = computed<{
  kind: 'request' | 'response';
  cls: string;
  icon: string;
  text: string;
  title: string;
  off: boolean;
  empty: boolean;
} | null>(() => {
  if (!singleLane.value) return null;
  if (showRequest.value) {
    return {
      kind: 'request',
      cls: 'lane-request',
      icon: 'code',
      text: requestSummaryText.value,
      title: requestSummaryTitle.value,
      off: !summary.value.request.laneEnabled,
      empty: summary.value.request.total === 0,
    };
  }
  return {
    kind: 'response',
    cls: 'lane-response',
    icon: 'layers',
    text: responseSummaryText.value,
    title: responseSummaryTitle.value,
    off: !summary.value.response.laneEnabled,
    empty: responseEmpty.value,
  };
});
/** 执行失败提示的完整说明：哪个阶段、怎么处理的、为什么 */
const failureTitle = computed(() => {
  const failure = props.failure;
  if (!failure) return '';
  const phase =
    failure.phase === 'mock' ? t('phaseMock') : failure.phase === 'transform' ? t('phaseTransform') : t('phaseRequest');
  const outcome = failure.outcome === 'skipped' ? t('outcomeSkipped') : t('outcomeRolledBack');
  return `${t('ruleFailedTip')} · ${phase} · ${outcome} · ${failure.message} · ${failure.count} ${t('failureCount')} · ${failure.url}`;
});

/** 行头筛选入口：条数 = 「什么时候管」的条件数（0 时只留图标，不给噪音） */
const filterCount = computed(() => props.item.filters?.length ?? 0);
const filterTip = computed(() => t('filtersEntryTip') + ' · ' + t('filterCountTip') + ' ' + filterCount.value);
/** 窄屏时按触发器右侧可用空间收宽度，避免 popover 往左溢出被裁 */
const filterPopoverWidth = ref(360);
function measureFilterPopover(event: MouseEvent): void {
  const right = (event.currentTarget as HTMLElement).getBoundingClientRect().right;
  filterPopoverWidth.value = Math.max(260, Math.min(360, Math.round(right - 12)));
}
const pageFilterInvalid = computed(() => {
  const value = props.item.pageUrlFilter?.trim();
  return !!value && !isValidRegex(value);
});

function onFilterRows(rows: RuleFilter[]): void {
  if (props.readOnly) return;
  props.mutate(props.item, (rule) => {
    rule.filters = rows;
  });
}
function onFilterMode(mode: FilterMode): void {
  if (props.readOnly) return;
  props.mutate(props.item, (rule) => {
    rule.filterMode = mode;
  });
}
function onPageScope(value: string): void {
  if (props.readOnly) return;
  props.mutate(props.item, (rule) => {
    rule.pageUrlFilter = value;
  });
}

const method = computed(() => props.item.matchMethod || '*');
const methodClass = computed(() => ('method-' + (props.item.matchMethod || 'any')).toLowerCase());
/** 方法徽标说明：空值 = 任意方法（星号容易看不懂），否则标明当前锁定的方法 */
const methodTip = computed(() =>
  props.item.matchMethod ? t('filterFieldMethod') + ': ' + method.value : t('methodAnyTip'),
);
const alias = computed(() => props.item.alias || props.item.requestDes || '');
/**
 * 行头展示的路径：优先 sourceUrl（捕获时的完整 URL，带查询串），
 * 它比手写的 request 更完整。用户改过 request 后 sourceUrl 会被清空，
 * 那时自然回落到 request —— 不会出现「改完还显示旧路径」。
 */
/**
 * 「包含」类匹配（normal / contains / ncontains）存的是 URL 子串，展示成
 * `pathname + search` 既好看又等价；但 eq / neq 是**完整 URL 相等**，
 * regex 存的是**模式串**——把这两种也简化成路径再提交，规则会当场失效：
 *   eq   `https://api.x.com/v1/order?id=7` → 提交 `/v1/order?id=7` → 永不相等
 *   regex `https://api\.x\.com/v1/.*` → new URL() 解析出 `/.x/.com/v1/.*` → 模式被破坏
 * 就地编辑提交的值就是引擎要存的值：非「包含」类原样显示 request，所见即所存。
 */
const pathLikeMatch = computed(() => {
  const type = props.item.matchType || 'normal';
  return type !== 'eq' && type !== 'neq' && type !== 'regex';
});
const pathText = computed(() => {
  if (!pathLikeMatch.value) return props.item.request || '';
  const raw = props.item.sourceUrl || props.item.request || '';
  try {
    const url = new URL(raw);
    return url.pathname + url.search;
  } catch {
    return raw;
  }
});
/** 输入框失焦/回车提交；提交的是用户在框里看到的那个值（可能是路径，也可能是完整 URL） */
function setRuleOpen(value: boolean): void {
  if (props.readOnly) return;
  props.mutate(props.item, (rule) => {
    rule.open = value;
  });
}

function onPathCommit(event: Event): void {
  const next = (event.target as HTMLInputElement).value.trim();
  if (next === pathText.value) return;
  props.mutate(props.item, (rule) => {
    // 匹配 URL 改了，捕获时的完整 URL 就不再代表这条规则，行头不该继续显示旧路径
    if (rule.request !== next) {
      delete rule.sourceUrl;
    }
    rule.request = next;
  });
}
function onPathEscape(event: KeyboardEvent): void {
  const input = event.target as HTMLInputElement;
  input.value = pathText.value;
  input.blur();
}
function onAliasCommit(event: Event): void {
  const next = (event.target as HTMLInputElement).value.trim();
  if (next === alias.value) return;
  props.mutate(props.item, (rule) => {
    rule.alias = next;
    // 别名同步旧字段，保证导出/旧版本导入仍可读
    rule.requestDes = next;
  });
}
function onAliasEscape(event: KeyboardEvent): void {
  const input = event.target as HTMLInputElement;
  input.value = alias.value;
  input.blur();
}

const menuItems = computed(() => {
  if (props.readOnly) return [];
  return [
    { label: t('modalTitleMatchRequest'), key: 'edit', icon: () => h(AppIcon, { name: 'pencil', size: 14 }) },
    { label: t('copyRule'), key: 'duplicate', icon: () => h(AppIcon, { name: 'copy', size: 14 }) },
    { label: t('copyRuleToGroup'), key: 'copy-to-group', icon: () => h(AppIcon, { name: 'copy', size: 14 }) },
    { type: 'divider', key: 'd0' },
    { label: t('moveUp'), key: 'up', icon: () => h(AppIcon, { name: 'arrow-up', size: 14 }) },
    { label: t('moveDown'), key: 'down', icon: () => h(AppIcon, { name: 'arrow-down', size: 14 }) },
    { label: t('moveTop'), key: 'top', icon: () => h(AppIcon, { name: 'chevron-up', size: 14 }) },
    { label: t('moveBottom'), key: 'bottom', icon: () => h(AppIcon, { name: 'chevron-down', size: 14 }) },
    { type: 'divider', key: 'd1' },
    { label: t('deleteRule'), key: 'delete', icon: () => h(AppIcon, { name: 'trash', size: 14 }) },
  ];
});

function onSelect(key: string): void {
  if (key === 'edit') {
    emit('open-editor');
  } else if (key === 'duplicate') {
    emit('duplicate');
  } else if (key === 'copy-to-group') {
    emit('copy-to-group');
  } else if (key === 'delete') {
    emit('delete');
  } else {
    emit('move', key as 'up' | 'down' | 'top' | 'bottom');
  }
}

function onDragStart(event: DragEvent): void {
  if (props.readOnly) return;
  emit('drag-start', event);
}

function positionOf(event: DragEvent): 'before' | 'after' {
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return 'after';
  const rect = el.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

function onDragOver(event: DragEvent): void {
  if (props.readOnly) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = event.altKey || event.metaKey || event.ctrlKey ? 'copy' : 'move';
  }
  emit('drag-over', positionOf(event));
}

function onDrop(event: DragEvent): void {
  if (props.readOnly) return;
  event.preventDefault();
  emit('drop', positionOf(event), !!(event.altKey || event.metaKey || event.ctrlKey));
}
</script>
