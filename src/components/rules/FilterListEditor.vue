<template>
  <div class="at-filter-list" :class="{ 'is-readonly': readonly, 'is-compact': compact }">
    <div v-if="!modelValue.length" class="at-filter-empty">
      <AppIcon name="filter" :size="13" />
      <span>{{ emptyText || t('filterEmpty') }}</span>
    </div>

    <div
      v-for="(row, index) in modelValue"
      :key="row.id || index"
      class="at-filter-row"
      :class="{ 'is-invalid': isInvalidRegex(row) }"
      :data-filter-id="row.id"
    >
      <n-select
        class="at-filter-field"
        :size="fieldSize"
        :value="row.field"
        :options="fieldOptions"
        :disabled="readonly"
        @update:value="(value: FilterField) => onFieldChange(index, value)"
      />
      <n-input
        v-if="needsKey(row.field)"
        class="at-filter-key"
        :size="fieldSize"
        :value="row.key ?? ''"
        :placeholder="keyPlaceholder(row.field)"
        :disabled="readonly"
        spellcheck="false"
        @update:value="(value: string) => patch(index, { key: value })"
      />
      <n-select
        class="at-filter-op"
        :size="fieldSize"
        :value="row.op"
        :options="opOptions(row.field)"
        :disabled="readonly"
        @update:value="(value: FilterOp) => patch(index, { op: value })"
      />
      <span v-if="!needsValue(row.op)" class="at-filter-novalue">{{ t('filterNoValue') }}</span>
      <n-select
        v-else-if="row.field === 'method'"
        class="at-filter-value"
        :size="fieldSize"
        :value="row.value"
        :options="methodOptions"
        :disabled="readonly"
        @update:value="(value: string) => patch(index, { value })"
      />
      <n-select
        v-else-if="row.field === 'protocol'"
        class="at-filter-value"
        :size="fieldSize"
        :value="row.value"
        :options="protocolOptions"
        :disabled="readonly"
        @update:value="(value: string) => patch(index, { value })"
      />
      <n-input
        v-else
        class="at-filter-value"
        :size="fieldSize"
        :value="row.value"
        :placeholder="row.op === 'regex' ? '/pattern/i' : 'value'"
        :status="isInvalidRegex(row) ? 'error' : undefined"
        :disabled="readonly"
        spellcheck="false"
        @update:value="(value: string) => patch(index, { value })"
      />
      <button
        v-if="!readonly"
        type="button"
        class="at-filter-remove"
        :title="t('deleteRule')"
        @click="removeRow(index)"
      >
        <AppIcon name="close" :size="12" />
      </button>
    </div>

    <div v-if="invalidCount" class="at-filter-warn">{{ t('filterInvalidRegex') }}</div>

    <!-- 一行搞定：组合方式 + 添加按钮。说明文字挪到 hover title，
         两行说明文字（组合方式提示 + 条件说明）在弹层里太占地方 -->
    <div class="at-filter-foot">
      <n-radio-group
        class="at-filter-mode"
        :size="fieldSize"
        :value="mode"
        :disabled="readonly"
        :title="mode === 'any' ? t('filterAnyHint') : t('filterHint')"
        @update:value="onModeChange"
      >
        <n-radio value="all">{{ t('filterAllShort') }}</n-radio>
        <n-radio value="any">{{ t('filterAnyShort') }}</n-radio>
      </n-radio-group>
      <span class="at-rule-spacer"></span>
      <button v-if="!readonly" type="button" class="at-filter-add" @click="addRow">
        <AppIcon name="plus" :size="12" />
        <span>{{ t('filterAdd') }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { FilterField, FilterMode, FilterOp, RuleFilter } from '../../types';
import { FILTER_FIELDS, PAGE_FILTER_FIELDS, FILTER_OPS, KEYED_FIELDS, VALUELESS_OPS } from '@ajax-tools/rule-engine';
import { HTTP_METHOD_MAP } from '@ajax-tools/rule-engine';
import { t, type MessageKey } from '../../utils/i18n';
import AppIcon from '../ui/AppIcon.vue';

/**
 * 筛选条件大列表（规则级 / 组级共用）。
 *
 * 一行 = 字段 + 取值 key（部分字段需要）+ 关系 + 值。
 * 只负责编辑，不做隐式格式化；所有赋值都通过 update:modelValue 上抛，
 * 父组件决定存到 rule.filters 还是 group.filter（组件保持可整体复用）。
 */
const props = withDefaults(
  defineProps<{
    modelValue: RuleFilter[];
    mode?: FilterMode;
    /** 组规则：只提供页面 URL / 协议两个字段 */
    pageScope?: boolean;
    readonly?: boolean;
    /** 紧凑模式（嵌在 popover 里时隐藏说明文字） */
    compact?: boolean;
    /**
     * 可选字段白名单：默认全部字段；变体条件只传请求阶段可判定的字段
     * （VARIANT_FILTER_FIELDS）。pageScope 时忽略本项，固定用 PAGE_FILTER_FIELDS。
     */
    fields?: FilterField[];
    /**
     * 空态文案。默认那句「仅按路径匹配」说的是**规则级筛选**；
     * 变体条件用它就是错的——变体无条件 = 永远命中的兜底，跟路径匹配无关。
     */
    emptyText?: string;
  }>(),
  { mode: 'all', pageScope: false, readonly: false, compact: false, fields: () => FILTER_FIELDS, emptyText: '' },
);

/** 紧凑档（内联在变体卡片里）用 naive 最小控件，宽松档保持 small */
const fieldSize = computed(() => (props.compact ? 'tiny' : 'small'));

const emit = defineEmits<{
  (e: 'update:modelValue', value: RuleFilter[]): void;
  (e: 'update:mode', value: FilterMode): void;
}>();

const FIELD_LABEL: Record<FilterField, MessageKey> = {
  url: 'filterFieldUrl',
  method: 'filterFieldMethod',
  protocol: 'filterFieldProtocol',
  header: 'filterFieldHeader',
  query: 'filterFieldQuery',
  body: 'filterFieldBody',
  status: 'filterFieldStatus',
  host: 'filterFieldHost',
  path: 'filterFieldPath',
  hash: 'filterFieldHash',
};
const OP_LABEL: Record<FilterOp, MessageKey> = {
  eq: 'filterOpEq',
  neq: 'filterOpNeq',
  contains: 'filterOpContains',
  ncontains: 'filterOpNcontains',
  gt: 'filterOpGt',
  lt: 'filterOpLt',
  regex: 'filterOpRegex',
  starts: 'filterOpStarts',
  ends: 'filterOpEnds',
  exists: 'filterOpExists',
  nexists: 'filterOpNexists',
};

/** 页面范围只列 URL 维度；规则条件默认全部字段，变体条件由父级传白名单 */
const fieldList = computed<FilterField[]>(() => (props.pageScope ? PAGE_FILTER_FIELDS : props.fields));
const fieldOptions = computed(() => fieldList.value.map((field) => ({ label: t(FIELD_LABEL[field]), value: field })));
const methodOptions = HTTP_METHOD_MAP.map((method) => ({ label: method, value: method }));
const protocolOptions = computed(() =>
  props.pageScope
    ? [
        { label: 'HTTP', value: 'http' },
        { label: 'HTTPS', value: 'https' },
      ]
    : [
        { label: 'HTTP', value: 'http' },
        { label: 'Fetch', value: 'fetch' },
        { label: 'XHR', value: 'xhr' },
        { label: 'SSE', value: 'sse' },
        { label: 'WS', value: 'ws' },
      ],
);

function needsKey(field: FilterField): boolean {
  return KEYED_FIELDS.includes(field);
}

/** 存在性关系不需要填值：?debug 这种参数没有值可比 */
function needsValue(op: FilterOp): boolean {
  return !VALUELESS_OPS.includes(op);
}

function opOptions(field: FilterField) {
  return FILTER_OPS[field].map((op) => ({ label: t(OP_LABEL[op]), value: op }));
}

function keyPlaceholder(field: FilterField): string {
  if (field === 'header') return 'content-type';
  if (field === 'query') return 'page';
  return 'a.b[0].c';
}

function isInvalidRegex(row: RuleFilter): boolean {
  if (row.op !== 'regex') return false;
  try {
    const src = String(row.value ?? '').trim();
    const parts = src.match(/^\/(.*?)\/([gimsuy]*)$/);
    if (parts) {
      new RegExp(parts[1]!, parts[2]);
    } else {
      new RegExp(src);
    }
    return false;
  } catch {
    return true;
  }
}

function patch(index: number, next: Partial<RuleFilter>): void {
  const rows = props.modelValue.map((row) => ({ ...row }));
  const row = rows[index];
  if (!row) return;
  Object.assign(row, next);
  emit('update:modelValue', rows);
}

function onFieldChange(index: number, field: FilterField): void {
  const rows = props.modelValue.map((row) => ({ ...row }));
  const row = rows[index];
  if (!row) return;
  row.field = field;
  if (!needsKey(field)) {
    row.key = '';
  }
  row.op = FILTER_OPS[field][0]!;
  if (field === 'method' && !/^[A-Z]+$/.test(row.value)) {
    row.value = 'GET';
  }
  if (field === 'protocol' && !row.value) {
    row.value = 'http';
  }
  if (field === 'status' && !row.value) {
    row.value = '200';
  }
  emit('update:modelValue', rows);
}

function addRow(): void {
  if (props.readonly) return;
  // 默认字段取白名单第一项：pageScope 的白名单里没有 url，
  // 造出 field:'url' 的行既不在下拉选项里（显示空白），又会被 sanitizePageFilters 丢弃
  const field: FilterField = fieldList.value[0] ?? 'url';
  const row: RuleFilter = {
    id: 'f-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    field,
    op: FILTER_OPS[field][0]!,
    value: '',
  };
  emit('update:modelValue', [...props.modelValue, row]);
}

function removeRow(index: number): void {
  if (props.readonly) return;
  emit(
    'update:modelValue',
    props.modelValue.filter((_, i) => i !== index),
  );
}

function onModeChange(mode: FilterMode): void {
  if (props.readonly) return;
  emit('update:mode', mode);
}

/** 有非法正则的条件数（>0 时在底部提示，保存按钮由父组件禁用） */
const invalidCount = computed(() => props.modelValue.filter((row) => isInvalidRegex(row)).length);
</script>
