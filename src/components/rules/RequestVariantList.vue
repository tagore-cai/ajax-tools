<template>
  <div ref="root" class="at-req-variants">
    <div v-if="variants.length > 1" class="at-variant-order">
      <span>{{ t('responseOrder') }}</span>
      <span>{{ t('responseOrderHint') }}</span>
    </div>

    <div
      v-for="(variant, index) in variants"
      :key="variant.id"
      class="at-req-variant"
      :class="{ 'is-off': variant.open === false }"
      :data-request-variant-id="variant.id"
    >
      <div class="at-variant-head">
        <span class="at-variant-index">{{ index + 1 }}</span>
        <input
          class="at-variant-name"
          :value="variant.name ?? ''"
          :placeholder="t('requestVariantName')"
          :disabled="readonly"
          spellcheck="false"
          @input="onField(variant, 'name', ($event.target as HTMLInputElement).value)"
        />
        <span class="at-rule-spacer"></span>
        <n-switch
          size="small"
          :value="variant.open !== false"
          :disabled="readonly"
          :title="t('enableVariant')"
          @update:value="(v: boolean) => onField(variant, 'open', v)"
        />
        <n-dropdown
          v-if="!readonly"
          trigger="click"
          :options="menuOptions(index)"
          @select="(key: string) => onMenuSelect(key, variant)"
        >
          <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
            <AppIcon name="more" />
          </button>
        </n-dropdown>
      </div>

      <!-- 条件：请求阶段求值，基于原始请求 -->
      <div class="at-variant-conds">
        <template v-if="variant.conditions.length">
          <span v-for="row in variant.conditions" :key="row.id" class="at-cond-chip">{{ conditionLabel(row) }}</span>
          <span v-if="variant.conditions.length > 1" class="at-cond-mode">
            {{ variant.conditionMode === 'any' ? t('condModeAny') : t('condModeAll') }}
          </span>
        </template>
        <span v-else class="at-cond-static">{{ t('requestVariantCondEmpty') }}</span>
        <button
          v-if="!readonly"
          type="button"
          class="at-cond-edit"
          :class="{ 'is-open': !!openCond[variant.id] }"
          :aria-expanded="!!openCond[variant.id]"
          @click="toggleCond(variant)"
        >
          <AppIcon name="filter" :size="11" />
          <span>{{ variant.conditions.length ? t('editConditions') : t('addCondition') }}</span>
        </button>
      </div>
      <div v-if="openCond[variant.id]" class="at-cond-panel">
        <FilterListEditor
          :model-value="variant.conditions"
          :mode="variant.conditionMode ?? 'all'"
          :fields="VARIANT_FILTER_FIELDS"
          :empty-text="t('requestVariantCondEmpty')"
          compact
          :readonly="readonly"
          @update:model-value="(rows: RuleFilter[]) => onField(variant, 'conditions', rows)"
          @update:mode="(mode: FilterMode) => onField(variant, 'conditionMode', mode)"
        />
      </div>

      <div class="at-req-fields">
        <label class="at-req-field">
          <span class="at-variant-foot-label">{{ t('requestRewriteUrl') }}</span>
          <input
            class="at-req-input"
            :value="variant.replacementUrl ?? ''"
            :placeholder="item.request || 'https://…'"
            :disabled="readonly"
            spellcheck="false"
            @input="onField(variant, 'replacementUrl', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label class="at-req-field at-req-field-method">
          <span class="at-variant-foot-label">{{ t('requestRewriteMethod') }}</span>
          <n-select
            size="tiny"
            :value="variant.replacementMethod ?? ''"
            :options="METHOD_OPTIONS"
            :disabled="readonly"
            @update:value="(next: string) => onField(variant, 'replacementMethod', next)"
          />
        </label>
        <label class="at-req-field at-req-field-wide">
          <span class="at-variant-foot-label">{{ t('requestRewriteHeaders') }}</span>
          <textarea
            class="at-variant-headers"
            :value="variant.headers ?? ''"
            :placeholder="t('requestRewriteHeadersHint')"
            :disabled="readonly"
            spellcheck="false"
            rows="1"
            @input="onField(variant, 'headers', ($event.target as HTMLTextAreaElement).value)"
          ></textarea>
        </label>
      </div>

      <CodeEditor
        :model-value="variant.requestPayloadText ?? ''"
        language="javascript"
        :height="96"
        :readonly="readonly"
        :placeholder="t('requestRewriteBodyHint')"
        @update:model-value="(value: string) => onField(variant, 'requestPayloadText', value)"
      />
    </div>

    <p v-if="!variants.length" class="at-req-empty">{{ t('channelRequestEmpty') }}</p>

    <button v-if="!readonly" type="button" class="at-variant-add" @click="emit('add')">
      <AppIcon name="plus" :size="13" />
      <span>{{ t('addRequestVariant') }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import type { DropdownDividerOption, DropdownOption } from 'naive-ui';
import type { DefaultInterfaceObject, FilterMode, RequestVariant, RuleFilter } from '../../types';
import AppIcon from '../ui/AppIcon.vue';
import FilterListEditor from './FilterListEditor.vue';
import CodeEditor from '../editor/CodeEditor.vue';
import { t, type MessageKey } from '../../utils/i18n';
import { VARIANT_FILTER_FIELDS } from '../../utils/rules/filter';

/**
 * 请求变体列表 = 一张「从上往下 = 优先级从高到低」的请求改写表。
 *
 * 与响应变体的差别（刻意保留，不是漏做）：
 *   1. 没有兜底概念：请求侧只需要「要不要改」，没命中就原样发出去，不需要地板行。
 *   2. 没有类型 / 状态码 / 响应头：这些属于响应，不属于请求。
 *   3. 条件编辑器直接内联展开，不套浮层：请求变体通常只有 1-2 条，
 *      浮层反而多点一次；响应侧条件多、需要浮层避免撑高，才保留那种做法。
 */
const props = defineProps<{
  item: DefaultInterfaceObject;
  variants: RequestVariant[];
  readonly?: boolean;
}>();

const emit = defineEmits<{
  (e: 'add'): void;
  (e: 'remove', id: string): void;
  (e: 'duplicate', id: string): void;
  (e: 'move', id: string, placement: 'up' | 'down'): void;
  (e: 'update-variant', id: string, patch: Partial<RequestVariant>): void;
}>();

const root = ref<HTMLElement | null>(null);
const openCond = ref<Record<string, boolean>>({});

const METHOD_OPTIONS = ['', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((value) => ({
  label: value || t('requestMethodUnchanged'),
  value,
}));

const FIELD_LABEL: Record<string, MessageKey> = {
  url: 'filterFieldUrl', method: 'filterFieldMethod', protocol: 'filterFieldProtocol',
  header: 'filterFieldHeader', query: 'filterFieldQuery', body: 'filterFieldBody',
  status: 'filterFieldStatus', host: 'filterFieldHost', path: 'filterFieldPath', hash: 'filterFieldHash',
};
const OP_LABEL: Record<string, MessageKey> = {
  eq: 'filterOpEq', neq: 'filterOpNeq', contains: 'filterOpContains', ncontains: 'filterOpNcontains',
  gt: 'filterOpGt', lt: 'filterOpLt', regex: 'filterOpRegex',
  starts: 'filterOpStarts', ends: 'filterOpEnds', exists: 'filterOpExists', nexists: 'filterOpNexists',
};

function conditionLabel(row: RuleFilter): string {
  const field = FIELD_LABEL[row.field] ? t(FIELD_LABEL[row.field]!) : row.field;
  const op = OP_LABEL[row.op] ? t(OP_LABEL[row.op]!) : row.op;
  const head = row.key ? field + '.' + row.key : field;
  if (row.op === 'exists' || row.op === 'nexists') return head + ' ' + op;
  return head + ' ' + op + ' ' + (row.value || '—');
}

function toggleCond(variant: RequestVariant): void {
  openCond.value = { ...openCond.value, [variant.id]: !openCond.value[variant.id] };
}

function menuOptions(index: number): Array<DropdownOption | DropdownDividerOption> {
  return [
    { label: t('duplicateVariant'), key: 'duplicate', disabled: props.variants.length >= 20 },
    { label: t('moveUp'), key: 'up', disabled: index === 0 },
    { label: t('moveDown'), key: 'down', disabled: index === props.variants.length - 1 },
    { type: 'divider', key: 'd' },
    { label: t('deleteVariant'), key: 'remove', disabled: props.variants.length <= 1 },
  ];
}

function onMenuSelect(key: string, variant: RequestVariant): void {
  if (key === 'duplicate') emit('duplicate', variant.id);
  else if (key === 'remove') emit('remove', variant.id);
  else if (key === 'up' || key === 'down') emit('move', variant.id, key);
}

function onField(variant: RequestVariant, key: keyof RequestVariant, value: unknown): void {
  if (props.readonly) return;
  emit('update-variant', variant.id, { [key]: value } as Partial<RequestVariant>);
}
</script>
