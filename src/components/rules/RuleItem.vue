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
    }"
  >
    <template #header>
      <div
        class="ajax-tools-rule-row1 at-rule-header"
        @dragover="onDragOver"
        @drop="onDrop"
      >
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
        <span class="at-rule-method" :class="methodClass" :title="methodTip">{{ method }}</span>
        <!--
          路径与别名就地可编辑：它们是最常改的两个字段，过去只有只读文本，
          要改必须打开弹窗再翻到「筛选」页，实际用起来就像「不能改」。
        -->
        <input
          v-if="!readOnly"
          class="at-rule-path at-inline-edit"
          :value="pathText"
          :title="t('matchingUrl')"
          :placeholder="t('matchingUrl')"
          spellcheck="false"
          @click.stop
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @keydown.esc="onPathEscape"
          @change="onPathCommit"
        />
        <span v-else class="at-rule-path" :title="item.sourceUrl || item.request">{{ pathText || '—' }}</span>
        <input
          v-if="!readOnly"
          class="at-rule-alias at-inline-edit"
          :value="alias"
          :title="t('aliasLabel')"
          :placeholder="t('aliasPlaceholder')"
          spellcheck="false"
          @click.stop
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @keydown.esc="onAliasEscape"
          @change="onAliasCommit"
        />
        <span class="at-rule-spacer"></span>
        <!--
          筛选入口：规则的「什么时候管」全在这里。必须 @click.stop——
          它在 n-collapse 的 header 里，不阻止冒泡就会顺带折叠/展开整行。
        -->
        <button
          type="button"
          class="at-filter-chip"
          :class="{ 'is-on': filterCount > 0 }"
          :title="filterTip"
          :aria-label="filterTip"
          @click.stop="onOpenFilters"
        >
          <AppIcon name="filter" :size="11" />
          <span v-if="filterCount">{{ filterCount }}</span>
        </button>
        <!--
          两个分区的摘要常驻行头：折叠着也能一眼看出这条规则“改不改请求、返不返回 Mock”。
          分区停用要明确标字；规则停用 / 最近执行失败也给文字，不只靠颜色。
        -->
        <span class="at-rule-chips">
          <span
            class="at-lane-chip lane-request"
            :class="{ 'is-off': !summary.request.laneEnabled, 'is-empty': summary.request.total === 0 }"
            :title="requestSummaryTitle"
            data-lane-chip="request"
          >
            <AppIcon name="code" :size="11" />
            <span>{{ requestSummaryText }}</span>
          </span>
          <span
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
          <span v-else-if="item.open === false" class="at-rule-state is-off" data-rule-disabled>{{ t('ruleDisabledLabel') }}</span>
        </span>
      </div>
    </template>

    <template #header-extra>
      <div class="at-rule-actions" @click.stop>
        <n-switch
          size="small"
          :value="item.open !== false"
          :disabled="readOnly"
          :title="t('enableRule')"
          @update:value="(value: boolean) => emit('update-field', 'open', value)"
        />
        <n-dropdown
          v-if="!readOnly"
          trigger="click"
          :options="menuItems"
          @select="onSelect"
        >
          <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
            <AppIcon name="more" />
          </button>
        </n-dropdown>
      </div>
    </template>

    <div class="at-rule-body">
      <RequestSchemeList
        :item="item"
        :schemes="requestSchemes"
        :lane-enabled="item.lanes?.request.enabled !== false"
        :readonly="readOnly"
        @toggle-lane="(v: boolean) => emit('toggle-lane', 'request', v)"
        @add="emit('add-request-scheme', item)"
        @edit="(id: string) => emit('open-request-scheme-editor', item, id)"
        @remove="(id: string) => emit('remove-request-scheme', item, id)"
        @duplicate="(id: string) => emit('duplicate-request-scheme', item, id)"
        @move="(id: string, placement: 'up' | 'down') => emit('move-request-scheme', item, id, placement)"
        @update="(id: string, patch) => emit('update-request-scheme', item, id, patch)"
      />
      <VariantList
        :item="item"
        :variants="variants"
        :lane-enabled="item.lanes?.response.enabled !== false"
        :readonly="readOnly"
        @add="emit('add-variant')"
        @remove="(id: string) => emit('remove-variant', id)"
        @duplicate="(id: string) => emit('duplicate-variant', id)"
        @copy-to-group="(id: string) => emit('copy-variant-to-group', id)"
        @move="(id: string, placement: 'up' | 'down') => emit('move-variant', id, placement)"
        @update-variant="(id: string, patch) => emit('update-variant', id, patch)"
        @update-binary="(id: string, payload) => emit('update-variant-binary', id, payload)"
        @clear-binary="(id: string) => emit('clear-variant-binary', id)"
        @format="(id: string) => emit('format-variant', id)"
        @open-variant-editor="(id: string) => emit('open-variant-editor', item, id)"
        @toggle-lane="(v: boolean) => emit('toggle-lane', 'response', v)"
      />
    </div>
  </n-collapse-item>
</template>

<script setup lang="ts">
import { computed, h } from 'vue';
import type { DefaultInterfaceObject, RequestScheme, ResponseVariant, RuleFailureRecord, RuleLanes } from '../../types';
import { normalizeRule } from '../../utils/rules/variant';
import { laneSummaryOf, requestSchemesOf } from '../../utils/rules/lanes';
import { t, tf } from '../../utils/i18n';
import AppIcon from '../ui/AppIcon.vue';

import RequestSchemeList from './RequestSchemeList.vue';
import VariantList from './VariantList.vue';

/**
 * 侧栏单条父规则 =「什么时候管」（匹配范围）+ 两个动作分区。
 *
 * 收起态展示「method + 捕获时的完整路径 + 别名 + 两个分区摘要」；展开后是「请求改写」与
 * 「响应处理」两张有序方案表。组件只发事件，不直接改存储（数据写入由 App.vue 统一负责）。
 */
const props = withDefaults(defineProps<{
  item: DefaultInterfaceObject;
  groupIndex: number;
  index: number;
  readOnly?: boolean;
  dragging?: boolean;
  /** 搜索时该行是否命中（父级统一判定） */
  visible?: boolean;
  dropIndicator?: 'before' | 'after' | null;
  /** 最近一次执行失败（storage.session 汇总，规则保存后清除） */
  failure?: RuleFailureRecord;
}>(), { readOnly: false, dragging: false, dropIndicator: null, visible: true, failure: undefined });

const emit = defineEmits<{
  (e: 'update-field', key: string, value: string | boolean): void;
  (e: 'toggle-lane', lane: keyof RuleLanes, value: boolean): void;
  (e: 'add-request-scheme', item: DefaultInterfaceObject): void;
  (e: 'remove-request-scheme', item: DefaultInterfaceObject, id: string): void;
  (e: 'duplicate-request-scheme', item: DefaultInterfaceObject, id: string): void;
  (e: 'move-request-scheme', item: DefaultInterfaceObject, id: string, placement: 'up' | 'down'): void;
  (e: 'update-request-scheme', item: DefaultInterfaceObject, id: string, patch: Partial<RequestScheme>): void;
  (e: 'open-request-scheme-editor', item: DefaultInterfaceObject, id: string): void;
  (e: 'open-editor'): void;
  (e: 'open-filters'): void;
  (e: 'delete'): void;
  (e: 'duplicate'): void;
  (e: 'copy-to-group'): void;
  (e: 'move', placement: 'up' | 'down' | 'top' | 'bottom'): void;
  (e: 'add-variant'): void;
  (e: 'remove-variant', id: string): void;
  (e: 'duplicate-variant', id: string): void;
  (e: 'copy-variant-to-group', id: string): void;
  (e: 'move-variant', id: string, placement: 'up' | 'down'): void;
  (e: 'update-variant', id: string, patch: Partial<ResponseVariant>): void;
  (e: 'update-variant-binary', id: string, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }): void;
  (e: 'clear-variant-binary', id: string): void;
  (e: 'format-variant', id: string): void;
  (e: 'open-variant-editor', item: DefaultInterfaceObject, id: string): void;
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
  return `${t('laneResponse')} ${t('mockBadge')} ${response.mocks} · ${t('transformBadge')} ${response.transforms}`;
});
const responseSummaryTitle = computed(() => {
  const { response } = summary.value;
  if (!response.laneEnabled) return `${t('laneResponse')} · ${t('laneOffNote')}`;
  return tf('ruleResponseSummary', { a: response.mocks, b: response.transforms });
});

/** 执行失败提示的完整说明：哪个阶段、怎么处理的、为什么 */
const failureTitle = computed(() => {
  const failure = props.failure;
  if (!failure) return '';
  const phase = failure.phase === 'mock' ? t('phaseMock') : failure.phase === 'transform' ? t('phaseTransform') : t('phaseRequest');
  const outcome = failure.outcome === 'skipped' ? t('outcomeSkipped') : t('outcomeRolledBack');
  return `${t('ruleFailedTip')} · ${phase} · ${outcome} · ${failure.message} · ${failure.count} ${t('failureCount')} · ${failure.url}`;
});

/** 行头筛选入口：条数 = 「什么时候管」的条件数（0 时只留图标，不给噪音） */
const filterCount = computed(() => props.item.filters?.length ?? 0);
const filterTip = computed(() => t('filtersEntryTip') + ' · ' + t('filterCountTip') + ' ' + filterCount.value);

const method = computed(() => props.item.matchMethod || '*');
const methodClass = computed(() => ('method-' + (props.item.matchMethod || 'any')).toLowerCase());
/** 方法徽标说明：空值 = 任意方法（星号容易看不懂），否则标明当前锁定的方法 */
const methodTip = computed(() => props.item.matchMethod ? t('filterFieldMethod') + ': ' + method.value : t('methodAnyTip'));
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
  } catch { return raw; }
});

/** 输入框失焦/回车提交；提交的是用户在框里看到的那个值（可能是路径，也可能是完整 URL） */
function onPathCommit(event: Event): void {
  const next = (event.target as HTMLInputElement).value.trim();
  if (next === pathText.value) return;
  emit('update-field', 'request', next);
}
function onPathEscape(event: KeyboardEvent): void {
  const input = event.target as HTMLInputElement;
  input.value = pathText.value;
  input.blur();
}
function onAliasCommit(event: Event): void {
  const next = (event.target as HTMLInputElement).value.trim();
  if (next === alias.value) return;
  emit('update-field', 'alias', next);
  // 别名同步旧字段，保证导出/旧版本导入仍可读
  emit('update-field', 'requestDes', next);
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
  if (key === 'edit') emit('open-editor');
  else if (key === 'duplicate') emit('duplicate');
  else if (key === 'copy-to-group') emit('copy-to-group');
  else if (key === 'delete') emit('delete');
  else emit('move', key as 'up' | 'down' | 'top' | 'bottom');
}

/** 筛选入口：只读时不弹窗（弹窗本身也按只读渲染，但没必要给一次空白交互） */
function onOpenFilters(): void {
  if (props.readOnly) return;
  emit('open-filters');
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
  if (event.dataTransfer) event.dataTransfer.dropEffect = (event.altKey || event.metaKey || event.ctrlKey) ? 'copy' : 'move';
  emit('drag-over', positionOf(event));
}

function onDrop(event: DragEvent): void {
  if (props.readOnly) return;
  event.preventDefault();
  emit('drop', positionOf(event), !!(event.altKey || event.metaKey || event.ctrlKey));
}

</script>
