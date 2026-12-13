<template>
  <n-modal
    :show="show"
    preset="card"
    :title="snapshots.length > 1 ? t('batchAddTitle') : t('captureAddResponseTitle')"
    :content-class="['at-captured-add-content', snapshots.length === 1 ? 'is-single-capture' : 'is-batch-capture']"
    :style="{ width: snapshots.length === 1 ? '760px' : '1000px', maxWidth: '96vw', maxHeight: '90dvh' }"
    :mask-closable="false"
    :close-on-esc="false"
    :auto-focus="false"
    :closable="!busy"
    :on-esc="requestClose"
    :on-close="onModalClose"
    @after-leave="restoreFocus"
  >
    <div ref="scrollContainer" class="at-captured-add-scroll">
      <div v-if="snapshots.length === 1 && snapshots[0]" class="at-captured-single-intro">
        <div class="at-captured-single-path">
          <strong>{{ snapshots[0].request.method || snapshots[0].request.family }}</strong>
          <code :title="snapshots[0].request.url">{{ snapshots[0].request.url }}</code>
        </div>
        <span class="at-captured-single-meta">
          {{ snapshots[0].response.status ?? '—' }} · {{ snapshots[0].response.mime || t('captureUnknownMime') }} ·
          {{ snapshots[0].response.text?.length ?? 0 }} {{ t('captureChars') }}
        </span>
      </div>
      <section class="at-captured-section">
        <h3 v-if="snapshots.length === 1">{{ t('captureSaveLocation') }}</h3>
        <div class="un-batch-row">
          <span>{{ t('chooseGroup') }}</span>
          <GroupPicker v-model="primary" :groups="groups" :disabled="busy" />
        </div>
      </section>
      <div v-if="snapshots.length === 1" class="at-captured-distribute">
        <label><input v-model="multi" type="checkbox" :disabled="busy" /> {{ t('captureMultiEnable') }}</label>
        <div v-if="multi" class="at-captured-additional">
          <label v-for="group in additionalGroups" :key="group.id"
            ><input v-model="additionalIds" type="checkbox" :value="group.id" :disabled="busy" />
            {{ group.summaryText }}</label
          >
        </div>
      </div>
      <section v-if="suggestions.length" class="at-captured-suggestions">
        <b>{{ t('captureSuggestions') }}</b>
        <p>{{ t('captureSuggestionsHint') }} · {{ Math.min(snapshots.length, 100) }}/{{ snapshots.length }}</p>
        <n-button
          v-for="suggestion in suggestions"
          :key="suggestion.fields.join()"
          size="small"
          :disabled="busy"
          @click="applyTemplate(suggestion.fields)"
          >{{ suggestion.fields.join(' + ') }} · {{ suggestion.coverage }}</n-button
        >
        <n-button v-if="templateBackup" size="small" :disabled="busy" @click="undoTemplate">{{
          t('captureUndoTemplate')
        }}</n-button>
      </section>
      <p v-if="templateNotice" role="status">{{ templateNotice }}</p>
      <div v-if="snapshots.length > 1" class="at-captured-summary" aria-live="polite">
        {{ snapshots.length }} {{ t('captureSummarySelected') }} · {{ readyCount }} {{ t('captureSummaryReady') }} ·
        {{ problemCount }} {{ t('captureUnresolved') }}
        <label><input v-model="onlyProblems" type="checkbox" /> {{ t('captureOnlyProblems') }}</label>
        <n-button v-if="problemCount" size="tiny" :disabled="busy" @click="skipProblems"
          >{{ t('captureSkipProblems') }} · {{ problemCount }}</n-button
        >
      </div>
      <section
        v-for="destination in destinations"
        :key="destination.groupId || destination.newGroupId"
        class="at-captured-destination"
      >
        <h3>
          {{
            groups.find((group) => group.id === destination.groupId)?.summaryText || primary.name || t('newGroupName')
          }}
        </h3>
        <article
          v-for="(snapshot, index) in snapshots"
          v-show="
            !onlyProblems ||
            readinessNeedsAction(snapshotReadiness(snapshot)) ||
            needsResolution(destination, snapshot) ||
            destination.choices[index]!.resolution === 'skip'
          "
          :key="snapshot.captureId"
          class="at-captured-item"
          :class="'is-' + snapshotReadiness(snapshot)"
          :data-capture-unresolved="needsResolution(destination, snapshot) ? '' : undefined"
          :tabindex="needsResolution(destination, snapshot) ? -1 : undefined"
        >
          <div v-if="snapshots.length > 1" class="at-captured-item-head">
            <b v-if="snapshots.length > 1">#{{ index + 1 }} · </b>
            <b>{{ snapshot.request.method || snapshot.request.family }}</b>
            <code :title="snapshot.request.url">{{ snapshot.request.url }}</code>
            <span class="at-rule-spacer"></span>
            <small
              >{{ snapshot.response.status ?? '—' }} · {{ snapshot.response.mime || t('captureUnknownMime') }}</small
            >
          </div>
          <div
            class="at-capture-status"
            :class="{ 'needs-action': readinessNeedsAction(snapshotReadiness(snapshot)) }"
            :title="readinessDescription(snapshotReadiness(snapshot))"
            role="status"
          >
            {{ readinessNeedsAction(snapshotReadiness(snapshot)) ? '△' : '✓' }}
            {{ readinessLabel(snapshotReadiness(snapshot)) }} · {{ readinessDescription(snapshotReadiness(snapshot)) }}
          </div>
          <small v-if="!snapshot.pageUrl" class="at-captured-page-unknown" role="status">{{
            t('capturePageContextUnknown')
          }}</small>
          <n-button
            v-if="
              retryableCaptureIds.includes(snapshot.captureId) &&
              ['timeout', 'read-failed', 'unavailable'].includes(snapshotReadiness(snapshot))
            "
            size="tiny"
            :loading="retryingCaptureId === snapshot.captureId"
            :disabled="busy || !!retryingCaptureId"
            @click="emit('retry', snapshot.captureId)"
            >{{ t('captureRetryRead') }}</n-button
          >
          <div class="at-captured-section">
            <h4>{{ t('captureTargetRule') }}</h4>
            <div class="at-captured-target-row">
              <n-select
                v-model:value="destination.choices[index]!.targetRuleKey"
                :options="ruleOptions(destination.groupId, snapshot)"
                size="small"
                :disabled="busy || destination.choices[index]!.createIndependent"
                :aria-label="t('captureTargetRule')"
              />
              <label class="at-captured-independent"
                ><input
                  :checked="!!destination.choices[index]!.createIndependent"
                  type="checkbox"
                  :disabled="busy"
                  @change="
                    onIndependentChange(destination.choices[index]!, ($event.target as HTMLInputElement).checked)
                  "
                />
                {{ t('captureIndependent') }}</label
              >
            </div>
          </div>
          <div class="at-captured-section">
            <h4>{{ t('captureEffectiveConditions') }}</h4>
            <details>
              <summary>{{ t('variantConditions') }} · {{ destination.choices[index]!.conditions.length }}</summary>
              <label v-for="candidate in candidates[index]" :key="candidate.id" class="at-captured-candidate">
                <input
                  type="checkbox"
                  :checked="hasCondition(destination.choices[index]!, candidate)"
                  :disabled="busy || !candidate.op"
                  @change="toggleCondition(destination.choices[index]!, candidate)"
                />
                <span
                  >{{ candidate.field }}.{{ candidate.key }} =
                  {{ candidate.sensitive ? '••••••' : String(candidate.value) }}</span
                >
                <small v-if="candidate.sensitive">{{ t('captureSensitive') }}</small>
                <small v-else-if="candidate.volatile">{{ t('captureVolatile') }}</small>
                <small v-else-if="!candidate.op">{{ t('captureUnsupportedField') }}</small>
              </label>
            </details>
            <details>
              <summary>{{ t('captureEditConditions') }}</summary>
              <FilterListEditor
                v-model="destination.choices[index]!.conditions"
                v-model:mode="destination.choices[index]!.conditionMode"
                :fields="conditionFields"
                :readonly="busy"
                compact
              />
            </details>
          </div>
          <div class="at-captured-section">
            <h4>{{ t('captureResponseContent') }}</h4>
            <details>
              <summary>{{ t('capturePreviewResponse') }}</summary>
              <pre class="at-captured-response-preview">{{
                snapshot.response.text ?? t('captureBodyUnavailable')
              }}</pre>
              <div v-if="snapshot.response.headers.length" class="at-captured-response-headers">
                <span v-for="header in snapshot.response.headers" :key="header.name + header.value">
                  <b>{{ header.name }}:</b> {{ header.value }}
                </span>
              </div>
            </details>
          </div>
          <div
            v-if="needsResolution(destination, snapshot) || destination.choices[index]!.resolution !== 'append'"
            class="at-captured-resolution"
          >
            <h4>{{ t('captureConflictResolution') }}</h4>
            <n-select
              v-model:value="destination.choices[index]!.resolution"
              :options="resolutionOptionsFor(destination, snapshot)"
              size="small"
              :disabled="busy"
              :aria-label="t('captureConflictResolution')"
            />
            <n-select
              v-if="
                destination.choices[index]!.resolution === 'update' && updateTargets(destination, snapshot).length > 1
              "
              v-model:value="destination.choices[index]!.updateVariantId"
              :options="
                updateTargets(destination, snapshot).map((variant, targetIndex) => ({
                  label: updateTargetLabel(variant, targetIndex),
                  value: variant.id,
                }))
              "
              size="small"
              :disabled="busy"
              :aria-label="t('captureUpdateTarget')"
            />
          </div>
          <label v-if="hasUnknownIssue(destination, snapshot)"
            ><input v-model="destination.choices[index]!.acknowledgeUnknown" type="checkbox" :disabled="busy" />
            {{ t('captureAcknowledgeUnknown') }}</label
          >
          <div
            class="at-captured-preview"
            :class="{ 'has-issues': itemResult(destination, snapshot)?.issues.length }"
            role="status"
          >
            <strong>{{ t('captureSampleResult') }}:</strong>
            {{
              itemResult(destination, snapshot)?.issues.map(issueLabel).join(' · ') ||
              actionLabel(itemResult(destination, snapshot)?.action)
            }}
          </div>
        </article>
      </section>
      <div v-if="error" class="at-captured-recheck" role="alert">
        <p>{{ error }}</p>
        <n-button size="small" :disabled="busy" @click="emit('refresh')">{{ t('captureRecheck') }}</n-button>
      </div>
    </div>
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <span v-if="!problemCount" aria-live="polite">{{ totals }}</span>
        <span v-else class="at-captured-footer-blocked" role="status">
          {{ tf('captureResolveBeforeSubmit', { count: problemCount }) }} · {{ firstProblemReason }}
          <button type="button" class="at-link-btn" @click="focusFirstProblem">{{ t('captureResolveFirst') }}</button>
        </span>
        <n-button size="small" :disabled="busy" @click="requestClose">{{ t('cancel') }}</n-button>
        <n-button
          size="small"
          type="primary"
          :loading="busy"
          :disabled="!preview?.ready"
          @click="emit('confirm', destinations)"
          >{{ t('captureSubmitCounts') }} · {{ changeCount }}</n-button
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
import { computed, ref, watch } from 'vue';
import type { AjaxDataListObject, FilterField, RuleFilter } from '../../../types';
import type { ResponseVariant } from '../../../types';
import FilterListEditor from '../../../components/rules/FilterListEditor.vue';
import type { CapturedExchangeSnapshot } from '../../../utils/capture/capturedExchange';
import GroupPicker, { type GroupTarget } from '../../../components/ui/GroupPicker.vue';
import {
  capturedConditionCandidates,
  conditionFromCandidate,
  type CapturedConditionCandidate,
} from '../../../utils/rules/capturedConditions';
import {
  planCapturedAdd,
  type CapturedAddChoice,
  type CapturedAddDestination,
} from '../../../utils/rules/capturedAddPlan';
import { capturedFieldTemplate, capturedSuggestions } from '../../../utils/rules/capturedSuggestions';
import { classifyCapturedTarget } from '../../../utils/rules/capturedIdentity';
import { capturedRuleDraft } from '../../../utils/rules/capturedRuleDraft';
import { conditionSignature } from '../../../utils/rules/responsePlan';
import { executionModeOf, normalizeRule } from '@ajax-tools/rule-engine';
import { cloneRules } from '../../../utils/storage/ruleMutations';
import { t, tf } from '../../../utils/i18n';
import { readinessDescription, readinessLabel, readinessNeedsAction, snapshotReadiness } from '../lib/captureReadiness';

const props = defineProps<{
  show: boolean;
  focusOrigin?: HTMLElement | null;
  snapshots: CapturedExchangeSnapshot[];
  groups: AjaxDataListObject[];
  retryableCaptureIds: string[];
  retryingCaptureId: string;
  busy?: boolean;
  error?: string;
}>();
const conditionFields: FilterField[] = ['query', 'body'];
const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'retry', captureId: string): void;
  (event: 'refresh'): void;
  (event: 'confirm', value: CapturedAddDestination[]): void;
}>();
const primary = ref<GroupTarget>({ target: -1, name: '' });
const newGroupId = ref('');
const multi = ref(false);
const additionalIds = ref<string[]>([]);
const drafts = ref<Record<string, CapturedAddChoice[]>>({});
const templateBackup = ref<Record<string, CapturedAddChoice[]> | null>(null);
const templateAdded = ref<Record<string, RuleFilter>>({});
const conditionOrigins = ref<Record<string, string>>({});
const templateNotice = ref('');
const discardOpen = ref(false);
const baseline = ref('');
const scrollContainer = ref<HTMLElement | null>(null);
let focusReturnTarget: HTMLElement | null = null;
const candidates = computed(() => props.snapshots.map((snapshot) => capturedConditionCandidates(snapshot).candidates));
const suggestions = computed(() => capturedSuggestions(props.snapshots));
const primaryId = computed(
  () => primary.value.groupId ?? (primary.value.target >= 0 ? props.groups[primary.value.target]?.id : undefined),
);
const additionalGroups = computed(() => props.groups.filter((group) => group.id !== primaryId.value));
const destinationIds = computed(() => [
  primaryId.value ?? 'new',
  ...(multi.value && props.snapshots.length === 1 ? additionalIds.value.filter((id) => id !== primaryId.value) : []),
]);
const destinations = computed<CapturedAddDestination[]>(() =>
  destinationIds.value.map((id) => ({
    groupId: id === 'new' ? undefined : id,
    newGroupId: id === 'new' ? newGroupId.value : undefined,
    newGroupName: id === 'new' ? primary.value.name : undefined,
    choices: drafts.value[id] ?? [],
  })),
);
const draftSignature = computed(() => JSON.stringify([primary.value, multi.value, additionalIds.value, drafts.value]));
const preview = computed(() => planCapturedAdd(props.groups, props.snapshots, destinations.value));
const onlyProblems = ref(false);
const problems = computed(() =>
  preview.value.items.filter((item) => item.issues.length || item.action === 'unresolved'),
);
const problemCount = computed(() => problems.value.length);
const firstProblemReason = computed(() => issueLabel(problems.value[0]?.issues[0] ?? ''));
function focusFirstProblem(): void {
  const firstProblem = scrollContainer.value?.querySelector<HTMLElement>('[data-capture-unresolved]');
  if (!firstProblem) return;
  firstProblem.focus({ preventScroll: true });
  const details = firstProblem.querySelector('.at-captured-resolution') ?? firstProblem;
  details.scrollIntoView({ block: 'center' });
}
const readyCount = computed(
  () => preview.value.items.filter((item) => !item.issues.length && item.action !== 'skipped').length,
);
const skippedCount = computed(() => preview.value.items.filter((item) => item.action === 'skipped').length);
const changeCount = computed(
  () =>
    preview.value.items.filter((item) => !item.issues.length && !['skipped', 'duplicate'].includes(item.action)).length,
);
const totals = computed(
  () =>
    `${destinations.value.length} ${t('captureDestinationCount')} · ${changeCount.value} ${t('captureChanges')} · ${skippedCount.value} ${t('captureSkippedCount')}`,
);
const resolutionOptions = computed(() => [
  { label: t('captureResolveAuto'), value: 'append' },
  { label: t('captureResolveUpdate'), value: 'update' },
  { label: t('captureResolveDisabled'), value: 'disabled' },
  { label: t('captureResolveSkip'), value: 'skip' },
]);

watch(
  () => props.show,
  (show) => {
    if (!show) return;
    drafts.value = {};
    templateBackup.value = null;
    templateAdded.value = {};
    conditionOrigins.value = {};
    templateNotice.value = '';
    onlyProblems.value = false;
    discardOpen.value = false;
    multi.value = false;
    additionalIds.value = [];
    newGroupId.value = crypto.randomUUID();
    // 同 URL 已有规则时，默认落到那条规则所在分组，而不是永远第一组
    const exact = props.snapshots[0] ? firstExactRule(props.groups, props.snapshots[0]) : undefined;
    const target = exact ? props.groups.indexOf(exact.group) : props.groups.length ? 0 : -1;
    primary.value = {
      target,
      groupId: exact?.group.id ?? props.groups[0]?.id,
      name: t('newGroupName'),
    };
    initializeDrafts(destinationIds.value);
    baseline.value = draftSignature.value;
  },
  { immediate: true },
);
/** 分组内第一条同 URL / 同方法的规则 */
function firstExactRule(groups: AjaxDataListObject[], snapshot: CapturedExchangeSnapshot) {
  for (const group of groups) {
    for (const rule of group.interfaceList ?? []) {
      if (classifyCapturedTarget(rule, snapshot.request, snapshot.request.url) === 'exact') {
        return { group, rule };
      }
    }
  }
  return undefined;
}
function initializeDrafts(ids: string[]): void {
  for (const id of ids) {
    if (!drafts.value[id]) {
      const group = id === 'new' ? undefined : props.groups.find((entry) => entry.id === id);
      drafts.value[id] = props.snapshots.map((snapshot) => ({
        captureId: snapshot.captureId,
        conditions: [],
        conditionMode: 'all',
        resolution: 'append',
        // 同 URL 已有规则时直接选中第一条；不再让“自动规则”在多个候选里犹豫
        targetRuleKey: group ? (firstExactRule([group], snapshot)?.rule.key ?? '') : '',
      }));
    }
  }
}
watch(
  () => props.show,
  (show) => {
    if (show) {
      const active = document.activeElement;
      focusReturnTarget =
        props.focusOrigin ?? (active instanceof HTMLElement && active !== document.body ? active : null);
    }
  },
  { immediate: true, flush: 'sync' },
);
watch(destinationIds, initializeDrafts, { immediate: true, flush: 'sync' });

function restoreFocus(): void {
  const target = focusReturnTarget;
  focusReturnTarget = null;
  if (!target?.isConnected || target.matches(':disabled') || target.getClientRects().length === 0) return;
  target.focus({ preventScroll: true });
}

function requestClose(): void {
  if (props.busy) return;
  if (draftSignature.value !== baseline.value) {
    discardOpen.value = true;
    return;
  }
  emit('close');
}

function onModalClose(): boolean {
  requestClose();
  return false;
}

function discardAndClose(): void {
  discardOpen.value = false;
  emit('close');
}

function ruleOptions(groupId: string | undefined, snapshot: CapturedExchangeSnapshot) {
  return [
    { label: t('captureAutoRule'), value: '' },
    ...(props.groups.find((group) => group.id === groupId)?.interfaceList ?? [])
      .filter((rule) => classifyCapturedTarget(rule, snapshot.request, snapshot.request.url) !== 'incompatible')
      .map((rule) => ({ label: rule.alias || rule.requestDes || rule.request, value: rule.key })),
  ];
}

function hasCondition(choice: CapturedAddChoice, candidate: CapturedConditionCandidate): boolean {
  return choice.conditions.some((condition) => condition.field === candidate.field && condition.key === candidate.key);
}

function toggleCondition(choice: CapturedAddChoice, candidate: CapturedConditionCandidate): void {
  if (hasCondition(choice, candidate)) {
    const generated = choice.conditions.find(
      (condition) => condition.id && conditionOrigins.value[condition.id] === candidate.id,
    );
    if (!generated) return;
    const original = conditionFromCandidate(candidate);
    const wasCustomized =
      !original ||
      ['field', 'key', 'op', 'value'].some(
        (key) => generated[key as keyof RuleFilter] !== original[key as keyof RuleFilter],
      );
    if (wasCustomized) return;
    choice.conditions = choice.conditions.filter((condition) => condition.id !== generated.id);
    delete conditionOrigins.value[generated.id!];
  } else {
    const condition = conditionFromCandidate(candidate);
    if (condition) {
      const id = crypto.randomUUID();
      choice.conditions.push({ ...condition, id });
      conditionOrigins.value[id] = candidate.id;
    }
  }
}

function onIndependentChange(choice: CapturedAddChoice, enabled: boolean): void {
  choice.createIndependent = enabled;
  if (enabled) {
    choice.targetRuleKey = '';
  }
}

function applyTemplate(fields: string[]): void {
  templateBackup.value = cloneRules(drafts.value);
  templateAdded.value = {};
  templateNotice.value = '';
  for (const destination of destinations.value) {
    destination.choices.forEach((choice, index) => {
      const template = capturedFieldTemplate(props.snapshots[index]!, fields);
      for (const condition of template.conditions) {
        if (
          !choice.conditions.some((existing) => existing.field === condition.field && existing.key === condition.key)
        ) {
          choice.conditions.push(condition);
          templateAdded.value[condition.id!] = cloneRules(condition);
        }
      }
    });
  }
}

function undoTemplate(): void {
  if (!templateBackup.value) return;
  let preserved = false;
  for (const choices of Object.values(drafts.value)) {
    for (const choice of choices) {
      choice.conditions = choice.conditions.filter((condition) => {
        const added = condition.id ? templateAdded.value[condition.id] : undefined;
        if (!added) return true;
        if (JSON.stringify(added) === JSON.stringify(condition)) return false;
        preserved = true;
        return true;
      });
    }
  }
  templateNotice.value = preserved ? t('captureTemplateUndoPreserved') : '';
  templateBackup.value = null;
  templateAdded.value = {};
}

function resultIssues(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot): string[] {
  return itemResult(destination, snapshot)?.issues ?? [];
}

function needsResolution(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot): boolean {
  const result = itemResult(destination, snapshot);
  return !!result?.issues.length || result?.action === 'unresolved';
}

function resolutionOptionsFor(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot) {
  const issues = resultIssues(destination, snapshot);
  // 同条件（含两条都无条件）的方案按顺序只会命中前一条：必须明确更新目标方案，或把新方案存为停用
  const hasConflict = issues.includes('same-conditions') || issues.includes('missing-target');
  const permitted = resolutionOptions.value.filter(
    (option) => ['skip', 'append', 'disabled'].includes(option.value) || (hasConflict && option.value === 'update'),
  );
  return permitted;
}

/** Same-condition updates must name the exact existing variant when the rule has duplicates. */
function updateTargets(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot): ResponseVariant[] {
  const choice = destination.choices.find((entry) => entry.captureId === snapshot.captureId);
  if (!choice?.targetRuleKey) return [];
  const group = props.groups.find((entry) => entry.id === destination.groupId);
  const rule = group?.interfaceList.find((entry) => entry.key === choice.targetRuleKey);
  if (!rule) return [];
  try {
    const draft = capturedRuleDraft(snapshot, 'preview').responses?.[0];
    if (!draft) return [];
    const signature = conditionSignature(choice.conditions, choice.conditionMode ?? 'all');
    return normalizeRule(rule).responses.filter(
      (variant) =>
        executionModeOf(variant) === executionModeOf(draft) &&
        conditionSignature(variant.conditions, variant.conditionMode) === signature,
    );
  } catch {
    return [];
  }
}

function updateTargetLabel(variant: ResponseVariant, index: number): string {
  const name = variant.name?.trim() || `${t('responseTab')} ${index + 1}`;
  const status = variant.statusCode || t('statusDefault');
  return `${name} · ${status} · ${variant.open === false ? t('laneDisabled') : t('laneEnabled')}`;
}

function hasUnknownIssue(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot): boolean {
  return resultIssues(destination, snapshot).some((issue) => ['parent-unknown', 'condition-unknown'].includes(issue));
}

function skipProblems(): void {
  const problemIds = new Set(problems.value.map((item) => `${item.groupId}:${item.captureId}`));
  for (const destination of destinations.value) {
    const groupId =
      destination.groupId ??
      preview.value.list.find((group) => !props.groups.some((existing) => existing.id === group.id))?.id ??
      'new-group';
    destination.choices.forEach((choice) => {
      if (problemIds.has(`${groupId}:${choice.captureId}`)) {
        choice.resolution = 'skip';
      }
    });
  }
}

function itemResult(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot) {
  const groupId =
    destination.groupId ??
    preview.value.list.find((group) => !props.groups.some((existing) => existing.id === group.id))?.id;
  return preview.value.items.find((item) => item.groupId === groupId && item.captureId === snapshot.captureId);
}

function issueLabel(issue: string): string {
  if (issue === 'body-unavailable') return t('captureStateUnavailable') + ' · ' + t('captureUnavailableDescription');
  if (issue === 'body-truncated') return t('captureStateTruncated') + ' · ' + t('captureTruncatedDescription');
  if (issue === 'unsupported-encoding') return t('captureStateEncoding') + ' · ' + t('captureEncodingDescription');
  if (issue === 'unsupported-http-stream') return t('captureStateStream') + ' · ' + t('captureStreamDescription');
  if (issue === 'informational-status') {
    return t('captureStateInformational') + ' · ' + t('captureInformationalDescription');
  }
  if (issue === 'stale-target') return t('captureTargetChanged');
  if (issue === 'same-conditions') return t('captureIssueSameConditions');
  if (issue === 'ambiguous-rule' || issue === 'missing-target' || issue === 'possible-rule') {
    return t('captureIssueChooseRule');
  }
  if (issue === 'parent-unknown' || issue === 'condition-unknown') return t('captureIssueUnknown');
  if (issue === 'parent-rejects' || issue === 'condition-rejects' || issue === 'shadowed-sample') {
    return t('captureIssueRejected');
  }
  return t('captureIssueInvalid');
}

function actionLabel(action?: string): string {
  if (action === 'duplicate') return t('captureAlreadyExists');
  if (action === 'skipped') return t('captureResolveSkip');
  if (action === 'updated') return t('captureWillUpdate');
  if (action === 'created') return t('captureWillCreate');
  if (action === 'added') return t('captureWillAdd');
  return t('captureIssueInvalid');
}
</script>

<style scoped lang="scss">
.at-captured-distribute,
.at-captured-suggestions,
.at-captured-destination {
  margin-top: 16px;
}
.at-captured-single-intro {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 10px 12px;
  margin-bottom: 14px;
  border: 1px solid var(--at-border);
  border-radius: 8px;
  background: var(--at-surface-2);
}
.at-captured-single-path,
.at-captured-item-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.at-captured-single-path code,
.at-captured-item-head code {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.at-captured-single-path > strong {
  flex: 0 0 auto;
  white-space: nowrap;
}
.at-captured-single-path > code {
  flex: 1 1 auto;
}
.at-captured-single-meta,
.at-captured-item-head small {
  color: var(--at-muted);
  flex: 0 0 auto;
}
.at-captured-section {
  display: grid;
  gap: 8px;
  padding: 12px 0;
  border-bottom: 1px solid var(--at-border);
}
.at-captured-section > h3,
.at-captured-section > h4,
.at-captured-resolution > h4 {
  margin: 0;
  font-size: 12px;
  font-weight: 650;
}
.at-captured-section > h3 {
  font-size: 13px;
}
.at-captured-target-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
}
.at-captured-target-row > .n-select {
  min-width: 0;
}
.at-captured-independent {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.at-captured-response-preview {
  max-height: 180px;
  overflow: auto;
  padding: 10px;
  margin: 8px 0 0;
  border-radius: 6px;
  background: var(--at-surface-2);
  font:
    12px/1.5 ui-monospace,
    SFMono-Regular,
    Menlo,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.at-captured-response-headers {
  display: grid;
  gap: 4px;
  margin-top: 8px;
  color: var(--at-muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.at-captured-resolution {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 0.8fr);
  align-items: center;
  gap: 8px 12px;
  padding: 10px;
  border-radius: 6px;
  background: var(--at-surface-2);
}
.at-captured-resolution > h4 {
  grid-column: 1 / -1;
}
.at-captured-item-head > .at-rule-spacer {
  flex: 1 1 auto;
}
.at-captured-item-head > b,
.at-captured-item-head > code,
.at-captured-item-head > small {
  flex-shrink: 0;
}
.at-captured-single-intro + .at-captured-section .un-batch-row {
  display: grid;
  grid-template-columns: 100px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
}
.at-captured-additional {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 0;
}
.at-captured-item {
  display: grid;
  gap: 8px;
  padding: 12px;
  margin-top: 12px;
  border: 1px solid var(--at-border);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.is-single-capture .at-captured-item {
  padding: 0;
  border: 0;
  overflow: visible;
}
.is-single-capture .at-captured-item > .at-captured-section {
  padding: 12px 0;
}
.is-single-capture .at-captured-destination > h3 {
  display: none;
}
.at-captured-item > small {
  color: var(--at-muted);
}
.at-captured-item > .at-captured-page-unknown {
  color: var(--at-warning);
}
.at-captured-candidate {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 6px 0;
}
.at-captured-candidate > span {
  overflow-wrap: anywhere;
  min-width: 0;
}
.at-captured-preview {
  padding: 8px;
  background: var(--at-surface-2);
}
.at-captured-preview.has-issues {
  color: var(--at-warning);
}
.at-captured-suggestions .n-button {
  margin: 4px;
}
.at-captured-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}
.at-captured-item {
  min-width: 0;
}
.at-captured-item > .n-select {
  min-width: 0;
}
.at-captured-item details {
  min-width: 0;
}
.at-captured-item .at-filter-list {
  margin-top: 12px;
}
.ajax-tools-modal-footer {
  flex-wrap: wrap;
  align-items: center;
}
.ajax-tools-modal-footer > span {
  margin-right: auto;
  overflow-wrap: anywhere;
}
@media (max-width: 500px) {
  .at-captured-target-row,
  .at-captured-resolution {
    grid-template-columns: minmax(0, 1fr);
  }
  .at-captured-resolution > h4 {
    grid-column: auto;
  }
  .at-captured-single-intro + .at-captured-section .un-batch-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .at-captured-item-head {
    flex-wrap: wrap;
  }
  .at-captured-item-head code {
    flex-basis: 100%;
    order: 3;
  }
  .at-captured-item-head > .at-rule-spacer {
    display: none;
  }
  .at-captured-item {
    padding: 8px;
  }
  .ajax-tools-modal-footer > span {
    flex-basis: 100%;
  }
}
</style>
