<template>
  <n-modal
    :show="show"
    preset="card"
    :bordered="false"
    class="at-filters-modal"
    style="width: 880px; max-width: 96vw"
    @update:show="(value: boolean) => emit('update:show', value)"
  >
    <template #header>
      <div class="at-filters-head">
        <AppIcon name="filter" :size="15" />
        <span>{{ t('whenActive') }}</span>
        <code v-if="pathText" class="at-filters-path" :title="pathText">{{ pathText }}</code>
      </div>
    </template>

    <!-- 副标题：说清「不满足时什么都不会发生」，避免用户以为筛选是「返回什么」 -->
    <p class="at-scope-hint">{{ t('gateHint') }}</p>

    <FilterListEditor
      v-model="filters"
      v-model:mode="mode"
      :readonly="readonly"
      :page-scope="false"
      :fields="VARIANT_FILTER_FIELDS"
    />

    <!-- 条目级页面范围：低频需求，默认折叠，避免和筛选条件抢注意力 -->
    <details class="at-scope-advanced" :open="!!pageScope">
      <summary>{{ t('pageScopeAdvanced') }}</summary>
      <p class="at-scope-hint">{{ t('pageScopeAdvancedHint') }}</p>
      <n-input
        size="small"
        :value="pageScope"
        :placeholder="t('pageFilterPlaceholder')"
        :disabled="readonly"
        @update:value="onPageScope"
      />
    </details>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <span v-if="invalid" class="at-filters-invalid">{{ t('filterInvalidRegex') }}</span>
        <n-button size="small" @click="close">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" :disabled="invalid" @click="save">{{ t('save') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { DefaultInterfaceObject, FilterMode, RuleFilter } from '../../../types';
import { hasInvalidRegex, VARIANT_FILTER_FIELDS } from '@ajax-tools/rule-engine';
import { t } from '../../../utils/i18n';
import FilterListEditor from '../../../components/rules/FilterListEditor.vue';
import AppIcon from '../../../components/ui/AppIcon.vue';

/**
 * 规则的筛选大列表弹层 —— 「什么时候管」。
 * 行头只展示路径 + 别名，所有附加匹配条件都在这里维护；
 * 返回什么由响应表（VariantList）负责，两者职责不重叠。
 */
const props = defineProps<{
  show: boolean;
  rule: DefaultInterfaceObject | null;
  readonly?: boolean;
  /** 条目级页面 URL 正则：只有当前访问页面命中才拦截这条规则（空 = 不限） */
  pageUrlFilter?: string;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'save', payload: { filters: RuleFilter[]; mode: FilterMode; pageUrlFilter: string }): void;
}>();

const filters = ref<RuleFilter[]>([]);
const mode = ref<FilterMode>('all');
/** 本地草稿：保存时才随 filters/mode 一起上抛（不直接改 props） */
const pageScope = ref('');

watch(
  () => [props.show, props.rule, props.pageUrlFilter] as const,
  ([show, rule, pageUrl]) => {
    if (!show) return;
    filters.value = (rule?.filters ?? []).map((row) => ({ ...row }));
    mode.value = rule?.filterMode === 'any' ? 'any' : 'all';
    pageScope.value = pageUrl ?? '';
  },
  { immediate: true },
);

const invalid = computed(() => hasInvalidRegex(filters.value));
const pathText = computed(() => props.rule?.sourceUrl || props.rule?.request || '');

function onPageScope(value: string): void {
  if (props.readonly) return;
  pageScope.value = value;
}

function close(): void {
  emit('update:show', false);
}
function save(): void {
  if (invalid.value) return;
  emit('save', {
    filters: filters.value.map((row) => ({ ...row })),
    mode: mode.value,
    pageUrlFilter: pageScope.value.trim(),
  });
  close();
}
</script>
