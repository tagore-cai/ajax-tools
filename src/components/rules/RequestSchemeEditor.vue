<template>
  <div ref="rootRef" class="at-rw-editor" :class="{ 'is-readonly': readonly }">
    <!-- 名称与条件 -->
    <section class="at-rw-section" data-rw-section="name">
      <label class="at-rw-field">
        <span class="at-rw-field-label">{{ t('rwSchemeName') }}</span>
        <n-input
          :value="name"
          size="small"
          :placeholder="t('schemeNamePlaceholder')"
          :disabled="readonly"
          spellcheck="false"
          data-rw-input="name"
          @update:value="(v: string) => (name = v)"
        />
      </label>
      <div class="at-rw-label">
        <span>{{ t('rwSchemeConditions') }}</span>
        <span class="at-rw-hint">{{ t('rwSchemeConditionsHint') }}</span>
      </div>
      <p v-if="conditionInvalid" class="at-rw-error" role="alert" data-rw-condition-invalid>
        {{ t('rwIssueConditionInvalid') }}
      </p>
      <!--
        候选条件（来自捕获样本）：默认都不勾选，敏感值遮蔽。
        只有用户明确选中，采样值才会进入方案 —— 不把一次请求的 query / body 自动写成条件。
      -->
      <div v-if="suggestions?.length || suggestionIssue" class="at-rw-suggest" data-rw-suggestions>
        <div class="at-rw-label">{{ t('rwCandidateConditions') }}</div>
        <p v-if="suggestionIssue" class="at-rw-hint">{{ suggestionIssueText }}</p>
        <label
          v-for="candidate in suggestions"
          :key="candidate.id"
          class="at-rw-suggest-item"
          :class="{ 'is-unusable': !candidate.op }"
        >
          <input
            type="checkbox"
            :checked="hasSuggestion(candidate)"
            :disabled="readonly || !candidate.op"
            :data-rw-suggestion="candidate.id"
            @change="toggleSuggestion(candidate)"
          />
          <span
            >{{ candidate.field }}.{{ displayPath(candidate.key) }} =
            {{ candidate.sensitive ? '••••••' : String(candidate.value ?? '') }}</span
          >
          <small v-if="candidate.sensitive">{{ t('captureSensitive') }}</small>
          <small v-else-if="candidate.reason === 'repeated'">{{ t('rwSuggestRepeated') }}</small>
          <small v-else-if="candidate.volatile">{{ t('captureVolatile') }}</small>
          <small v-else-if="!candidate.op">{{ t('rwUnknownData') }}</small>
        </label>
      </div>
      <FilterListEditor
        v-model="conditions"
        v-model:mode="conditionMode"
        :fields="REQUEST_FILTER_FIELDS"
        :readonly="readonly"
        compact
      />
    </section>

    <template v-if="!scriptMode">
      <!-- URL -->
      <section class="at-rw-section" :class="{ 'has-issue': issueAt('url') || urlIncomplete }" data-rw-section="url">
        <div class="at-rw-label">
          <n-checkbox
            :checked="useUrl"
            :disabled="readonly"
            data-rw-toggle="url"
            @update:checked="(v: boolean) => (useUrl = v)"
          >
            {{ t('rwTargetUrl') }}
          </n-checkbox>
          <span v-if="!useUrl" class="at-rw-keep">{{ t('rwKeepOriginal') }}</span>
        </div>
        <div v-if="useUrl" class="at-rw-section-body">
          <n-input
            :value="url"
            size="small"
            :placeholder="sample?.url ? urlWithoutQuery(sample.url) : 'https://api.example.com/v2/orders'"
            :disabled="readonly"
            :status="issueAt('url') || urlIncomplete ? 'error' : undefined"
            spellcheck="false"
            data-rw-input="url"
            @update:value="(v: string) => (url = v)"
          />
          <p class="at-rw-hint">{{ t('rwTargetUrlHint') }}</p>
          <p v-if="urlIncomplete" class="at-rw-error" data-rw-url-incomplete>{{ t('rwNeedTargetUrl') }}</p>
          <div
            v-if="targetHasQuery"
            class="at-rw-query-choice"
            role="group"
            :aria-label="t('rwQueryChoice')"
            data-rw-query-choice
          >
            <p>{{ t('rwQueryChoice') }}</p>
            <n-radio-group
              :value="querySource ?? null"
              size="small"
              :disabled="readonly"
              data-rw-query-source
              @update:value="
                (v: string | null) =>
                  (querySource = v === 'target' ? 'target' : v === 'original' ? 'original' : undefined)
              "
            >
              <n-radio value="original">{{ t('rwQueryKeepOriginal') }}</n-radio>
              <n-radio value="target">{{ t('rwQueryUseTarget') }}</n-radio>
            </n-radio-group>
          </div>
        </div>
      </section>

      <!-- Method -->
      <section class="at-rw-section" data-rw-section="method">
        <div class="at-rw-label">
          <n-checkbox
            :checked="useMethod"
            :disabled="readonly"
            data-rw-toggle="method"
            @update:checked="(v: boolean) => (useMethod = v)"
          >
            {{ t('rwMethod') }}
          </n-checkbox>
          <span v-if="!useMethod" class="at-rw-keep">{{ sample?.method || t('rwKeepOriginal') }}</span>
        </div>
        <div v-if="useMethod" class="at-rw-section-body">
          <n-select
            :value="method"
            size="small"
            class="at-rw-method"
            :options="methodOptions"
            :disabled="readonly"
            data-rw-input="method"
            @update:value="(v: string) => (method = v)"
          />
          <p v-if="methodDropsBody && bodyConfigured" class="at-rw-note" data-rw-note="body-removed">
            {{ t('rwBodyRemovedHint') }}
          </p>
        </div>
      </section>

      <!-- Query 操作 -->
      <section class="at-rw-section" data-rw-section="query">
        <div class="at-rw-label">
          <n-checkbox
            :checked="useQuery"
            :disabled="readonly"
            data-rw-toggle="query"
            @update:checked="(v: boolean) => (useQuery = v)"
            >{{ t('rwQueryOps') }}</n-checkbox
          >
          <span v-if="useQuery" class="at-rw-count" data-rw-count="query"
            >{{ configuredCount(queryRows) }} {{ t('rwItemsConfigured') }}</span
          >
          <span class="at-rule-spacer"></span>
          <button
            v-if="useQuery && !readonly"
            type="button"
            class="at-link-btn"
            data-rw-add="query"
            @click="addRow(queryRows)"
          >
            {{ t('rwAddOperation') }}
          </button>
        </div>
        <div v-if="useQuery" class="at-rw-section-body">
          <div
            v-for="(row, index) in queryRows"
            :key="row.key"
            class="at-rw-row"
            :class="{ 'is-incomplete': !operationRowComplete(row) }"
            :data-rw-row="'query-' + index"
          >
            <n-select
              v-model:value="row.op"
              size="small"
              class="at-rw-row-op"
              :options="opOptions"
              :disabled="readonly"
              :aria-label="t('rwOpSet')"
            />
            <n-input
              v-model:value="row.name"
              size="small"
              class="at-rw-row-key"
              :placeholder="t('rwParamName')"
              :disabled="readonly"
              spellcheck="false"
            />
            <n-input
              v-if="row.op === 'set'"
              v-model:value="row.value"
              size="small"
              class="at-rw-row-value"
              :placeholder="t('rwValue')"
              :disabled="readonly"
              spellcheck="false"
            />
            <button
              v-if="!readonly"
              type="button"
              class="at-icon-btn at-rw-row-remove"
              :title="t('rwOpRemove')"
              :aria-label="t('rwOpRemove')"
              @click="removeRow(queryRows, index)"
            >
              <AppIcon name="close" :size="12" />
            </button>
          </div>
          <p class="at-rw-hint">{{ t('rwQueryHint') }}</p>
        </div>
      </section>

      <!-- Headers 操作 -->
      <section class="at-rw-section" :class="{ 'has-issue': issueAt('header') }" data-rw-section="header">
        <div class="at-rw-label">
          <n-checkbox
            :checked="useHeaders"
            :disabled="readonly"
            data-rw-toggle="header"
            @update:checked="(v: boolean) => (useHeaders = v)"
            >{{ t('rwHeaderOps') }}</n-checkbox
          >
          <span v-if="useHeaders" class="at-rw-count" data-rw-count="header"
            >{{ configuredCount(headerRows) }} {{ t('rwItemsConfigured') }}</span
          >
          <span class="at-rule-spacer"></span>
          <button
            v-if="useHeaders && !readonly"
            type="button"
            class="at-link-btn"
            data-rw-add="header"
            @click="addRow(headerRows)"
          >
            {{ t('rwAddOperation') }}
          </button>
        </div>
        <div v-if="useHeaders" class="at-rw-section-body">
          <div
            v-for="(row, index) in headerRows"
            :key="row.key"
            class="at-rw-row"
            :class="{
              'is-incomplete': !operationRowComplete(row),
              'is-restricted': !!row.name && isRestrictedRequestHeader(row.name),
            }"
            :data-rw-row="'header-' + index"
          >
            <n-select
              v-model:value="row.op"
              size="small"
              class="at-rw-row-op"
              :options="opOptions"
              :disabled="readonly"
              :aria-label="t('rwOpSet')"
            />
            <n-input
              v-model:value="row.name"
              size="small"
              class="at-rw-row-key"
              :placeholder="t('rwHeaderName')"
              :disabled="readonly"
              spellcheck="false"
            />
            <n-input
              v-if="row.op === 'set'"
              v-model:value="row.value"
              size="small"
              class="at-rw-row-value"
              :placeholder="t('rwValue')"
              :disabled="readonly"
              spellcheck="false"
            />
            <button
              v-if="!readonly"
              type="button"
              class="at-icon-btn at-rw-row-remove"
              :title="t('rwOpRemove')"
              :aria-label="t('rwOpRemove')"
              @click="removeRow(headerRows, index)"
            >
              <AppIcon name="close" :size="12" />
            </button>
            <span v-if="row.name && isRestrictedRequestHeader(row.name)" class="at-rw-row-flag">{{
              t('rwRestricted')
            }}</span>
          </div>
          <p class="at-rw-hint">{{ t('rwHeaderHint') }}</p>
        </div>
      </section>

      <!-- Body -->
      <section class="at-rw-section" :class="{ 'has-issue': issueAt('body') }" data-rw-section="body">
        <div class="at-rw-label">
          <n-checkbox
            :checked="bodyMode !== 'keep'"
            :disabled="readonly"
            data-rw-toggle="body"
            @update:checked="(v: boolean) => (bodyMode = v ? 'fields' : 'keep')"
            >{{ t('rwBodyMode') }}</n-checkbox
          >
          <span v-if="bodyMode === 'keep'" class="at-rw-keep">{{ t('rwBodyKeep') }}</span>
        </div>
        <div v-if="bodyMode !== 'keep'" class="at-rw-section-body">
          <n-radio-group
            :value="bodyMode"
            size="small"
            :disabled="readonly"
            data-rw-body-mode
            @update:value="(v: string | number) => (bodyMode = v as RequestBodyMode)"
          >
            <n-radio value="fields">{{ t('rwBodyFields') }}</n-radio>
            <n-radio value="replace">{{ t('rwBodyReplace') }}</n-radio>
            <n-radio value="raw">{{ t('rwBodyRaw') }}</n-radio>
          </n-radio-group>
          <template v-if="bodyMode === 'fields'">
            <div class="at-rw-label">
              <span class="at-rw-count" data-rw-count="body"
                >{{ configuredCount(fieldRows) }} {{ t('rwItemsConfigured') }}</span
              >
              <span class="at-rule-spacer"></span>
              <button v-if="!readonly" type="button" class="at-link-btn" data-rw-add="body" @click="addRow(fieldRows)">
                {{ t('rwAddOperation') }}
              </button>
            </div>
            <div
              v-for="(row, index) in fieldRows"
              :key="row.key"
              class="at-rw-row"
              :class="{ 'is-incomplete': !operationRowComplete(row) }"
              :data-rw-row="'body-' + index"
            >
              <n-select
                v-model:value="row.op"
                size="small"
                class="at-rw-row-op"
                :options="opOptions"
                :disabled="readonly"
                :aria-label="t('rwOpSet')"
              />
              <n-input
                v-model:value="row.path"
                size="small"
                class="at-rw-row-key"
                :placeholder="t('rwJsonPath')"
                :disabled="readonly"
                spellcheck="false"
              />
              <n-input
                v-if="row.op === 'set'"
                v-model:value="row.value"
                size="small"
                class="at-rw-row-value"
                :placeholder="t('rwValue')"
                :disabled="readonly"
                spellcheck="false"
              />
              <button
                v-if="!readonly"
                type="button"
                class="at-icon-btn at-rw-row-remove"
                :title="t('rwOpRemove')"
                :aria-label="t('rwOpRemove')"
                @click="removeRow(fieldRows, index)"
              >
                <AppIcon name="close" :size="12" />
              </button>
            </div>
            <p class="at-rw-hint">{{ t('rwBodyHint') }}</p>
          </template>
          <n-input
            v-else
            :value="bodyText"
            size="small"
            type="textarea"
            class="at-rw-body-text"
            :placeholder="bodyMode === 'replace' ? BODY_JSON_PLACEHOLDER : 'raw body text'"
            :autosize="{ minRows: 3, maxRows: 10 }"
            :disabled="readonly"
            :status="issueAt('body') ? 'error' : undefined"
            spellcheck="false"
            data-rw-input="body"
            @update:value="(v: string) => (bodyText = v)"
          />
          <p v-if="bodyMode === 'raw' && !bodyText" class="at-rw-hint">{{ t('rwBodyClearHint') }}</p>
        </div>
      </section>
    </template>

    <!-- 高级脚本 -->
    <section class="at-rw-section at-rw-advanced" data-rw-section="script">
      <div class="at-rw-label">
        <n-checkbox
          :checked="scriptMode"
          :disabled="readonly"
          data-rw-toggle="script"
          @update:checked="(v: boolean) => switchScriptMode(v)"
        >
          {{ t('rwAdvanced') }}
        </n-checkbox>
        <span class="at-rw-hint">{{ scriptMode ? t('rwAdvancedOn') : t('rwAdvancedOff') }}</span>
      </div>
      <div v-if="scriptMode" class="at-rw-section-body at-rw-script">
        <label class="at-rw-field">
          <span class="at-rw-field-label">{{ t('rwScriptUrl') }}</span>
          <n-input
            v-model:value="script.url"
            size="small"
            placeholder="https://api.example.com/v2/orders"
            :disabled="readonly"
            spellcheck="false"
          />
        </label>
        <label class="at-rw-field">
          <span class="at-rw-field-label">{{ t('rwScriptMethod') }}</span>
          <n-select v-model:value="script.method" size="small" :options="scriptMethodOptions" :disabled="readonly" />
        </label>
        <label class="at-rw-field">
          <span class="at-rw-field-label">{{ t('rwScriptHeaders') }}</span>
          <n-input
            v-model:value="script.headers"
            size="small"
            type="textarea"
            class="at-rw-body-text"
            :autosize="{ minRows: 2, maxRows: 8 }"
            :disabled="readonly"
            spellcheck="false"
          />
        </label>
        <label class="at-rw-field">
          <span class="at-rw-field-label">{{ t('rwScriptBody') }}</span>
          <n-input
            v-model:value="script.body"
            size="small"
            type="textarea"
            class="at-rw-body-text"
            :autosize="{ minRows: 3, maxRows: 10 }"
            :disabled="readonly"
            spellcheck="false"
          />
          <span class="at-rw-hint">{{ t('rwScriptBodyGetHint') }}</span>
        </label>
      </div>
    </section>

    <!-- 未解决的错误：一直可见，直到修正 -->
    <div v-if="issueLines.length" class="at-rw-issues" role="alert" data-rw-issues>
      <AppIcon name="alert" :size="12" />
      <span v-for="line in issueLines" :key="line">{{ line }}</span>
    </div>

    <!-- 样本试算：只在有捕获样本时出现 -->
    <details v-if="sample" class="at-rw-trial" data-rw-trial>
      <summary>
        <AppIcon name="play" :size="11" />
        <span>{{ t('rwTrial') }}</span>
        <span class="at-rw-hint">{{ t('rwTrialHint') }}</span>
      </summary>
      <div class="at-rw-trial-body">
        <div class="at-rw-trial-col" data-rw-trial-original>
          <div class="at-rw-label">{{ t('rwTrialOriginal') }}</div>
          <div class="at-rw-request">
            <span class="at-rule-method" :class="'method-' + (sample.method || 'any').toLowerCase()">{{
              sample.method || 'GET'
            }}</span>
            <code class="at-rw-url" :title="sample.url">{{ sample.url }}</code>
          </div>
          <template v-if="sample.headers">
            <div class="at-rw-trial-list">
              <div
                v-for="[headerName, headerValue] in Object.entries(sample.headers)"
                :key="headerName"
                class="at-rw-trial-line"
              >
                <span class="at-rw-key">{{ headerName }}</span>
                <span class="at-rw-val" :class="{ 'is-masked': isSensitiveHeader(headerName) }">{{
                  displayHeaderValue(headerName, headerValue)
                }}</span>
                <span v-if="isSensitiveHeader(headerName)" class="at-rw-flag">{{ t('rwMasked') }}</span>
              </div>
            </div>
          </template>
          <p v-else class="at-rw-hint">{{ t('rwTrialNoHeaders') }}</p>
          <p v-if="sample.bodyUnavailable" class="at-rw-hint">{{ t('rwTrialNoBody') }}</p>
          <pre v-else-if="sample.body !== undefined && sample.body !== null && sample.body !== ''" class="at-rw-pre">{{
            bodyTextOf(sample.body)
          }}</pre>
        </div>
        <div class="at-rw-trial-col" data-rw-trial-result>
          <div class="at-rw-label">{{ t('rwTrialResult') }}</div>
          <template v-if="trial">
            <div class="at-rw-request">
              <span
                class="at-rule-method"
                :class="[
                  'method-' + trial.result.method.toLowerCase(),
                  { 'is-changed': trial.result.method !== sample.method },
                ]"
                >{{ trial.result.method }}</span
              >
              <code
                class="at-rw-url"
                :class="{ 'is-changed': trial.result.url !== sample.url }"
                :title="trial.result.url"
                >{{ trial.result.url }}</code
              >
            </div>
            <p
              v-if="!trial.result.changes.length && !trial.result.bodyRemoved"
              class="at-rw-hint"
              data-rw-trial-unchanged
            >
              {{ t('rwTrialNoChange') }}
            </p>
            <div v-for="(line, index) in trialLines" :key="index" class="at-rw-trial-line" :class="'is-' + line.tone">
              <span class="at-rw-mark">{{ line.mark }}</span>
              <span class="at-rw-key">{{ line.key }}</span>
              <span class="at-rw-val">{{ line.value }}</span>
              <span v-if="line.flag" class="at-rw-flag">{{ line.flag }}</span>
            </div>
            <p v-if="trial.result.bodyRemoved" class="at-rw-note" data-rw-trial-body-removed>
              {{ t('rwBodyRemovedResult') }}
            </p>
            <p v-if="trial.error" class="at-rw-error" data-rw-trial-error>
              {{ t('rwTrialError') }} · {{ issueLabel(trial.error) }}
            </p>
          </template>
          <p v-else class="at-rw-hint" data-rw-trial-script>{{ t('rwScriptTrialUnknown') }}</p>
          <p class="at-rw-hint">{{ t('rwTrialDisclaimer') }}</p>
        </div>
      </div>
    </details>
    <p v-else class="at-rw-hint at-rw-scope">{{ t('rwScope') }}</p>
  </div>
</template>

<script setup lang="ts">
/**
 * 请求改写方案的编辑表单（名称、条件、动作、样本试算）。
 *
 * 侧栏的方案弹窗与 U-Network 的捕获创建共用这一份：两边保存的是同一种数据，
 * 校验与试算也必须只有一套。表单只管草稿与校验，不碰存储 —— 保存由宿主决定写到哪里。
 *
 * 结构化动作与高级脚本互斥：脚本模式沿用旧版语义，开启后替代全部结构化动作。
 * 校验发现的问题常驻显示，直到被修正；保存按钮是否可用由宿主按 validate() 的结果决定。
 */
import { computed, ref, watch } from 'vue';
import type {
  BodyFieldOperation,
  FilterMode,
  RequestActions,
  RequestBodyMode,
  RequestScheme,
  RequestScriptActions,
  RuleFilter,
} from '../../types';
import AppIcon from '../ui/AppIcon.vue';
import FilterListEditor from '../rules/FilterListEditor.vue';
import { t, type MessageKey } from '../../utils/i18n';
import { HTTP_METHOD_MAP } from '@ajax-tools/rule-engine';
import { VARIANT_FILTER_FIELDS } from '@ajax-tools/rule-engine';
import { hasInvalidRegex } from '@ajax-tools/rule-engine';
import {
  applyRequestActions,
  isRestrictedRequestHeader,
  validateRequestActions,
  type EffectiveRequestInput,
  type RequestActionIssue,
  type RequestActionIssueCode,
  type RequestActionResult,
} from '@ajax-tools/rule-engine';
import { hasScriptActions } from '@ajax-tools/rule-engine';
import { displayHeaderValue, isSensitiveHeader, operationRowComplete } from '../../utils/rules/requestSummary';
import type { SampleRequest } from '@ajax-tools/rule-engine';
import { conditionFromCandidate, type CapturedConditionCandidate } from '../../utils/rules/capturedConditions';

/** 方案条件只允许发送前可知的请求字段（没有 status） */
const REQUEST_FILTER_FIELDS = VARIANT_FILTER_FIELDS;

const props = defineProps<{
  scheme: RequestScheme;
  /** 捕获样本：有则显示样本试算 */
  sample?: SampleRequest;
  /** 候选条件（来自捕获样本）：默认不勾选 */
  suggestions?: CapturedConditionCandidate[];
  /** 样本的请求体不可用 / 被截断 / 不是可解析格式：候选条件不完整 */
  suggestionIssue?: 'unavailable' | 'truncated' | 'unsupported-format';
  readonly?: boolean;
}>();

const emit = defineEmits<{
  /** 草稿有改动（脏检查由宿主做） */
  (e: 'change'): void;
}>();

export type RequestSchemeValidation = 'ok' | 'empty' | 'incomplete' | 'invalid';
export type RequestSchemeValidationResult = { status: RequestSchemeValidation; issues: RequestActionIssue[] };

interface NameRow {
  key: string;
  op: 'set' | 'remove';
  name: string;
  value: string;
}
interface FieldRow {
  key: string;
  op: 'set' | 'remove';
  path: string;
  value: string;
}
type AnyRow = NameRow | FieldRow;

let rowSeq = 0;
const rootRef = ref<HTMLElement | null>(null);
const nameRow = (): NameRow => ({ key: `row-${++rowSeq}`, op: 'set', name: '', value: '' });
const fieldRow = (): FieldRow => ({ key: `row-${++rowSeq}`, op: 'set', path: '', value: '' });

/* ---------------- 草稿状态 ---------------- */
const name = ref('');
const conditions = ref<RuleFilter[]>([]);
const conditionMode = ref<FilterMode>('all');
const useUrl = ref(false);
const url = ref('');
const querySource = ref<'original' | 'target' | undefined>(undefined);
const useMethod = ref(false);
const method = ref('GET');
const useQuery = ref(false);
const queryRows = ref<NameRow[]>([]);
const useHeaders = ref(false);
const headerRows = ref<NameRow[]>([]);
const bodyMode = ref<RequestBodyMode>('keep');
const fieldRows = ref<FieldRow[]>([]);
const bodyText = ref('');
const scriptMode = ref(false);
const script = ref<RequestScriptActions>({ url: '', method: '', headers: '', body: '' });
const urlIncomplete = computed(() => useUrl.value && !url.value.trim());
const bodyIncomplete = computed(() => bodyMode.value === 'replace' && !bodyText.value.trim());
const conditionInvalid = computed(
  () => hasInvalidRegex(conditions.value) || conditions.value.some((row) => !REQUEST_FILTER_FIELDS.includes(row.field)),
);

/** 从方案装载草稿（打开与重置时调用） */
function load(scheme: RequestScheme): void {
  const actions = scheme.actions ?? {};
  name.value = scheme.name ?? '';
  conditions.value = (scheme.conditions ?? []).map((row) => ({ ...row }));
  conditionMode.value = scheme.conditionMode ?? 'all';
  scriptMode.value = hasScriptActions(actions);
  const source = actions.script ?? {};
  script.value = {
    url: source.url ?? '',
    method: source.method ?? '',
    headers: source.headers ?? '',
    body: source.body ?? '',
  };
  useUrl.value = !!actions.url?.trim();
  url.value = actions.url ?? '';
  querySource.value = actions.querySource;
  useMethod.value = !!actions.method?.trim();
  method.value = actions.method?.trim() || 'GET';
  queryRows.value = (actions.query ?? []).map((row) => ({
    key: `row-${++rowSeq}`,
    op: row.op,
    name: row.name,
    value: row.value ?? '',
  }));
  useQuery.value = queryRows.value.length > 0;
  headerRows.value = (actions.headers ?? []).map((row) => ({
    key: `row-${++rowSeq}`,
    op: row.op,
    name: row.name,
    value: row.value ?? '',
  }));
  useHeaders.value = headerRows.value.length > 0;
  bodyMode.value = actions.body?.mode ?? 'keep';
  fieldRows.value = (actions.body?.fields ?? []).map((row) => ({
    key: `row-${++rowSeq}`,
    op: row.op,
    path: row.path,
    value: row.value ?? '',
  }));
  bodyText.value = actions.body?.text ?? '';
}

let loading = false;
function loadQuietly(scheme: RequestScheme): void {
  loading = true;
  try {
    load(scheme);
  } finally {
    loading = false;
  }
}

loadQuietly(props.scheme);
// 装载不算用户改动：sync 监听在装载期间被 loading 标记挡住
watch(
  () => props.scheme,
  (next) => loadQuietly(next),
);
watch(
  [
    name,
    conditions,
    conditionMode,
    useUrl,
    url,
    querySource,
    useMethod,
    method,
    useQuery,
    queryRows,
    useHeaders,
    headerRows,
    bodyMode,
    fieldRows,
    bodyText,
    scriptMode,
    script,
  ],
  () => {
    if (!loading) {
      emit('change');
    }
  },
  { deep: true, flush: 'sync' },
);

/* ---------------- 候选条件 ---------------- */
/** 候选的 key 是取值路径（a.b / ["x.y"]）：简单对象字段直接显示成 a.b */
function displayPath(key: string): string {
  return key.replace(/\[(?:"([^"]*)"|'([^']*)')\]/g, '.$1$2').replace(/^\./, '');
}

function hasSuggestion(candidate: CapturedConditionCandidate): boolean {
  return conditions.value.some((row) => row.field === candidate.field && row.key === candidate.key);
}

/** 勾选候选 = 往方案条件里加一行；取消勾选 = 删掉同一字段 / 同一 key 的条件 */
function toggleSuggestion(candidate: CapturedConditionCandidate): void {
  if (props.readonly) return;
  if (hasSuggestion(candidate)) {
    const original = conditionFromCandidate(candidate);
    const matching = original
      ? conditions.value.find(
          (row) =>
            row.field === original.field &&
            row.key === original.key &&
            row.op === original.op &&
            row.value === original.value,
        )
      : undefined;
    // 取消候选只移除仍与样本值相同的条件。用户改过字段/值后保留手工条件。
    if (matching) {
      conditions.value = conditions.value.filter((row) => row.id !== matching.id);
    }
    return;
  }
  const condition = conditionFromCandidate(candidate);
  if (condition) {
    conditions.value = [...conditions.value, { ...condition, id: crypto.randomUUID() }];
  }
}

const suggestionIssueText = computed(() => {
  if (props.suggestionIssue === 'unavailable') return t('rwSuggestBodyUnavailable');
  if (props.suggestionIssue === 'truncated') return t('rwSuggestBodyTruncated');
  if (props.suggestionIssue === 'unsupported-format') return t('rwSuggestBodyUnsupported');
  return '';
});

/* ---------------- 选项 ---------------- */
const methodOptions = HTTP_METHOD_MAP.map((value) => ({ label: value, value }));
/** 模板属性里不能写转义引号：整段 JSON 的占位文案放在脚本里 */
const BODY_JSON_PLACEHOLDER = '{"debug": true}';
/** 高级脚本的 method 可以留空 = 不改 */
const scriptMethodOptions = [{ label: t('rwKeepOriginal'), value: '' }, ...methodOptions];
const opOptions = [
  { label: t('rwOpSet'), value: 'set' },
  { label: t('rwOpRemove'), value: 'remove' },
];

function addRow(rows: NameRow[] | FieldRow[]): void {
  (rows as AnyRow[]).push(rows === fieldRows.value ? fieldRow() : nameRow());
}
function removeRow(rows: NameRow[] | FieldRow[], index: number): void {
  rows.splice(index, 1);
}

/** 目标 URL 是否带 query：带了就必须在“保留原 query / 改用目标 query”里二选一 */
const targetHasQuery = computed(() => {
  if (!useUrl.value || !url.value.trim()) return false;
  try {
    return new URL(url.value.trim()).search !== '';
  } catch {
    return false;
  }
});

const methodDropsBody = computed(() => useMethod.value && ['GET', 'HEAD'].includes(method.value.toUpperCase()));
const bodyConfigured = computed(() =>
  bodyMode.value === 'replace' || bodyMode.value === 'raw'
    ? bodyMode.value === 'raw' || !!bodyText.value.trim()
    : bodyMode.value === 'fields' && fieldRows.value.some((row) => operationRowComplete(row)),
);

/** 已配置的操作行数：只数填完整的行，空行不计入 */
function configuredCount(rows: NameRow[] | FieldRow[]): number {
  return rows.filter((row) => operationRowComplete(row as NameRow)).length;
}

function switchScriptMode(next: boolean): void {
  // 明确告知替代关系：结构化动作在脚本模式下不会写入方案
  if (next && !scriptMode.value && hasRequestActions(buildActions()) && !window.confirm(t('rwSwitchToScriptConfirm'))) {
    return;
  }
  scriptMode.value = next;
}

/* ---------------- 组装与校验 ---------------- */

/** 当前草稿对应的动作。只输出打开且填了内容的区块 */
function buildActions(): RequestActions {
  if (scriptMode.value) {
    const source = script.value;
    return {
      script: {
        url: source.url?.trim() ?? '',
        method: source.method?.trim() ?? '',
        headers: source.headers ?? '',
        body: source.body ?? '',
      },
    };
  }
  const actions: RequestActions = {};
  if (useUrl.value && url.value.trim()) {
    actions.url = url.value.trim();
    if (querySource.value) {
      actions.querySource = querySource.value;
    }
  }
  if (useMethod.value && method.value) {
    actions.method = method.value;
  }
  const query = queryRows.value
    .filter((row) => operationRowComplete(row))
    .map((row) => ({ op: row.op, name: row.name.trim(), value: row.value }));
  if (useQuery.value && query.length) {
    actions.query = query;
  }
  const headers = headerRows.value
    .filter((row) => operationRowComplete(row))
    .map((row) => ({ op: row.op, name: row.name.trim(), value: row.value }));
  if (useHeaders.value && headers.length) {
    actions.headers = headers;
  }
  if (bodyMode.value !== 'keep' && bodyConfigured.value) {
    actions.body =
      bodyMode.value === 'fields'
        ? {
            mode: 'fields',
            fields: fieldRows.value
              .filter((row) => operationRowComplete(row))
              .map((row): BodyFieldOperation => ({ op: row.op, path: row.path.trim(), value: row.value })),
          }
        : { mode: bodyMode.value, text: bodyText.value };
  }
  return actions;
}

function hasRequestActions(actions: RequestActions): boolean {
  return Object.keys(actions).length > 0;
}

/** 当前草稿对应的方案（未做校验） */
function currentScheme(): RequestScheme {
  return {
    ...props.scheme,
    name: name.value.trim(),
    conditions: conditions.value.map((row) => ({ ...row })),
    conditionMode: conditionMode.value,
    actions: buildActions(),
  };
}

/** 没填完整的操作行（含刚点“添加操作”的空行） */
function incompleteRows(): Array<{ section: string; index: number }> {
  const result: Array<{ section: string; index: number }> = [];
  if (scriptMode.value) return result;
  if (useQuery.value) {
    queryRows.value.forEach((row, index) => {
      if (!operationRowComplete(row)) {
        result.push({ section: 'query', index });
      }
    });
  }
  if (useHeaders.value) {
    headerRows.value.forEach((row, index) => {
      if (!operationRowComplete(row)) {
        result.push({ section: 'header', index });
      }
    });
  }
  if (bodyMode.value === 'fields') {
    fieldRows.value.forEach((row, index) => {
      if (!operationRowComplete(row)) {
        result.push({ section: 'body', index });
      }
    });
  }
  return result;
}

function sampleInput(): EffectiveRequestInput | undefined {
  if (!props.sample) return undefined;
  return {
    url: props.sample.url,
    method: props.sample.method,
    headers: props.sample.headers ?? {},
    body: props.sample.body,
  };
}

/** 动作本身的问题（与样本无关） */
function staticIssues(): RequestActionIssue[] {
  return validateRequestActions(buildActions());
}

function validate(): RequestSchemeValidationResult {
  const issues = staticIssues();
  if (issues.length || conditionInvalid.value) return { status: 'invalid', issues };
  if (urlIncomplete.value || bodyIncomplete.value) return { status: 'incomplete', issues };
  if (incompleteRows().length) return { status: 'incomplete', issues };
  return { status: hasRequestActions(buildActions()) ? 'ok' : 'empty', issues };
}

/** 校验通过才返回方案 */
function build(): RequestScheme | undefined {
  return validate().status === 'ok' ? currentScheme() : undefined;
}

/** 定位到第一处需要处理的地方：出错的区块，或第一个没填完整的操作行 */
function focusFirstProblem(): void {
  const status = validate().status;
  const root = rootRef.value;
  if (!root || status === 'ok' || status === 'empty') return;
  const target =
    (status === 'invalid'
      ? conditionInvalid.value
        ? root.querySelector<HTMLElement>('[data-rw-condition-invalid]')
        : root.querySelector<HTMLElement>('[data-rw-section].has-issue')
      : urlIncomplete.value
        ? root.querySelector<HTMLElement>('[data-rw-section="url"]')
        : bodyIncomplete.value
          ? root.querySelector<HTMLElement>('[data-rw-section="body"]')
          : root.querySelector<HTMLElement>('.at-rw-row.is-incomplete')) ?? root;
  target.scrollIntoView({ block: 'center' });
  // 优先聚焦可见的文本输入：n-select 内部的隐藏 input 无法接收焦点，focus() 会静默失败
  // 按优先级逐个查询：querySelector 的多选择器返回的是文档顺序第一个，
  // n-select 的 .n-base-selection 排在文本输入之前且不可聚焦，会把焦点吞掉
  const focusable =
    target.querySelector<HTMLElement>('.at-rw-row-key input') ??
    target.querySelector<HTMLElement>('.at-rw-row-value input') ??
    target.querySelector<HTMLElement>('textarea') ??
    target.querySelector<HTMLElement>('input:not([type="hidden"])') ??
    target.querySelector<HTMLElement>('.n-base-selection');
  focusable?.focus();
}

/* ---------------- 错误文案 ---------------- */
const ISSUE_LABEL: Record<RequestActionIssueCode, MessageKey> = {
  'url-invalid': 'rwIssueUrlInvalid',
  'url-has-query': 'rwIssueUrlHasQuery',
  'header-name': 'rwIssueHeaderName',
  'header-value': 'rwIssueHeaderValue',
  'body-not-json': 'rwIssueBodyNotJson',
  'body-path': 'rwIssueBodyPath',
  'body-json': 'rwIssueBodyJson',
};

function issueLabel(code: RequestActionIssueCode): string {
  return t(ISSUE_LABEL[code] ?? 'rwInvalidActions');
}

function issueSection(code: RequestActionIssueCode): string {
  if (code.startsWith('url')) return 'url';
  if (code.startsWith('header')) return 'header';
  return 'body';
}

/** 某个区块是否有未解决的错误 */
function issueAt(section: string): boolean {
  return staticIssues().some((issue) => issueSection(issue.code) === section);
}

const issueLines = computed(() =>
  staticIssues().map((issue) =>
    issue.index === undefined ? t(ISSUE_LABEL[issue.code]) : `${issue.index + 1} · ${t(ISSUE_LABEL[issue.code])}`,
  ),
);

/* ---------------- 样本试算 ---------------- */
interface TrialLine {
  mark: string;
  key: string;
  value: string;
  tone: 'add' | 'remove' | 'change';
  flag?: string;
}

function bodyTextOf(body: unknown): string {
  if (body === undefined || body === null) return '';
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2);
}

function urlWithoutQuery(value: string): string {
  const index = value.indexOf('?');
  return index >= 0 ? value.slice(0, index) : value;
}

/** 按引擎同一套算法试算；返回 error 表示这组动作在样本上算不下去 */
const trial = computed((): { result: RequestActionResult; error?: RequestActionIssueCode } | undefined => {
  if (!props.sample || scriptMode.value) return undefined;
  const input = sampleInput()!;
  try {
    return { result: applyRequestActions(input, buildActions()) };
  } catch (error) {
    const code = (error as { code?: RequestActionIssueCode }).code;
    return {
      error: code,
      result: {
        url: input.url,
        method: input.method.toUpperCase(),
        headers: { ...input.headers },
        body: input.body,
        bodyRemoved: false,
        restrictedHeaders: [],
        changes: [],
      },
    };
  }
});

const trialLines = computed<TrialLine[]>(() => {
  if (!trial.value) return [];
  const restricted = new Set(trial.value.result.restrictedHeaders.map((header) => header.toLowerCase()));
  const lines: TrialLine[] = [];
  for (const change of trial.value.result.changes) {
    // URL 与 method 的变化直接体现在上方的方法徽标与地址上
    if (change.type === 'url' || change.type === 'method' || change.type === 'body-removed') continue;
    if (change.type === 'query') {
      lines.push(
        change.op === 'remove'
          ? { mark: '−', key: `query.${change.key}`, value: `(${change.before.join(', ')})`, tone: 'remove' }
          : {
              mark: '±',
              key: `query.${change.key}`,
              value: `${change.before.join(', ') || '—'} → ${change.after.join(', ')}`,
              tone: 'change',
            },
      );
    } else if (change.type === 'header') {
      const flag = restricted.has(change.key) ? ` · ${t('rwRestricted')}` : '';
      lines.push(
        change.op === 'set'
          ? { mark: '+', key: change.key, value: `${change.after ?? ''}${flag}`, tone: 'add' }
          : { mark: '−', key: change.key, value: flag.replace(' · ', ''), tone: 'remove' },
      );
    } else if (change.op === 'remove') {
      lines.push({ mark: '−', key: change.key, value: '', tone: 'remove' });
    } else if (change.op === 'replace') {
      lines.push({
        mark: '±',
        key: 'body',
        value: `${bodyTextOf(props.sample?.body).slice(0, 120) || '—'} → ${change.after.slice(0, 120)}`,
        tone: 'change',
      });
    } else {
      lines.push({
        mark: change.before === undefined ? '+' : '±',
        key: change.key,
        value: `${change.before ?? '—'} → ${change.after}`,
        tone: change.before === undefined ? 'add' : 'change',
      });
    }
  }
  return lines;
});

defineExpose({ build, validate, currentScheme, focusFirstProblem, snapshot: () => JSON.stringify(currentScheme()) });
</script>
