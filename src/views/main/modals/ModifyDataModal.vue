<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :title="t('modalTitleMatchRequest')"
    style="width: 760px; max-width: 96vw"
    :bordered="false"
  >
    <!--
      身份栏：别名 / 匹配方式 / 匹配 URL / 请求方法 / 筛选入口。
      这个弹窗只负责「什么时候管」；请求改写与响应方案都在规则行的两个分区里配置。
    -->
    <div class="ajax-tools-modal-identity is-match-rule">
      <div class="at-identity-primary">
        <n-dropdown trigger="click" :options="matchTypeOptions" @select="onMatchTypeSelect">
          <button
            type="button"
            class="at-filter-chip at-identity-match"
            :class="{ 'is-on': matchType !== 'normal' }"
            :title="matchTypeTitle"
          >
            <AppIcon name="filter" :size="11" />
            <span>{{ matchTypeLabel }}</span>
            <AppIcon name="chevron-down" :size="9" />
          </button>
        </n-dropdown>
        <n-input
          v-model:value="request"
          class="at-identity-url"
          size="small"
          spellcheck="false"
          :placeholder="t('matchingUrlPlaceholder')"
        >
          <template #prefix>
            <span class="at-identity-kicker">{{ t('matchedUrl') }}</span>
          </template>
        </n-input>
      </div>
      <p class="at-modal-hint at-match-url-hint">{{ t('matchUrlTip') }}</p>
      <div class="at-identity-secondary">
        <label class="at-identity-alias-field">
          <span class="at-identity-field-label">{{ t('aliasLabel') }}</span>
          <n-input v-model:value="alias" class="at-identity-alias" size="small" :placeholder="t('aliasPlaceholder')" />
        </label>
        <label class="at-identity-method-field">
          <span class="at-identity-field-label">{{ t('methodLabel') }}</span>
          <n-select
            v-model:value="matchMethod"
            class="at-identity-method"
            size="tiny"
            :title="matchMethodTitle"
            :options="methodOptions"
          />
        </label>
        <button
          type="button"
          class="at-filter-chip"
          :class="{ 'is-on': filters.length > 0 }"
          :title="`${t('filtersEntryTip')} · ${t('filterCountTip')} ${filters.length}`"
          :aria-label="t('filtersEntryTip')"
          @click="emit('open-filters', ruleKey)"
        >
          <AppIcon name="filter" :size="11" />
          <span v-if="filters.length">{{ filters.length }}</span>
        </button>
      </div>
    </div>

    <p class="at-modal-hint at-rule-settings-hint">{{ t('ruleSettingsHint') }}</p>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" @click="handleOk">{{ t('save') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import AppIcon from '../../../components/ui/AppIcon.vue';
import type { DefaultInterfaceObject, FilterMode, RuleFilter } from '../../../types';
import { HTTP_METHOD_MAP } from '@ajax-tools/rule-engine';
import { t } from '../../../utils/i18n';

/** 规则设置弹窗保存的内容：只包含“什么时候管”的字段 */
export interface ModifyDataModalOnSave {
  groupIndex: number;
  interfaceIndex: number;
  /** 规则稳定标识：用 key 定位，避免列表变化后数字下标失效导致保存丢失 */
  ruleKey: string;
  request: string;
  alias: string;
  matchType: string;
  matchMethod: string;
  pageUrlFilter: string;
  filters: RuleFilter[];
  filterMode: FilterMode;
}
interface OpenModalProps {
  groupIndex: number;
  interfaceIndex: number;
  ruleKey: string;
  request: string;
  /** 匹配配置 */
  alias?: string;
  matchType?: string;
  matchMethod?: string;
  pageUrlFilter?: string;
  filters?: RuleFilter[];
  filterMode?: FilterMode;
}

const emit = defineEmits<{
  (e: 'save', payload: ModifyDataModalOnSave): void;
  /** 打开「筛选条件」弹层：带规则 key，App.vue 据此定位规则 */
  (e: 'open-filters', ruleKey: string): void;
}>();

const visible = ref(false);
const groupIndex = ref(0);
const interfaceIndex = ref(0);
const ruleKey = ref('');
const request = ref('');
const alias = ref('');
const matchType = ref('normal');
const matchMethod = ref('');
const pageUrlFilter = ref('');
const filters = ref<RuleFilter[]>([]);
const filterMode = ref<FilterMode>('all');
/** 匹配方式的取值是引擎语义（@ajax-tools/rule-engine），只有标签走 i18n */
/*
 * 选项按**精确度从高到低**排：下拉列表本身就是那条规则的说明。
 * 注意优先级由规则在侧栏里的顺序决定（第一条命中胜出），匹配方式只决定“匹不匹配”。
 */
const methodOptions = computed(() => [
  { label: t('anyMethod'), value: '' },
  ...HTTP_METHOD_MAP.map((method) => ({ label: method, value: method })),
]);
const matchMethodTitle = computed(() =>
  matchMethod.value ? t('filterFieldMethod') + ': ' + matchMethod.value : t('methodAnyTip'),
);

/** 匹配方式的取值是引擎语义（@ajax-tools/rule-engine），只有标签走 i18n */
/*
 * 选项按**精确度从高到低**排（与 select.ts 的优先级同序）：
 * 下拉列表本身就是那条规则的说明，用户不用去 hover 才知道「等于会压过包含」。
 */
const matchTypeOptions = computed(() => [
  { label: t('filterOpEq'), key: 'eq' },
  { label: t('filterOpRegex'), key: 'regex' },
  { label: t('matchTypeContains'), key: 'normal' },
  { label: t('filterOpNeq'), key: 'neq' },
  { label: t('filterOpNcontains'), key: 'ncontains' },
]);
const matchTypeLabel = computed(
  () => matchTypeOptions.value.find((option) => option.key === matchType.value)?.label ?? t('matchTypeContains'),
);
/** 匹配方式的悬浮说明：标签 + 命中优先级规则，具体用法见输入框下方的 matchUrlTip */
const matchTypeTitle = computed(() => `${t('matchTypeLabel')} · ${t('matchPriorityTip')}`);

function onMatchTypeSelect(value: string): void {
  matchType.value = value;
}

/** 从规则对象打开：字段映射留在弹窗里，调用方不再逐个拼参数 */
function openForRule(rule: DefaultInterfaceObject, groupIndexValue: number, interfaceIndexValue: number): void {
  openModal({
    groupIndex: groupIndexValue,
    interfaceIndex: interfaceIndexValue,
    ruleKey: rule.key,
    request: rule.request,
    alias: rule.alias ?? rule.requestDes ?? '',
    matchType: rule.matchType,
    matchMethod: rule.matchMethod,
    pageUrlFilter: rule.pageUrlFilter ?? '',
    filters: (rule.filters ?? []).map((filter) => ({ ...filter })),
    filterMode: rule.filterMode ?? 'all',
  });
}

function openModal(p: OpenModalProps): void {
  groupIndex.value = p.groupIndex;
  interfaceIndex.value = p.interfaceIndex;
  ruleKey.value = p.ruleKey;
  request.value = p.request;
  alias.value = p.alias ?? '';
  matchType.value = p.matchType || 'normal';
  matchMethod.value = p.matchMethod ?? '';
  pageUrlFilter.value = p.pageUrlFilter ?? '';
  filters.value = (p.filters ?? []).map((filter) => ({ ...filter }));
  filterMode.value = p.filterMode === 'any' ? 'any' : 'all';
  visible.value = true;
}

function handleOk(): void {
  emit('save', {
    groupIndex: groupIndex.value,
    interfaceIndex: interfaceIndex.value,
    ruleKey: ruleKey.value,
    request: request.value,
    alias: alias.value,
    matchType: matchType.value,
    matchMethod: matchMethod.value,
    pageUrlFilter: pageUrlFilter.value,
    filters: filters.value.map((filter) => ({ ...filter })),
    filterMode: filterMode.value,
  });
  visible.value = false;
}

/**
 * 筛选条件已挪进独立的 RuleFiltersModal。
 * 那边保存后必须把结果同步回来（App.vue 调本方法），否则本弹窗再点保存时
 * 会用打开时的旧快照把刚编辑的条件覆盖掉。
 */
function setFilters(next: RuleFilter[], mode: FilterMode): void {
  filters.value = next.map((filter) => ({ ...filter }));
  filterMode.value = mode === 'any' ? 'any' : 'all';
}

defineExpose({ openModal, openForRule, setFilters });
</script>
