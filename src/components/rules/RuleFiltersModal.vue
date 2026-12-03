<template>
  <n-modal :show="show" preset="card" :bordered="false" class="at-filters-modal"
           style="width:880px;max-width:96vw;" @update:show="(value: boolean) => emit('update:show', value)"
  >
    <template #header>
      <div class="at-filters-head">
        <AppIcon name="filter" :size="15" />
        <span>{{ t('filterTitle') }}</span>
        <code v-if="pathText" class="at-filters-path" :title="pathText">{{ pathText }}</code>
      </div>
    </template>

    <FilterListEditor
      v-model="filters"
      v-model:mode="mode"
      :readonly="readonly"
      :page-scope="false"
    />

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
import type { DefaultInterfaceObject, FilterMode, RuleFilter } from '../../types';
import { hasInvalidRegex } from '../../utils/rules/filter';
import { t } from '../../utils/i18n';
import FilterListEditor from './FilterListEditor.vue';
import AppIcon from '../ui/AppIcon.vue';

/**
 * 规则的「筛选」大列表弹层。
 * 行头只展示路径 + 别名，所有附加匹配条件都在这里维护。
 */
const props = defineProps<{
  show: boolean;
  rule: DefaultInterfaceObject | null;
  readonly?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'save', payload: { filters: RuleFilter[]; mode: FilterMode }): void;
}>();

const filters = ref<RuleFilter[]>([]);
const mode = ref<FilterMode>('all');

watch(
  () => [props.show, props.rule] as const,
  ([show, rule]) => {
    if (!show) return;
    filters.value = (rule?.filters ?? []).map((row) => ({ ...row }));
    mode.value = rule?.filterMode === 'any' ? 'any' : 'all';
  },
  { immediate: true },
);

const invalid = computed(() => hasInvalidRegex(filters.value));
const pathText = computed(() => props.rule?.sourceUrl || props.rule?.request || '');

function close(): void {
  emit('update:show', false);
}
function save(): void {
  if (invalid.value) return;
  emit('save', { filters: filters.value.map((row) => ({ ...row })), mode: mode.value });
  close();
}
</script>
