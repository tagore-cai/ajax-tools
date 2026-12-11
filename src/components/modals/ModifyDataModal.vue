<template>
  <n-modal v-model:show="visible" preset="card" :title="t('modalTitleMatchRequest')" style="width:96%;max-width:1040px;" :bordered="false">
    <!--
      身份栏：别名 / 匹配方式 / 匹配 URL / 请求方法 / 类型 / 筛选入口。
      响应数据（响应体、类型、状态码、响应头）已整体移到侧栏的响应变体表，
      这个弹窗只负责「匹配 + 请求改写」，所以不再需要页签。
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
          :placeholder="t('matchingUrl')"
        >
          <template #prefix>
            <span class="at-identity-kicker">{{ t('matchedUrl') }}</span>
          </template>
        </n-input>

      </div>
      <div class="at-identity-secondary">
        <label class="at-identity-alias-field">
          <span class="at-identity-field-label">{{ t('aliasLabel') }}</span>
          <n-input
            v-model:value="alias"
            class="at-identity-alias"
            size="small"
            :placeholder="t('aliasPlaceholder')"
          />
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
        <span class="at-kind-badge" :class="`kind-${currentRuleKind === 'binary' ? 'bin' : currentRuleKind}`">
          {{ RULE_KIND_LABEL[currentRuleKind] }}
        </span>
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

    <!--
      请求头覆写：整个弹窗只有一个 Monaco 实例（多实例创建 worker 会死锁主线程），
      而且不再用 tab 切换编辑器内容 —— 这里只编辑 headersText。
    -->
    <section class="at-ve-section">
      <div class="at-ve-label">
        <span>{{ t('requestHeadersLabel') }}</span>
        <button type="button" class="at-help-tip" :title="t('requestHeadersHint')" :aria-label="t('requestHeadersHint')">
          <AppIcon name="help" :size="13" />
        </button>
      </div>
      <MonacoEditor
        language="json"
        :language-select-options="[]"
        :text="headersText"
        :examples="HEADERS_EXAMPLES"
        :editor-height="132"
        @didChangeContent="(value: string) => (headersText = value)"
        @save="handleOk"
      />
    </section>

    <!--
      ▸ 真实请求改写：自绘 disclosure（button + chevron + v-show），默认收起。
      流式（SSE / WebSocket）与二进制规则的响应直接由 mock 返回、不会发真实请求，
      所以整块禁用，但提示保持可见（collapse 会让提示一起消失）。
    -->
    <section class="at-ve-section">
      <div class="at-ve-label">
        <button
          type="button"
          class="at-editor-btn at-rewrite-toggle"
          :aria-expanded="rewriteOpen"
          :title="t('requestRewrite')"
          @click="rewriteOpen = !rewriteOpen"
        >
          <AppIcon :name="rewriteOpen ? 'chevron-down' : 'chevron-right'" :size="12" />
          <span class="at-editor-btn-label">{{ t('requestRewrite') }}</span>
        </button>
        <span v-if="rewriteDisabled" class="at-ve-hint">{{ t('requestRewriteHint') }}</span>
        <span v-else-if="multiRequestVariants" class="at-ve-hint">{{ t('requestRewriteMultiHint') }}</span>
      </div>
      <div v-show="rewriteOpen" class="at-rewrite" :class="{ 'is-disabled': rewriteDisabled }">
        <div class="ajax-tools-field">
          <span class="ajax-tools-field-label">{{ t('replacementUrl') }}</span>
          <n-input
            v-model:value="replacementUrl"
            size="small"
            spellcheck="false"
            :disabled="rewriteLocked"
            :placeholder="t('replaceUrlPlaceholder')"
          />
        </div>
        <div class="ajax-tools-field">
          <span class="ajax-tools-field-label">{{ t('replacementMethod') }}</span>
          <n-select
            v-model:value="replacementMethod"
            size="small"
            style="width:132px;flex:none;"
            :disabled="rewriteLocked"
            :options="methodOptions"
          />
        </div>
        <div class="at-ve-label">{{ t('payloadRewrite') }}</div>
        <textarea
          v-model="requestPayloadText"
          class="at-ve-headers-input"
          rows="3"
          spellcheck="false"
          style="min-height:56px;"
          :disabled="rewriteLocked"
        ></textarea>
        <p class="at-modal-hint" style="margin:6px 0 0;">{{ t('payloadRewriteHint') }}</p>
      </div>
    </section>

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
import MonacoEditor from '../editor/MonacoEditor.vue';
import AppIcon from '../ui/AppIcon.vue';
import type { BinaryMetaInfo, FilterMode, RuleFilter } from '../../types';
import { HTTP_METHOD_MAP } from '../../utils/rules/constants';
import { HEADERS_EXAMPLES } from '../../utils/rules/examples';
import { ruleKindOf, RULE_KIND_LABEL } from '../../utils/rules/kind';
import { t } from '../../utils/i18n';

export interface ModifyDataModalOnSave {
  groupIndex: number;
  interfaceIndex: number;
  /** 规则稳定标识：用 key 定位，避免列表变化后数字下标失效导致保存丢失 */
  ruleKey: string;
  request: string;
  replacementMethod: string;
  replacementUrl: string;
  headersEditorValue: string;
  requestPayloadEditorValue: string;
  /**
   * 响应侧字段：本弹窗不再编辑（入口在侧栏的响应变体表），
   * 但必须把打开时拿到的原值发回去 —— 传 undefined 会把别的入口刚写的改动冲掉。
   */
  replacementStatusCode: string;
  responseEditorValue: string;
  language: string;
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  sseKeepOpen: boolean;
  streamKind?: 'ws' | 'sse';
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
  replacementMethod: string;
  replacementUrl: string;
  replacementStatusCode: string;
  headersText: string;
  requestPayloadText: string;
  /** 匹配配置 */
  alias?: string;
  matchType?: string;
  matchMethod?: string;
  pageUrlFilter?: string;
  filters?: RuleFilter[];
  filterMode?: FilterMode;
  /** 响应侧原值：只透传，不在本弹窗编辑 */
  responseLanguage: string;
  responseText: string;
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  streamKind?: 'ws' | 'sse';
  sseKeepOpen?: boolean;
  /** 请求变体数量：>1 时弹窗的请求改写区锁定（真相在侧栏变体表） */
  requestVariantCount?: number;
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
const replacementMethod = ref('');
const replacementUrl = ref('');
const headersText = ref('');
const requestPayloadText = ref('');
const rewriteOpen = ref(false);
/** 响应侧原值：本弹窗只透传，不编辑 */
const replacementStatusCode = ref('200');
const responseLanguage = ref('json');
const responseText = ref('');
const binaryKey = ref<string | undefined>(undefined);
const binaryMeta = ref<BinaryMetaInfo | undefined>(undefined);
const streamKind = ref<'ws' | 'sse' | undefined>(undefined);
const sseKeepOpen = ref(false);
const requestVariantCount = ref<number>(0);

/** 类型判定与引擎同源（utils/rules/kind.ts），只用于徽标与「真实请求改写」是否可用 */
const currentRuleKind = computed(() => ruleKindOf({
  streamKind: streamKind.value,
  language: responseLanguage.value,
  binaryKey: binaryKey.value,
}));

/** 流式 / 二进制响应直接由 mock 返回，不会发送真实请求：整块禁用，但提示保持可见 */
const rewriteDisabled = computed(() => currentRuleKind.value !== 'http');

/**
 * 多请求变体时弹窗不再拥有请求改写（真相在侧栏的变体表里）。
 * 单变体 / 无变体才由弹窗写回，避免「弹窗改 A 变体、侧栏配了 B 变体」互相覆盖。
 */
const multiRequestVariants = computed(() => (requestVariantCount.value ?? 0) > 1);
const rewriteLocked = computed(() => rewriteDisabled.value || multiRequestVariants.value);

const methodOptions = computed(() => [
  { label: t('anyMethod'), value: '' },
  ...HTTP_METHOD_MAP.map((method) => ({ label: method, value: method })),
]);
const matchMethodTitle = computed(() => matchMethod.value
  ? t('filterFieldMethod') + ': ' + matchMethod.value
  : t('methodAnyTip'));

/** 匹配方式的取值是引擎语义（utils/rules/match.ts），只有标签走 i18n */
/*
 * 选项按**精确度从高到低**排（与 select.ts 的优先级同序）：
 * 下拉列表本身就是那条规则的说明，用户不用去 hover 才知道「等于会压过包含」。
 */
const matchTypeOptions = computed(() => [
  { label: t('filterOpEq'), key: 'eq' },
  { label: t('filterOpRegex'), key: 'regex' },
  { label: t('normal'), key: 'normal' },
  { label: t('filterOpNeq'), key: 'neq' },
  { label: t('filterOpNcontains'), key: 'ncontains' },
]);
const matchTypeLabel = computed(
  () => matchTypeOptions.value.find((option) => option.key === matchType.value)?.label ?? t('normal'),
);
/** 没有专门描述「匹配方式」的 i18n 键：用标签 + 「匹配 URL / 模式」兜底，说明 URL 框支持 /pattern/flags */
const matchTypeTitle = computed(() => `${t('matchTypeLabel')} · ${t('matchPriorityTip')}`);

function onMatchTypeSelect(value: string): void {
  matchType.value = value;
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
  replacementMethod.value = p.replacementMethod;
  replacementUrl.value = p.replacementUrl;
  replacementStatusCode.value = p.replacementStatusCode ?? '200';
  // 打开时不做任何自动格式化：规则里存的是什么就显示什么
  headersText.value = p.headersText;
  requestPayloadText.value = p.requestPayloadText;
  responseLanguage.value = p.responseLanguage ?? 'json';
  responseText.value = p.responseText;
  binaryKey.value = p.binaryKey;
  binaryMeta.value = p.binaryMeta;
  streamKind.value = p.streamKind;
  sseKeepOpen.value = p.sseKeepOpen ?? false;
  requestVariantCount.value = p.requestVariantCount ?? 0;
  rewriteOpen.value = !!(p.replacementUrl || p.replacementMethod || p.requestPayloadText?.trim());
  visible.value = true;
}

function handleOk(): void {
  emit('save', {
    groupIndex: groupIndex.value,
    interfaceIndex: interfaceIndex.value,
    ruleKey: ruleKey.value,
    request: request.value,
    replacementMethod: replacementMethod.value,
    replacementUrl: replacementUrl.value,
    headersEditorValue: headersText.value,
    requestPayloadEditorValue: requestPayloadText.value,
    // 响应侧原样透传（本弹窗不编辑）
    replacementStatusCode: replacementStatusCode.value,
    responseEditorValue: responseText.value,
    language: responseLanguage.value,
    binaryKey: binaryKey.value,
    binaryMeta: binaryMeta.value,
    sseKeepOpen: sseKeepOpen.value,
    streamKind: streamKind.value,
    // 匹配侧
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

defineExpose({ openModal, setFilters });
</script>
