<template>
  <n-modal
    :show="show"
    preset="card"
    :title="t('rwCaptureTitle')"
    class="at-rw-modal at-rw-capture-modal"
    content-class="at-rw-capture-content"
    style="width: 960px; max-width: 96vw; max-height: 90dvh"
    :bordered="false"
    :mask-closable="false"
    :auto-focus="false"
    @after-leave="restoreFocus"
    @update:show="(value: boolean) => !value && requestClose()"
  >
    <div class="at-rw-capture-scroll">
      <p class="at-rw-hint at-rw-capture-subtitle">{{ t('rwCaptureSubtitle') }}</p>

      <!-- 捕获样本：与捕获记录一致，只读 -->
      <div v-if="snapshot" class="at-rw-capture-sample" data-rw-sample>
        <span class="at-rule-method" :class="'method-' + (sample?.method || 'any').toLowerCase()">{{
          sample?.method || '*'
        }}</span>
        <code class="at-rw-url" :title="sample?.url">{{ sample?.url }}</code>
        <span class="at-rw-hint">{{ snapshot.response.status ?? '—' }} · {{ snapshot.response.mime || '—' }}</span>
      </div>

      <!-- 父规则匹配范围 -->
      <section class="at-rw-section" data-rw-capture="scope">
        <div class="at-rw-label">
          <span>{{ t('rwParentScope') }}</span>
          <span class="at-rw-hint">{{ t('rwParentScopeHint') }}</span>
        </div>
        <div class="at-rw-capture-scope">
          <label v-if="isNewTarget" class="at-rw-field">
            <span class="at-rw-field-label">{{ t('rwTargetGroup') }}</span>
            <GroupPicker
              :model-value="groupTarget"
              :groups="groups"
              :disabled="effectiveBusy"
              @update:model-value="onGroupChange"
            />
          </label>
          <div v-else class="at-rw-field at-rw-field-readonly">
            <span class="at-rw-field-label">{{ t('rwTargetGroup') }}</span>
            <span>{{ existingGroup?.summaryText || '—' }}</span>
          </div>
          <!-- 追加到已有父规则：匹配范围属于那条规则，只读展示；新建父规则时才可编辑 -->
          <template v-if="isNewTarget">
            <label class="at-rw-field at-rw-capture-method">
              <span class="at-rw-field-label">{{ t('rwMatchMethod') }}</span>
              <n-select
                :value="matchMethod"
                size="small"
                :options="methodOptions"
                :disabled="effectiveBusy"
                data-rw-match-method
                @update:value="(v: string) => (matchMethod = v)"
              />
            </label>
            <label class="at-rw-field at-rw-capture-url">
              <span class="at-rw-field-label">{{ t('matchingUrl') }}</span>
              <n-input
                :value="matchRequest"
                size="small"
                spellcheck="false"
                :status="matchRequestInvalid ? 'error' : undefined"
                :disabled="effectiveBusy"
                data-rw-match-url
                @update:value="(v: string) => (matchRequest = v)"
              />
              <span v-if="matchRequestInvalid" class="at-rw-error">{{ t('scopeInvalid') }}</span>
            </label>
          </template>
          <div v-else class="at-rw-field at-rw-capture-readonly" data-rw-match-readonly>
            <span class="at-rw-field-label">{{ t('rwParentScope') }}</span>
            <div class="at-rw-capture-scope-view">
              <span class="at-rule-method" :class="'method-' + (existingRule?.matchMethod || 'any').toLowerCase()">{{
                existingRule?.matchMethod || '*'
              }}</span>
              <code :title="existingRule?.request">{{ existingRule?.request || '—' }}</code>
            </div>
          </div>
        </div>

        <!-- 已有规则检查：组内可能命中的父规则按侧栏顺序列出，标出赢家 -->
        <div v-if="candidates.length" class="at-rw-candidates" data-rw-candidates>
          <div class="at-rw-label">
            {{ t('rwExistingCheck') }} · {{ candidates.length }} {{ t('rwCandidatesFound') }}
          </div>
          <label
            v-for="option in targetOptions"
            :key="option.key"
            class="at-rw-candidate"
            :class="{ 'is-selected': targetKey === option.key }"
            :data-rw-target="option.key"
          >
            <n-radio
              :checked="targetKey === option.key"
              :value="option.key"
              :disabled="busy"
              @update:checked="(v: boolean) => v && selectTarget(option.key)"
            />
            <span class="at-rw-candidate-main">
              <span class="at-rw-candidate-title">
                <span class="at-rule-method" :class="'method-' + (option.method || 'any').toLowerCase()">{{
                  option.method || '*'
                }}</span>
                <code :title="option.request">{{ option.title }}</code>
                <span v-if="option.badge" class="at-rw-badge" :class="option.badgeTone">{{ option.badge }}</span>
              </span>
              <span class="at-rw-candidate-desc">{{ option.desc }}</span>
            </span>
          </label>
          <p class="at-rw-hint">{{ t('rwExistingParentHint') }}</p>
        </div>
        <p v-else-if="!isNewTarget" class="at-rw-hint">{{ t('rwNoCandidates') }}</p>
        <p v-if="!isNewTarget" class="at-rw-note" data-rw-scope-readonly>{{ t('rwScopeReadonly') }}</p>
      </section>

      <!-- 方案本体：条件、动作、样本试算 -->
      <RequestSchemeEditor
        ref="editorRef"
        :scheme="initialScheme"
        :sample="sample"
        :suggestions="suggestions"
        :suggestion-issue="suggestionIssue"
        :readonly="effectiveBusy"
        @change="onDraftChange"
      />

      <!-- 样本执行分支常驻：保存后这条样本会怎么走 -->
      <section class="at-rw-branch" :class="'is-' + branch" data-rw-branch-section>
        <div class="at-rw-label">
          <span>{{ t('rwBranch') }}</span>
          <span v-if="selectedRule" class="at-rw-hint">{{ selectedRule.method || '*' }} {{ selectedRule.title }}</span>
          <span class="at-rule-spacer"></span>
          <label v-if="branch === 'real'" class="at-rw-assume">
            <span class="at-rw-hint">{{ t('rwAssumeStatus') }}</span>
            <n-select
              :value="statusAssume ?? null"
              size="tiny"
              class="at-rw-assume-status"
              :options="statusOptions"
              clearable
              data-rw-assume-status
              @update:value="(v: number | null) => (statusAssume = v ?? undefined)"
            />
          </label>
        </div>
        <div class="at-rw-branch-line" data-rw-branch>
          <span class="at-rw-badge" :class="branchTone">{{ branchText }}</span>
          <span v-if="branch === 'real' && simulation.transform" class="at-rw-hint">{{ t('rwBranchTransform') }}</span>
          <span v-else-if="branch === 'real'" class="at-rw-hint">{{ t('rwBranchNoTransform') }}</span>
        </div>
        <div
          v-if="simulation.request && !draftRequestSelected && branch !== 'mock'"
          class="at-rw-warn"
          role="status"
          data-rw-draft-shadowed
        >
          <AppIcon name="alert" :size="11" />
          <span>{{ tf('rwRequestSchemeShadowed', { name: simulation.request.name || t('rwSchemeName') }) }}</span>
        </div>
        <div v-for="warning in simulation.warnings" :key="warning" class="at-rw-warn" :data-rw-warning="warning">
          <AppIcon name="alert" :size="11" />
          <span>{{ warningText(warning) }}</span>
        </div>
      </section>

      <p class="at-rw-hint">{{ t('rwScope') }} {{ t('rwTrialDisclaimer') }}</p>
    </div>
    <p v-if="error" class="at-rw-error" role="alert" data-rw-capture-error>{{ error }}</p>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" :disabled="effectiveBusy" @click="requestClose">{{ t('cancel') }}</n-button>
        <n-button
          size="small"
          type="primary"
          :loading="effectiveBusy"
          :disabled="effectiveBusy"
          data-rw-capture-save
          @click="save"
          >{{ t('rwSaveScheme') }}</n-button
        >
      </div>
    </template>
  </n-modal>

  <n-modal
    v-model:show="discardOpen"
    preset="card"
    :title="t('rwDiscardTitle')"
    style="width: 420px; max-width: calc(100vw - 32px)"
    :bordered="false"
  >
    <p class="at-ve-discard-text">{{ t('rwDiscardMessage') }}</p>
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="discardOpen = false">{{ t('keepEditing') }}</n-button>
        <n-button size="small" type="error" @click="discardAndClose">{{ t('discardChanges') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
/**
 * U-Network：从一条捕获请求创建请求改写方案。
 *
 * 单页弹窗，不做向导。上半部分决定“挂在哪条父规则上”（新建或追加到已有规则），
 * 中间是方案本体，底部的「样本执行分支」常驻：保存后这条样本会由 Mock 返回、被改写后发送，
 * 还是原样发送 —— 与规则引擎共用同一套选择函数，只是样本判定，不承诺所有未来请求。
 *
 * 匹配范围只在新建父规则时可编辑；追加到已有规则时只读展示，要调整得去规则编辑器。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject, RequestScheme } from '../../../types';
import AppIcon from '../../../components/ui/AppIcon.vue';
import GroupPicker, { type GroupTarget } from '../../../components/ui/GroupPicker.vue';
import RequestSchemeEditor, { type RequestSchemeValidation } from '../../../components/rules/RequestSchemeEditor.vue';
import type { CapturedExchangeSnapshot } from '../../../utils/capture/capturedExchange';
import { commitRequestScheme } from '../lib/ruleBuilder';
import { t, tf, type MessageKey } from '../../../utils/i18n';
import { HTTP_METHOD_MAP, defaultRequestScheme, isValidRegex } from '@ajax-tools/rule-engine';
import { capturedConditionCandidates, type CapturedConditionCandidate } from '../../../utils/rules/capturedConditions';
import { capturedMatchFields, capturedIdentity, classifyCapturedTarget } from '../../../utils/rules/capturedIdentity';
import { requestSchemeLines, requestSchemeCountOf } from '../../../utils/rules/requestSummary';
import { executionModeOf } from '@ajax-tools/rule-engine';
import { isResponseSchemeConfigured, responseSchemesOf } from '@ajax-tools/rule-engine';
import {
  listParentCandidates,
  simulate,
  type ParentCandidate,
  type SampleRequest,
  type SimulationWarning,
} from '@ajax-tools/rule-engine';

const props = defineProps<{
  show: boolean;
  focusOrigin?: HTMLElement | null;
  snapshot: CapturedExchangeSnapshot | null;
  groups: AjaxDataListObject[];
  busy?: boolean;
  /** 提交失败等原因（由宿主持有，便于与批量添加共用一条错误提示） */
  error?: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  /** 保存成功：宿主据此提示规则位置与改写摘要 */
  (e: 'saved', result: { ruleKey: string; created: boolean; groupName: string; summary: string }): void;
}>();

/** 新建父规则的选项 key（空串留给“还没选”） */
const NEW_TARGET = '__new__';

const editorRef = ref<InstanceType<typeof RequestSchemeEditor> | null>(null);
const initialScheme = ref<RequestScheme>({
  ...defaultRequestScheme(),
  id: '',
  name: '',
  conditions: [],
  conditionMode: 'all',
  actions: {},
});
const draftScheme = ref<RequestScheme | null>(null);
const dirty = ref(false);
const discardOpen = ref(false);
const groupTarget = ref<GroupTarget>({ target: -1, name: '' });
/** 用户是否自己选过分组：没选过时，规则列表到位后默认落在第一个分组 */
let groupTouched = false;
/** 用户是否自己选过父规则：没选过时优先挂到同 URL 的第一条已有规则 */
let targetTouched = false;
const targetKey = ref(NEW_TARGET);
const matchMethod = ref('');
const matchRequest = ref('');
const statusAssume = ref<number | undefined>(undefined);
const submitting = ref(false);
let focusReturnTarget: HTMLElement | null = null;

const methodOptions = HTTP_METHOD_MAP.map((method) => ({ label: method, value: method }));
const statusOptions = [200, 201, 204, 301, 400, 401, 403, 404, 429, 500, 502, 503].map((status) => ({
  label: String(status),
  value: status,
}));

/** 捕获样本 → 试算用的请求样本 */
const sample = computed<SampleRequest | undefined>(() => {
  const snapshot = props.snapshot;
  if (!snapshot) return undefined;
  const body = snapshot.request.body;
  return {
    url: snapshot.request.url,
    method: snapshot.request.method ?? 'GET',
    protocol: snapshot.request.transport ?? 'http',
    headers: snapshot.request.headers
      ? Object.fromEntries(snapshot.request.headers.map((header) => [header.name, header.value]))
      : undefined,
    body: body.availability === 'available' ? body.text : undefined,
    bodyUnavailable: body.availability === 'unavailable' || body.availability === 'truncated',
    transport: snapshot.request.transport,
  };
});

/** 候选条件：默认都不勾选，敏感值遮蔽 */
const candidateResult = computed(() =>
  props.snapshot
    ? capturedConditionCandidates(props.snapshot)
    : { candidates: [], truncated: false, bodyIssue: undefined },
);
const suggestions = computed<CapturedConditionCandidate[]>(() => candidateResult.value.candidates);
const suggestionIssue = computed(() => candidateResult.value.bodyIssue);

/* ---------------- 目标父规则 ---------------- */

const isNewTarget = computed(() => targetKey.value === NEW_TARGET);
const selectedGroupId = computed(() =>
  groupTarget.value.target >= 0 ? (groupTarget.value.groupId ?? props.groups[groupTarget.value.target]?.id) : undefined,
);
const effectiveBusy = computed(() => !!props.busy || submitting.value);
const matchRequestInvalid = computed(() => !matchRequest.value.trim() || !isValidRegex(matchRequest.value.trim()));
const existingGroup = computed(() =>
  props.groups.find((group) => group.interfaceList?.some((rule) => rule.key === targetKey.value)),
);

/** 全局可能命中这条样本的父规则（分组与规则顺序都决定先后；目标分组只影响新规则落点） */
const candidates = computed<ParentCandidate[]>(() =>
  props.snapshot && groupTarget.value.target >= 0
    ? listParentCandidates(props.groups, props.snapshot.pageUrl, sample.value!)
    : [],
);
const actualWinner = computed(() =>
  props.snapshot && sample.value
    ? simulate({ groups: props.groups, pageUrl: props.snapshot.pageUrl, sample: sample.value }).parent
    : undefined,
);
const actualWinnerOrder = computed(
  () => candidates.value.find((candidate) => candidate.rule.key === actualWinner.value?.rule.key)?.order,
);
/** 同 URL / 同方法的父规则：默认追加到第一条，避免又新建一条重复规则 */
const exactCandidate = computed<ParentCandidate | undefined>(() => {
  const snapshot = props.snapshot;
  if (!snapshot) return undefined;
  let identity: ReturnType<typeof capturedIdentity>;
  try {
    identity = capturedIdentity(snapshot.request.url, snapshot.request.method);
  } catch {
    return undefined;
  }
  return candidates.value.find(
    (candidate) =>
      candidate.active && classifyCapturedTarget(candidate.rule, identity, snapshot.request.url) === 'exact',
  );
});

// 同 URL 已有规则时默认追加；用户自己动过目标/分组就不再抢选择
watch(
  exactCandidate,
  (candidate) => {
    if (!props.show || targetTouched || dirty.value) return;
    if (targetKey.value === NEW_TARGET && candidate) {
      targetKey.value = candidate.rule.key;
    }
  },
  { immediate: true, flush: 'sync' },
);

interface TargetOption {
  key: string;
  method: string;
  title: string;
  request: string;
  desc: string;
  badge?: string;
  badgeTone?: string;
}

/** 已有规则的动作摘要：请求改写几条、Mock 几个、JS 转换几个 */
function describeRule(rule: DefaultInterfaceObject): string {
  const schemes = requestSchemeCountOf(rule);
  const responses = responseSchemesOf(rule).filter((variant) => isResponseSchemeConfigured(variant));
  const mocks = responses.filter((variant) => executionModeOf(variant) === 'mock').length;
  const transforms = responses.length - mocks;
  const parts = [
    `${t('laneRequest')} ${schemes}`,
    `${t('mockBadge')} ${mocks}`,
    `${t('transformBadge')} ${transforms}`,
  ];
  if (rule.open === false) {
    parts.push(t('ruleDisabledLabel'));
  }
  return parts.join(' · ');
}

const targetOptions = computed<TargetOption[]>(() => {
  const options: TargetOption[] = [];
  const winner = actualWinner.value;
  // 没有同 URL 的已有规则时新建；有精确候选时默认追加到第一条（targetKey 由 exactCandidate 设置）
  options.push({
    key: NEW_TARGET,
    method: matchMethod.value,
    title: t('rwNewParent') + (matchRequest.value ? `：${matchMethod.value || '*'} ${matchRequest.value}` : ''),
    request: matchRequest.value,
    desc: winner ? tf('rwWarnShadowedBy', { n: actualWinnerOrder.value ?? 1 }) : t('rwCaptureNewRuleDesc'),
    badge: winner ? t('rwWarnParentShadowed') : undefined,
    badgeTone: winner ? 'is-warn' : undefined,
  });
  for (const candidate of candidates.value) {
    const rule = candidate.rule;
    const isWinner = candidate.rule.key === winner?.rule.key;
    options.push({
      key: rule.key,
      method: rule.matchMethod || '*',
      title: `${candidate.group.summaryText} · ${rule.alias || rule.requestDes || rule.request}`,
      request: rule.request,
      desc: `${tf('rwCandidateOrder', { n: candidate.order })} · ${describeRule(rule)}`,
      badge: isWinner
        ? t('rwCandidateWinner')
        : candidate.active
          ? winner
            ? tf('rwWarnShadowedBy', { n: actualWinnerOrder.value ?? 1 })
            : t('rwCandidateMayNotWin')
          : t('rwCandidateInactive'),
      badgeTone: isWinner ? 'is-winner' : 'is-warn',
    });
  }
  return options;
});

const selectedRule = computed(() => targetOptions.value.find((option) => option.key === targetKey.value));
/** 追加目标规则本体：匹配范围以它为准，界面上只读展示 */
const existingRule = computed<DefaultInterfaceObject | undefined>(() => {
  if (isNewTarget.value) return undefined;
  for (const group of props.groups) {
    const rule = group.interfaceList?.find((item) => item.key === targetKey.value);
    if (rule) return rule;
  }
  return undefined;
});

/* ---------------- 样本执行分支 ---------------- */

/** 草稿方案保存后所属的位置 */
const simulation = computed(() => {
  const snapshotScheme = draftScheme.value ?? initialScheme.value;
  return simulate({
    groups: props.groups,
    pageUrl: props.snapshot?.pageUrl,
    sample: sample.value ?? { url: 'about:blank', method: 'GET' },
    statusAssume: statusAssume.value,
    draft: {
      kind: 'request',
      target: isNewTarget.value ? 'new' : targetKey.value,
      groupId: selectedGroupId.value,
      newGroupName: groupTarget.value.name,
      match: {
        matchMethod: matchMethod.value,
        matchType: 'regex',
        request: matchRequest.value,
        pageUrlFilter: undefined,
      },
      scheme: snapshotScheme,
    },
  });
});

const branch = computed(() => simulation.value.branch);
const draftRequestSelected = computed(() => {
  const expected = draftScheme.value ?? initialScheme.value;
  return !!simulation.value.request && simulation.value.request.id === expected.id;
});
let baseline = '';
watch(
  () => ({
    targetKey: targetKey.value,
    group: groupTarget.value,
    method: matchMethod.value,
    request: matchRequest.value,
    scheme: draftScheme.value ?? initialScheme.value,
  }),
  (draft) => {
    if (props.show) {
      dirty.value = JSON.stringify(draft) !== baseline;
    }
  },
  { deep: true },
);
/** 一句话结论：这条样本保存后怎么走。遮挡 / 停用优先于分支本身 */
const branchText = computed(() => {
  const result = simulation.value;
  if (result.winner && result.winner !== result.parent) return t('rwWarnParentShadowed');
  if (result.request && !draftRequestSelected.value && result.branch !== 'mock') {
    return tf('rwRequestSchemeShadowed', { name: result.request.name || t('rwSchemeName') });
  }
  if (!result.parent || result.warnings.includes('parent-disabled') || result.warnings.includes('parent-inactive')) {
    return t('rwBranchInactive');
  }
  if (result.branch === 'mock') return t('rwBranchMock');
  if (result.branch === 'rewrite') return t('rwBranchRewrite');
  return t('rwBranchReal');
});
const branchTone = computed(() => {
  if (branch.value === 'mock') return 'is-winner';
  if (branch.value === 'inactive' || simulation.value.warnings.includes('request-lane-off')) return 'is-warn';
  return '';
});

const warningTexts: Record<SimulationWarning, MessageKey> = {
  'parent-shadowed': 'rwWarnParentShadowed',
  'parent-disabled': 'rwWarnParentDisabled',
  'parent-inactive': 'rwWarnParentInactive',
  'request-lane-off': 'rwWarnRequestLaneOff',
  'mock-shadows-request': 'rwWarnMockShadowsRequest',
};
function warningText(warning: SimulationWarning): string {
  return t(warningTexts[warning]);
}

/* ---------------- 生命周期 ---------------- */

/** 打开 / 换样本：按捕获重置草稿与匹配范围 */
function reset(): void {
  const snapshot = props.snapshot;
  initialScheme.value = {
    ...defaultRequestScheme(),
    id: crypto.randomUUID(),
    name: '',
    conditions: [],
    conditionMode: 'all',
    actions: {},
  };
  draftScheme.value = null;
  dirty.value = false;
  discardOpen.value = false;
  statusAssume.value = undefined;
  targetKey.value = NEW_TARGET;
  targetTouched = false;
  if (!snapshot) return;
  let identity: ReturnType<typeof capturedIdentity>;
  try {
    identity = capturedIdentity(snapshot.request.url, snapshot.request.method);
  } catch {
    identity = { family: 'http', origin: '', pathname: snapshot.request.url, method: snapshot.request.method };
  }
  const match = capturedMatchFields(identity);
  matchMethod.value = match.matchMethod;
  matchRequest.value = match.request;
  groupTouched = false;
  groupTarget.value = firstGroupTarget();
  targetKey.value = exactCandidate.value?.rule.key ?? NEW_TARGET;
  if (targetKey.value !== NEW_TARGET) {
    const targetIndex = props.groups.findIndex((group) =>
      group.interfaceList?.some((rule) => rule.key === targetKey.value),
    );
    const targetGroup = props.groups[targetIndex];
    if (targetGroup) {
      groupTarget.value = { target: targetIndex, groupId: targetGroup.id, name: targetGroup.summaryText };
    }
  }
  baseline = JSON.stringify({
    targetKey: targetKey.value,
    group: groupTarget.value,
    method: matchMethod.value,
    request: matchRequest.value,
    scheme: initialScheme.value,
  });
}

function firstGroupTarget(): GroupTarget {
  return props.groups.length
    ? { target: 0, groupId: props.groups[0]?.id, name: t('newGroupName') }
    : { target: -1, name: t('newGroupName') };
}

function onGroupChange(value: GroupTarget): void {
  groupTouched = true;
  targetTouched = true;
  groupTarget.value = value;
  targetKey.value = NEW_TARGET;
}
function selectTarget(key: string): void {
  targetTouched = true;
  targetKey.value = key;
  if (key === NEW_TARGET) return;
  const groupIndex = props.groups.findIndex((group) => group.interfaceList?.some((rule) => rule.key === key));
  const group = props.groups[groupIndex];
  if (group) {
    groupTouched = true;
    groupTarget.value = { target: groupIndex, groupId: group.id, name: group.summaryText };
  }
}

// 快照先到、规则列表后到：等列表可用后再把默认分组落下去，已有规则检查才有内容
watch(
  () => props.groups,
  (groups) => {
    if (props.show && !groupTouched && groups.length && groupTarget.value.target < 0) {
      groupTarget.value = firstGroupTarget();
    }
  },
  { flush: 'sync' },
);

watch(
  () => [props.show, props.snapshot] as const,
  ([show]) => {
    if (show) {
      const active = document.activeElement;
      focusReturnTarget =
        props.focusOrigin ?? (active instanceof HTMLElement && active !== document.body ? active : null);
      reset();
    }
  },
  { immediate: true, flush: 'sync' },
);

function restoreFocus(): void {
  const target = focusReturnTarget;
  focusReturnTarget = null;
  if (!target?.isConnected || target.matches(':disabled') || target.getClientRects().length === 0) return;
  target.focus({ preventScroll: true });
}

function onDraftChange(): void {
  draftScheme.value = editorRef.value?.currentScheme() ?? null;
}

function requestClose(): void {
  if (discardOpen.value || submitting.value) return;
  if (!dirty.value) {
    emit('close');
    return;
  }
  discardOpen.value = true;
}

function discardAndClose(): void {
  discardOpen.value = false;
  emit('close');
}

/* ---------------- 保存 ---------------- */

const VALIDATION_TEXT: Record<Exclude<RequestSchemeValidation, 'ok'>, MessageKey> = {
  empty: 'rwNeedOneAction',
  incomplete: 'rwIncompleteRows',
  invalid: 'rwInvalidActions',
};

async function save(): Promise<void> {
  const editor = editorRef.value;
  if (!editor || !props.snapshot || effectiveBusy.value) return;
  const { status } = editor.validate();
  if (status !== 'ok') {
    submitError.value = t(VALIDATION_TEXT[status]);
    editor.focusFirstProblem();
    return;
  }
  if (isNewTarget.value && matchRequestInvalid.value) {
    submitError.value = t('rwIssueUrlInvalid');
    return;
  }
  submitting.value = true;
  submitError.value = '';
  try {
    const scheme = editor.build()!;
    const result = await commitRequestScheme({
      targetRuleKey: isNewTarget.value ? undefined : targetKey.value,
      groupId: selectedGroupId.value,
      expectedGroup: existingGroup.value ?? props.groups.find((group) => group.id === selectedGroupId.value),
      newGroupName: groupTarget.value.name,
      match: {
        matchMethod: matchMethod.value,
        matchType: 'regex',
        request: matchRequest.value.trim(),
        pageUrlFilter: undefined,
      },
      scheme,
    });
    const lines = requestSchemeLines(scheme.actions).length;
    emit('saved', { ...result, summary: `${lines} ${t('rwItemsConfigured')}` });
    emit('close');
  } catch (error) {
    submitError.value =
      error instanceof Error && error.message === 'stale-target' ? t('captureTargetChanged') : t('captureAddFailed');
  } finally {
    submitting.value = false;
  }
}

const submitError = ref('');
const error = computed(() => submitError.value || props.error || '');

function onGlobalKeydown(event: KeyboardEvent): void {
  if (!props.show || discardOpen.value) return;
  if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
  event.preventDefault();
  event.stopPropagation();
  void save();
}
onMounted(() => window.addEventListener('keydown', onGlobalKeydown, true));
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown, true));
</script>
