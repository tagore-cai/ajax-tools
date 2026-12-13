<template>
  <n-modal
    :show="show"
    preset="card"
    :title="snapshots.length > 1 ? t('batchAddTitle') : t('addToIntercept')"
    content-class="at-captured-add-content"
    style="width: 900px; max-width: 96vw; max-height: 90dvh"
    :mask-closable="false"
    :close-on-esc="false"
    :closable="!busy"
    :on-esc="requestClose"
    :on-close="onModalClose"
  >
    <div class="at-captured-add-scroll">
      <div class="un-batch-row">
        <span>{{ t('chooseGroup') }}</span>
        <GroupPicker v-model="primary" :groups="groups" :disabled="busy" />
      </div>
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
      <div class="at-captured-summary" aria-live="polite">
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
            itemResult(destination, snapshot)?.issues.length ||
            destination.choices[index]!.resolution === 'skip'
          "
          :key="snapshot.captureId"
          class="at-captured-item"
          :class="'is-' + snapshotReadiness(snapshot)"
        >
          <b
            >#{{ index + 1 }} · {{ snapshot.request.method || snapshot.request.family }} · {{ snapshot.request.url }}</b
          >
          <small>{{ snapshot.response.status }} · {{ snapshot.response.mime }}</small>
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
          <n-select
            v-model:value="destination.choices[index]!.targetRuleKey"
            :options="ruleOptions(destination.groupId, snapshot)"
            size="small"
            :disabled="busy || destination.choices[index]!.createIndependent"
          />
          <label class="at-captured-independent"
            ><input
              :checked="!!destination.choices[index]!.createIndependent"
              type="checkbox"
              :disabled="busy"
              @change="onIndependentChange(destination.choices[index]!, ($event.target as HTMLInputElement).checked)"
            />
            {{ t('captureIndependent') }}</label
          >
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
          <n-select
            v-if="needsResolution(destination, snapshot) || destination.choices[index]!.resolution !== 'append'"
            v-model:value="destination.choices[index]!.resolution"
            :options="resolutionOptionsFor(destination, snapshot)"
            size="small"
            :disabled="busy"
          />
          <label v-if="hasUnknownIssue(destination, snapshot)"
            ><input v-model="destination.choices[index]!.acknowledgeUnknown" type="checkbox" :disabled="busy" />
            {{ t('captureAcknowledgeUnknown') }}</label
          >
          <div
            class="at-captured-preview"
            :class="{ 'has-issues': itemResult(destination, snapshot)?.issues.length }"
            role="status"
          >
            {{
              itemResult(destination, snapshot)?.issues.map(issueLabel).join(' · ') ||
              actionLabel(itemResult(destination, snapshot)?.action)
            }}
          </div>
        </article>
      </section>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <span aria-live="polite">{{ totals }}</span>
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
import { cloneRules } from '../../../utils/storage/ruleMutations';
import { t } from '../../../utils/i18n';
import { readinessDescription, readinessLabel, readinessNeedsAction, snapshotReadiness } from '../lib/captureReadiness';

const props = defineProps<{
  show: boolean;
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
const candidates = computed(() => props.snapshots.map((snapshot) => capturedConditionCandidates(snapshot).candidates));
const suggestions = computed(() => capturedSuggestions(props.snapshots));
const primaryId = computed(() =>
  primary.value.target >= 0 ? (primary.value.groupId ?? props.groups[primary.value.target]?.id) : undefined,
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
const totals = computed(
  () =>
    `${destinations.value.length} ${t('captureDestinationCount')} · ${preview.value.items.filter((item) => !item.issues.length && !['skipped', 'duplicate'].includes(item.action)).length} ${t('captureChanges')} · ${skippedCount.value} ${t('captureSkippedCount')} · ${preview.value.items.filter((item) => item.issues.length).length} ${t('captureUnresolved')}`,
);
const onlyProblems = ref(false);
const problemCount = computed(
  () => preview.value.items.filter((item) => item.issues.length || item.action === 'unresolved').length,
);
const readyCount = computed(
  () => preview.value.items.filter((item) => !item.issues.length && item.action !== 'skipped').length,
);
const skippedCount = computed(() => preview.value.items.filter((item) => item.action === 'skipped').length);
const changeCount = computed(
  () =>
    preview.value.items.filter((item) => !item.issues.length && !['skipped', 'duplicate'].includes(item.action)).length,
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
watch(destinationIds, initializeDrafts, { immediate: true, flush: 'sync' });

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
  return resultIssues(destination, snapshot).length > 0;
}

function resolutionOptionsFor(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot) {
  const issues = resultIssues(destination, snapshot);
  // 同条件（含两条都无条件）的方案按顺序只会命中前一条：必须明确更新目标方案，或把新方案存为停用
  const hasConflict = issues.includes('same-conditions');
  const permitted = resolutionOptions.value.filter(
    (option) => ['skip', 'append', 'disabled'].includes(option.value) || (hasConflict && option.value === 'update'),
  );
  return permitted;
}

function hasUnknownIssue(destination: CapturedAddDestination, snapshot: CapturedExchangeSnapshot): boolean {
  return resultIssues(destination, snapshot).some((issue) => ['parent-unknown', 'condition-unknown'].includes(issue));
}

function skipProblems(): void {
  const problemIds = new Set(
    preview.value.items
      .filter((item) => item.issues.length || item.action === 'unresolved')
      .map((item) => `${item.groupId}:${item.captureId}`),
  );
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
  .at-captured-item {
    padding: 8px;
  }
  .ajax-tools-modal-footer > span {
    flex-basis: 100%;
  }
}
</style>
