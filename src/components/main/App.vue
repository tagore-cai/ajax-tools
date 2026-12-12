<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" style="height:100%;">
    <div class="ajax-tools-iframe-container">
      <TopBar
        ref="topbarRef"
        :embedded="embedded"
        :in-iframe="inIframe"
        :switch-on="ajaxToolsSwitchOn"
        :top-level-only="ajaxToolsTopLevelOnly"
        :non200="ajaxToolsSwitchOnNot200"
        :locale="locale"
        :search-text="searchText"
        :matched-count="matchedRuleCount"
        :total-count="totalRuleCount"
        :is-mac="isMac"
        :hidden-group-count="hiddenGroups.length"
        :show-unmatched="showUnmatched"
        :page-known="pageKnown"
        :version="version"
        @update:search-text="(v: string) => (searchText = v)"
        @toggle-master="toggleMaster"
        @toggle-skin="toggleSkin"
        @toggle-unmatched="toggleUnmatched"
        @update:top-level-only="onTopLevelOnlyChange"
        @update:non200="onNon200Change"
        @update:locale="(v: Locale) => onLocaleChange(v)"
        @add-group="onGroupAdd"
        @menu="runMenu"
        @pip="popupWindow(assetUrl('main.html'))"
      />

      <main class="ajax-tools-iframe-body" :class="{ 'is-paused': !ajaxToolsSwitchOn }">
        <n-alert v-if="ruleSaveError" type="error" :title="t('ruleSaveConflict')">
          {{ ruleSaveError }}
          <n-button size="small" @click="retryRuleSave">{{ t('ruleSaveRetry') }}</n-button>
          <n-button size="small" @click="reloadRuleDraft">{{ t('ruleSaveReload') }}</n-button>
        </n-alert>
        <div v-if="!ajaxToolsSwitchOn" class="at-paused-banner">
          <AppIcon name="pause" :size="14" />
          <span>{{ t('interceptPausedHint') }}</span>
          <button type="button" @click="toggleMaster">{{ t('resume') }}</button>
        </div>

        <div v-if="ajaxDataList.length < 1" class="at-empty">
          <div class="at-empty-icon"><AppIcon name="zap" :size="22" /></div>
          <h3>{{ t('emptyTitle') }}</h3>
          <p>{{ t('emptyDesc') }}</p>
          <div class="at-empty-actions">
            <n-button type="primary" size="small" @click="onGroupAdd">
              <template #icon><AppIcon name="plus" :size="15" /></template>
              {{ t('addGroup') }}
            </n-button>
            <n-button size="small" @click="importModalRef?.open()">
              <template #icon><AppIcon name="inbox" :size="15" /></template>
              {{ t('import') }}
            </n-button>
          </div>
          <p class="at-empty-foot">{{ t('emptyOrDevtools') }}</p>
        </div>

        <div v-else-if="hasSearch && matchedRuleCount === 0" class="at-empty at-empty-search">
          <div class="at-empty-icon"><AppIcon name="search" :size="22" /></div>
          <h3>{{ t('searchNoResultTitle') }}</h3>
          <p>{{ t('searchNoResultDesc') }}</p>
          <div class="at-empty-actions">
            <n-button size="small" @click="searchText = ''">{{ t('clearSearch') }}</n-button>
          </div>
        </div>

        <div v-if="ajaxDataList.length > 0 && visibleGroups.length === 0" class="at-empty at-empty-filtered">
          <div class="at-empty-icon"><AppIcon name="filter" :size="22" /></div>
          <h3>{{ t('allUnmatchedTitle') }}</h3>
          <p>{{ t('allUnmatchedDesc') }}</p>
          <div class="at-empty-actions">
            <n-button size="small" type="primary" @click="onShowUnmatchedChange(true)">
              <template #icon><AppIcon name="eye" :size="15" /></template>
              {{ t('showUnmatched') }}
            </n-button>
          </div>
        </div>

        <GroupCard
          v-for="view in visibleGroups"
          :key="view.index"
          v-show="groupHasMatches(view.group)"
          :group="view.group"
          :index="view.index"
          :read-only="false"
          :unmatched="!view.matched"
          :collapsed="isGroupCollapsed(view.group)"
          :searching="hasSearch"
          :visible="groupHasMatches(view.group)"
          :expanded-names="expandedOf(view.group)"
          :dragging-key="dragState?.groupIndex === view.index ? dragState?.key ?? null : null"
          :enabled-count="enabledCountOf(view.group)"
          :matched-count="matchedCountOf(view.group)"
          :menu-items="groupDropdownItems(view.index)"
          :rule-visible="matchesSearch"
          :rule-failures="ruleFailures"
          :drop-indicator="(i: number) => dropIndicatorFor(view.index, i)"
          @toggle-collapse="onGroupCollapseToggle(view.index)"
          @update-name="(v: string) => onGroupSummaryTextChange(view.index, v)"
          @update-page-filter="(v: string) => onGroupPageFilterChange(view.index, v)"
          @update-filter="(rows: RuleFilter[], mode: FilterMode) => onGroupFilterChange(view.index, rows, mode)"
          @toggle-enabled="(v: boolean) => onGroupOpenChange(view.index, v)"
          @menu="(k: string) => onGroupSelect(view.index, k)"
          @collapse-change="(names: string[]) => onCollapseChangeGuarded(view.index, names)"
          @add-rule="onInterfaceListAdd(view.index)"
          @drag-over-group="onGroupDragOver(view.index)"
          @drop-on-group="(event: DragEvent) => onGroupDrop(view.index, event)"
          @rule-field="(item: DefaultInterfaceObject, key: string, value: string | boolean) => onRuleFieldChange(item.key, view.index, view.group.interfaceList.indexOf(item), key, value)"
          @rule-edit="(item: DefaultInterfaceObject) => openEdit(view.index, view.group.interfaceList.indexOf(item), item)"
          @rule-filters="openFilters"
          @rule-delete="(key: string) => onInterfaceListDelete(view.index, key)"
          @rule-duplicate="(key: string) => duplicateRule(view.index, key)"
          @rule-copy-to-group="(item: DefaultInterfaceObject) => openRuleCopy(view.group.id!, item.key)"
          @rule-move="(key: string, placement: 'up' | 'down' | 'top' | 'bottom') => onRuleMoveCommand(view.index, key, placement)"
          @rule-toggle-lane="onLaneToggle"
          @rule-add-request-scheme="onRequestSchemeAdd"
          @rule-remove-request-scheme="onRequestSchemeRemove"
          @rule-duplicate-request-scheme="onRequestSchemeDuplicate"
          @rule-move-request-scheme="onRequestSchemeMove"
          @rule-update-request-scheme="onRequestSchemeUpdate"
          @rule-open-request-scheme-editor="openRequestSchemeEditor"
          @rule-add-variant="onVariantAdd"
          @rule-remove-variant="onVariantRemove"
          @rule-duplicate-variant="onVariantDuplicate"
          @rule-copy-variant-to-group="(item: DefaultInterfaceObject, id: string) => openRuleCopy(view.group.id!, item.key, id)"
          @rule-move-variant="onVariantMove"
          @rule-update-variant="onVariantUpdate"
          @rule-variant-binary="onVariantBinary"
          @rule-clear-variant-binary="onVariantClearBinary"
          @rule-format-variant="onVariantFormat"
          @rule-open-variant-editor="(item: DefaultInterfaceObject, id: string) => openVariantEditor(view.index, item, id)"
          @rule-drag-start="(item: DefaultInterfaceObject, event: DragEvent) => onRuleDragStart(view.index, item, event)"
          @rule-drag-over="(i: number, position: 'before' | 'after') => onRuleDragOver(view.index, i, position)"
          @rule-drop="(i: number, position: 'before' | 'after', copy: boolean) => onRuleDrop(view.index, i, position, copy)"
          @rule-drag-end="resetDrag"
        />
      </main>

      <RuleFiltersModal
        v-model:show="filtersOpen"
        :rule="filtersRule"
        :page-url-filter="filtersRule?.pageUrlFilter ?? ''"
        @save="onFiltersSave"
      />
      <RuleOperationHistory ref="operationHistoryRef" :show-trigger="false" />
      <ModifyDataModal ref="modifyModalRef" @save="onInterfaceListSave" @open-filters="onModalOpenFilters" />
      <VariantEditorModal ref="variantModalRef" @save="onVariantSave" />
      <RequestSchemeModal ref="requestSchemeModalRef" @save="onRequestSchemeSave" />
      <CopyToGroupModal
        :show="copyModalOpen"
        :groups="ajaxDataList"
        :source-group-id="copySourceGroupId"
        :source-rule="copySourceRule ?? defaultInterface()"
        :source-variant-id="copySourceVariantId"
        :preferred-target-group-id="copyPreferredTargetGroupId"
        :busy="copySubmitting"
        @close="copyModalOpen = false"
        @confirm="confirmRuleCopy"
      />
      <ImportHarModal ref="harModalRef" :groups="ajaxDataList" @imported="onImported" @imported-into="onImportedInto" />
      <ImportJsonModal ref="importModalRef" :groups="ajaxDataList" @imported="onImported" @imported-into="onImportedInto" @restored="onBackupRestored" @settings-imported="onBackupRestored" />
      <ExportBackupModal ref="backupModalRef" @exported="onBackupExported" />
      <ToastHost />
    </div>
  </n-config-provider>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed, h } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject, FilterMode, RequestScheme, RuleFailureRecord, RuleFilter, RuleLanes, UpdatePageMessage } from '../../types';
import { defaultAjaxDataList, defaultInterface, COLOR_MAP } from '../../utils/rules/constants';
import { getState, setState, StorageKey, normalizeAjaxDataList } from '../../utils/storage';
import { readRules, writeRules, cachedRuleSnapshot, RuleConflictError } from '../../utils/storage/ruleClient';
import { applyRulePatches, cloneRules, diffRules, ensureRuleIdentities, type RuleSnapshot } from '../../utils/storage/ruleMutations';
import { assetUrl } from '../../utils/storage/runtime';
import { popupWindow } from '../../utils/ui/pictureInPicture';
import ModifyDataModal, { type ModifyDataModalOnSave } from '../modals/ModifyDataModal.vue';
import VariantEditorModal, { type VariantEditorSave } from '../modals/VariantEditorModal.vue';
import RequestSchemeModal, { type RequestSchemeModalSave } from '../rules/RequestSchemeModal.vue';
import ImportJsonModal from '../modals/ImportJsonModal.vue';
import ImportHarModal from '../modals/ImportHarModal.vue';
import { t, locale, setLocale, initLocale, type Locale } from '../../utils/i18n';
import { textKindOf, formatTextByKind } from '../../utils/rules/textKind';
import ExportBackupModal from '../modals/ExportBackupModal.vue';
import RuleFiltersModal from '../rules/RuleFiltersModal.vue';
import CopyToGroupModal from '../rules/CopyToGroupModal.vue';
import RuleOperationHistory from '../rules/RuleOperationHistory.vue';
import { groupMatchesPage } from '../../utils/rules/groupScope';
import { normalizeRule, defaultVariant, newVariantId, binaryKeysOf } from '../../utils/rules/variant';
import { createLanes, requestSchemesOf } from '../../utils/rules/lanes';
import { executionModeOf } from '../../utils/rules/kind';
import { planRuleCopy, type RuleCopyMode } from '../../utils/rules/ruleCopyPlan';
import { readRuleFailures, RULE_FAILURES_KEY } from '../../utils/rules/ruleFailures';
import { planRuleImport, uniqueImportedRules } from '../../utils/rules/ruleImportPlan';
import { getEntry, putEntry, removeUnreferencedRuleResources } from '../../utils/storage/responseCache';
import type { ResponseVariant } from '../../types';
import AppIcon from '../ui/AppIcon.vue';
import TopBar from './TopBar.vue';
import GroupCard from './GroupCard.vue';
import { useRuleDrag } from './useRuleDrag';
import ToastHost from '../ui/ToastHost.vue';
import { showToast } from '../../utils/ui/toast';
import { themeOverrides } from '../../utils/ui/theme';
import { initSkin, setSkin, isDark } from '../../utils/ui/skin';
import { collectSettings, buildSettingsFile } from '../../utils/storage/settingsFile';
import { exportJSON } from '../../utils/storage/exportJson';
import { darkTheme } from 'naive-ui';

const ajaxDataList = ref<AjaxDataListObject[]>(defaultAjaxDataList());
const ajaxToolsSwitchOn = ref(true);
const ajaxToolsSwitchOnNot200 = ref(true);
const ajaxToolsTopLevelOnly = ref(true);
const modifyModalRef = ref<InstanceType<typeof ModifyDataModal> | null>(null);
const variantModalRef = ref<InstanceType<typeof VariantEditorModal> | null>(null);
const requestSchemeModalRef = ref<InstanceType<typeof RequestSchemeModal> | null>(null);
/** 最近一次执行失败的规则（background 汇总在 storage.session，规则保存后清除） */
const ruleFailures = ref<Record<string, RuleFailureRecord>>({});
const LEGACY_NOTICE_KEY = 'ajaxToolsLegacyNotice';
const importModalRef = ref<InstanceType<typeof ImportJsonModal> | null>(null);
const harModalRef = ref<InstanceType<typeof ImportHarModal> | null>(null);
const backupModalRef = ref<InstanceType<typeof ExportBackupModal> | null>(null);
const operationHistoryRef = ref<InstanceType<typeof RuleOperationHistory> | null>(null);
const copyModalOpen = ref(false);
const copySourceGroupId = ref('');
const copySourceRuleKey = ref('');
const copySourceVariantId = ref<string>();
const copyPreferredTargetGroupId = ref<string>();
const copySubmitting = ref(false);
const copySourceRule = computed(() => ajaxDataList.value.find((group) => group.id === copySourceGroupId.value)?.interfaceList.find((rule) => rule.key === copySourceRuleKey.value));
const searchText = ref('');
/** 搜索框在 TopBar 内部，快捷键必须经它暴露的方法转发（写死的 ref 从未绑定，等于快捷键全哑） */
const topbarRef = ref<InstanceType<typeof TopBar> | null>(null);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** 是否在 iframe 里（宿主侧栏 / PiP），用于隐藏"打开画中画"入口 */
const inIframe = computed(() => window.self !== window.top);
/** PiP：直接打开带 ?pip=1；宿主侧栏搬进 PiP 时由 content script postMessage 通知 */
const pipMode = ref(new URLSearchParams(location.search).has('pip'));
/** 嵌在网页右侧栏：品牌、总开关、主题都交给宿主动作条，避免两层工具栏重复 */
const embedded = computed(() => inIframe.value && !pipMode.value);
const version = '0.0.11';

/* ---------------- 组规则 / 未匹配分组 ---------------- */

/** 当前页面 URL：content script 写入 storage，组规则按它求值（空 = 页面未知，全部视为匹配） */
const pageUrl = ref('');
const showUnmatched = ref(false);
const pageKnown = computed(() => !!pageUrl.value);

/** 组视图：matched 决定默认是否显示、显示后是否只读 */
const groupViews = computed(() => ajaxDataList.value.map((group, index) => ({
  group,
  index,
  matched: groupMatchesPage(group, pageUrl.value),
})));

const hiddenGroups = computed(() => (pageKnown.value ? groupViews.value.filter((view) => !view.matched) : []));
const visibleGroups = computed(() => groupViews.value.filter((view) => !pageKnown.value || view.matched || showUnmatched.value));

async function onShowUnmatchedChange(value: boolean): Promise<void> {
  showUnmatched.value = value;
  await setState({ ajaxToolsShowUnmatchedGroups: value });
}
function toggleUnmatched(): void {
  void onShowUnmatchedChange(!showUnmatched.value);
}
function onGroupFilterChange(index: number, filters: RuleFilter[], mode: FilterMode = 'all'): void {
  const group = ajaxDataList.value[index];
  if (!group) return;
  group.filter = filters;
  group.filterMode = mode;
  void persist();
}

/* ---------------- 筛选大列表 ---------------- */
const filtersOpen = ref(false);
const filtersRuleKey = ref('');
const filtersRule = computed(() => (filtersRuleKey.value ? findRuleByKey(filtersRuleKey.value)?.item ?? null : null));
/**
 * 筛选条件的唯一编辑入口（行头 ⚙ 与规则弹窗里的 ⚙ 都打开这一个弹层）。
 * 两处入口、一份状态，不产生两处真相。
 */
function openFilters(item: DefaultInterfaceObject): void {
  filtersRuleKey.value = item.key;
  filtersOpen.value = true;
}
function onModalOpenFilters(ruleKey: string): void {
  const item = ruleKey ? findRuleByKey(ruleKey)?.item : undefined;
  if (item) openFilters(item);
}
function onFiltersSave(payload: { filters: RuleFilter[]; mode: FilterMode; pageUrlFilter?: string }): void {
  const item = filtersRuleKey.value ? findRuleByKey(filtersRuleKey.value)?.item : undefined;
  if (!item) return;
  item.filters = payload.filters;
  item.filterMode = payload.mode;
  if (payload.pageUrlFilter !== undefined) item.pageUrlFilter = payload.pageUrlFilter;
  // 规则弹窗可能还开着：把新条件回灌，避免它保存时用打开时的旧快照覆盖
  modifyModalRef.value?.setFilters(payload.filters, payload.mode);
  void persist();
}

/* ---------------- 拖拽排序 / 跨组移动 / 复制 ---------------- */
const {
  dragState,
  onRuleDragStart,
  onRuleDragOver,
  dropIndicatorFor,
  resetDrag,
  duplicateRule,
  onRuleDrop,
  onGroupDragOver,
  onGroupDrop,
} = useRuleDrag(ajaxDataList, () => persist(), (sourceGroupId, ruleKey, targetGroupId) => openRuleCopy(sourceGroupId, ruleKey, undefined, targetGroupId));

/* ---------------- 规则的两个分区 ---------------- */

/**
 * 取规则并保证有 responses 数组。normalizeRule 只保证结构、把结果写回原对象，
 * 不生成任何方案：新模型没有兜底，空数组就是“响应处理区没有方案”。
 */
function ensureVariants(item: DefaultInterfaceObject): ResponseVariant[] {
  return normalizeRule(item).responses;
}

/** 取两个分区：外部导入的规则可能缺字段，读时补上空分区 */
function ensureLanes(item: DefaultInterfaceObject): RuleLanes {
  if (!item.lanes || !item.lanes.request || !item.lanes.response) item.lanes = createLanes();
  if (!Array.isArray(item.lanes.request.schemes)) item.lanes.request.schemes = [];
  return item.lanes;
}

/** 按 key 找规则：列表被同步 / 重排后依然准确 */
function findRule(ruleKey: string): DefaultInterfaceObject | undefined {
  return findRuleByKey(ruleKey)?.item;
}

/** 分区开关：关掉只停止参与匹配，子项的配置与各自开关都保留 */
function onLaneToggle(item: DefaultInterfaceObject, lane: keyof RuleLanes, value: boolean): void {
  const target = findRule(item.key);
  if (!target) return;
  ensureLanes(target)[lane].enabled = value;
  void persist();
}

/* ---------- 请求改写方案 ---------- */

function onRequestSchemeAdd(item: DefaultInterfaceObject): void {
  const target = findRule(item.key);
  if (!target) return;
  requestSchemeModalRef.value?.openModal({ rule: target });
}

function openRequestSchemeEditor(item: DefaultInterfaceObject, id: string): void {
  const target = findRule(item.key);
  const scheme = target ? requestSchemesOf(target).find((entry) => entry.id === id) : undefined;
  if (!target || !scheme) return;
  requestSchemeModalRef.value?.openModal({ rule: target, scheme });
}

/** 方案编辑器保存：新建就追加到请求分区末尾，编辑只覆盖这一个方案 */
function onRequestSchemeSave(payload: RequestSchemeModalSave): void {
  const item = findRule(payload.ruleKey);
  if (!item) return;
  const schemes = ensureLanes(item).request.schemes;
  if (payload.isNew) {
    schemes.push({ ...payload.scheme, id: newVariantId() });
  } else {
    const index = schemes.findIndex((scheme) => scheme.id === payload.scheme.id);
    if (index < 0) return;
    schemes[index] = { ...payload.scheme, id: payload.scheme.id };
  }
  void persist();
  showToast(t('ruleSaved'), 'success');
}

function onRequestSchemeRemove(item: DefaultInterfaceObject, id: string): void {
  const target = findRule(item.key);
  if (!target) return;
  const schemes = ensureLanes(target).request.schemes;
  const index = schemes.findIndex((scheme) => scheme.id === id);
  if (index < 0) return;
  schemes.splice(index, 1);
  void persist();
}

function onRequestSchemeDuplicate(item: DefaultInterfaceObject, id: string): void {
  const target = findRule(item.key);
  if (!target) return;
  const schemes = ensureLanes(target).request.schemes;
  const index = schemes.findIndex((scheme) => scheme.id === id);
  const source = schemes[index];
  if (!source) return;
  const clone: RequestScheme = {
    ...JSON.parse(JSON.stringify(source)),
    id: newVariantId(),
    conditions: (source.conditions ?? []).map((condition) => ({ ...condition, id: crypto.randomUUID() })),
    name: (source.name ? source.name + ' ' : '') + t('ruleCopied'),
  };
  schemes.splice(index + 1, 0, clone);
  void persist();
}

/** 请求分区只有一条判定顺序：上移 / 下移就是与相邻方案交换位置 */
function onRequestSchemeMove(item: DefaultInterfaceObject, id: string, placement: 'up' | 'down'): void {
  const target = findRule(item.key);
  if (!target) return;
  const schemes = ensureLanes(target).request.schemes;
  const index = schemes.findIndex((scheme) => scheme.id === id);
  const next = placement === 'up' ? index - 1 : index + 1;
  if (index < 0 || next < 0 || next >= schemes.length) return;
  [schemes[index], schemes[next]] = [schemes[next]!, schemes[index]!];
  void persist();
}

function onRequestSchemeUpdate(item: DefaultInterfaceObject, id: string, patch: Partial<RequestScheme>): void {
  const target = findRule(item.key);
  const scheme = target ? requestSchemesOf(target).find((entry) => entry.id === id) : undefined;
  if (!scheme) return;
  Object.assign(scheme, patch);
  void persist();
}

/* ---------- 响应方案 ---------- */

/** 添加响应：打开统一的响应编辑器，保存后才落一行（不往列表里塞空占位行） */
function onVariantAdd(item: DefaultInterfaceObject): void {
  const target = findRule(item.key);
  if (!target) return;
  variantModalRef.value?.openModal({ ruleKey: target.key, request: target.request, matchMethod: target.matchMethod });
}

/** 响应方案可以删到空：没有方案的规则不参与拦截，也不会被自动补兜底 */
function onVariantRemove(item: DefaultInterfaceObject, id: string): void {
  const target = findRule(item.key);
  if (!target) return;
  const list = ensureVariants(target);
  const index = list.findIndex((variant) => variant.id === id);
  if (index < 0) return;
  list.splice(index, 1);
  void persist();
}

function onVariantDuplicate(item: DefaultInterfaceObject, id: string): void {
  const target = findRule(item.key);
  if (!target) return;
  const list = ensureVariants(target);
  const index = list.findIndex((variant) => variant.id === id);
  if (index < 0) return;
  const source = list[index]!;
  const clone: ResponseVariant = {
    ...JSON.parse(JSON.stringify(source)),
    id: newVariantId(),
    conditions: (source.conditions ?? []).map((condition) => ({ ...condition, id: crypto.randomUUID() })),
    name: (source.name ? source.name + ' ' : '') + t('ruleCopied'),
  };
  list.splice(index + 1, 0, clone);
  void persist();
}

function openRuleCopy(groupId: string, ruleKey: string, variantId?: string, preferredTargetGroupId?: string): void {
  if (!ajaxDataList.value.some((group) => group.id === groupId && group.interfaceList.some((rule) => rule.key === ruleKey))) return;
  copySourceGroupId.value = groupId;
  copySourceRuleKey.value = ruleKey;
  copySourceVariantId.value = variantId;
  copyPreferredTargetGroupId.value = preferredTargetGroupId;
  copyModalOpen.value = true;
}

async function confirmRuleCopy(selection: { targetGroupId: string; targetRuleKey?: string; mode: RuleCopyMode; conflictAction?: 'update' | 'disabled'; acknowledgeParentMismatch: boolean }): Promise<void> {
  if (copySubmitting.value) return;
  copySubmitting.value = true;
  try {
    const base = await readRules();
    const sourceGroup = base.list.find((group) => group.id === copySourceGroupId.value);
    const sourceRule = sourceGroup?.interfaceList.find((rule) => rule.key === copySourceRuleKey.value);
    const targetGroup = base.list.find((group) => group.id === selection.targetGroupId);
    if (!sourceGroup || !sourceRule || !targetGroup) throw new Error('stale-target');
    const plan = planRuleCopy({ sourceGroup, sourceRule, sourceVariantId: copySourceVariantId.value, targetGroup, targetRuleKey: selection.targetRuleKey, mode: selection.mode, conflictAction: selection.conflictAction, acknowledgeParentMismatch: selection.acknowledgeParentMismatch });
    if (plan.issues.length) throw new Error('copy-plan:' + plan.issues.join(','));
    if (plan.action === 'skipped') {
      copyModalOpen.value = false;
      showToast(t('copyAlreadyExists'), 'info');
      return;
    }
    if (!plan.rule) throw new Error('copy-empty-plan');
    const resourceMap = new Map<string, string>();
    const newBinaryKey = async (oldKey: string, ruleKey: string): Promise<string> => {
      const cached = resourceMap.get(oldKey);
      if (cached) return cached;
      const entry = await getEntry('blob', oldKey);
      if (!entry) throw new Error('copy-missing-resource');
      const key = 'bin-' + crypto.randomUUID();
      await putEntry<'blob'>({ key, type: 'blob', blob: entry.blob, hostname: entry.hostname, ruleKey, mime: entry.mime, url: entry.url });
      resourceMap.set(oldKey, key);
      return key;
    };
    const originalTargetRule = selection.targetRuleKey ? targetGroup.interfaceList.find((rule) => rule.key === selection.targetRuleKey) : undefined;
    for (const rule of [plan.rule]) {
      const pairs: Array<{ oldKey: string; set: (key: string) => void }> = [];
      const newRule = selection.mode === 'copy-rule';
      const oldVariants = new Map((originalTargetRule?.responses ?? []).map((variant) => [variant.id, variant.binaryKey]));
      if (newRule && rule.binaryKey) pairs.push({ oldKey: rule.binaryKey, set: (key) => { rule.binaryKey = key; } });
      for (const variant of rule.responses ?? []) {
        const oldBinaryKey = oldVariants.get(variant.id);
        if (variant.binaryKey && (newRule || variant.binaryKey !== oldBinaryKey)) pairs.push({ oldKey: variant.binaryKey, set: (key) => { variant.binaryKey = key; } });
      }
      for (const pair of pairs) pair.set(await newBinaryKey(pair.oldKey, rule.key));
    }
    const list = cloneRules(base.list);
    const groupIndex = list.findIndex((group) => group.id === selection.targetGroupId);
    const target = list[groupIndex]!;
    if (selection.mode === 'copy-rule') {
      target.interfaceList.push(plan.rule);
      target.collapseActiveKeys = [...new Set([...target.collapseActiveKeys, plan.rule.key])];
    } else {
      const ruleIndex = target.interfaceList.findIndex((rule) => rule.key === selection.targetRuleKey);
      if (ruleIndex < 0) throw new Error('stale-target');
      target.interfaceList[ruleIndex] = plan.rule;
      target.collapseActiveKeys = [...new Set([...target.collapseActiveKeys, plan.rule.key])];
    }
    target.collapsed = false;
    try {
      await writeRules(list, {
        base,
        operation: {
          kind: selection.mode === 'copy-rule' ? 'copy-rule' : selection.mode === 'copy-variant' ? 'copy-variant' : 'merge-responses',
          summary: selection.mode === 'copy-rule' ? t('copyRuleHistorySummary') : selection.mode === 'copy-variant' ? t('copyVariantHistorySummary') : t('mergeHistorySummary'),
          resourceKeys: [...resourceMap.values()],
        },
      });
    } catch (error) {
      const current = await readRules().catch(() => undefined);
      if (current) await removeUnreferencedRuleResources([...resourceMap.values()], new Set(current.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf))));
      throw error;
    }
    copyModalOpen.value = false;
    showToast(`${t('copyComplete')} · ${target.summaryText} · +${plan.added} / ~${plan.updated} / =${plan.skipped}`, 'success', 4200);
  } catch (error) {
    showToast(t(error instanceof Error && error.message === 'copy-missing-resource' ? 'copyMissingResource' : error instanceof Error && error.message === 'stale-target' ? 'captureTargetChanged' : 'copyFailed'), 'error', 6000);
  } finally { copySubmitting.value = false; }
}

/**
 * 上移 / 下移：只在**同一阶段**内交换位置。
 * 静态 Mock 之间比先后、JS 转换之间比先后；跨阶段交换不改变任何判定结果，
 * 界面又是分阶段展示的，跨阶段移动只会让人以为“点了没反应”。
 */
function onVariantMove(item: DefaultInterfaceObject, id: string, placement: 'up' | 'down'): void {
  const target = findRule(item.key);
  if (!target) return;
  const list = ensureVariants(target);
  const index = list.findIndex((variant) => variant.id === id);
  if (index < 0) return;
  const stage = executionModeOf(list[index]!);
  const sameStage = (variant: ResponseVariant): boolean => executionModeOf(variant) === stage;
  let sibling = placement === 'up' ? index - 1 : index + 1;
  while (sibling >= 0 && sibling < list.length && !sameStage(list[sibling]!)) sibling += placement === 'up' ? -1 : 1;
  if (sibling < 0 || sibling >= list.length) return;
  [list[index], list[sibling]] = [list[sibling]!, list[index]!];
  void persist();
}

function onVariantUpdate(item: DefaultInterfaceObject, id: string, patch: Partial<ResponseVariant>): void {
  const list = ensureVariants(item);
  const target = list.find((variant) => variant.id === id);
  if (!target) return;
  Object.assign(target, patch);
  void persist();
}

function onVariantBinary(item: DefaultInterfaceObject, id: string, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }): void {
  const list = ensureVariants(item);
  const target = list.find((variant) => variant.id === id);
  if (!target) return;
  target.binaryKey = payload.binaryKey;
  target.binaryMeta = payload.binaryMeta;
  target.language = 'binary';
  void persist();
}

function onVariantClearBinary(item: DefaultInterfaceObject, id: string): void {
  const list = ensureVariants(item);
  const target = list.find((variant) => variant.id === id);
  if (!target) return;
  target.binaryKey = undefined;
  target.binaryMeta = undefined;
  if (target.language === 'binary') target.language = 'json';
  void persist();
}

function onVariantFormat(item: DefaultInterfaceObject, id: string): void {
  const list = ensureVariants(item);
  const target = list.find((variant) => variant.id === id);
  if (!target) return;
  const pretty = formatTextByKind(target.responseText, textKindOf({ ...target } as Partial<DefaultInterfaceObject>));
  if (pretty === target.responseText) return;
  target.responseText = pretty;
  void persist();
}

function onRuleMoveCommand(groupIndex: number, key: string, placement: 'up' | 'down' | 'top' | 'bottom'): void {
  const group = ajaxDataList.value[groupIndex];
  if (!group) return;
  const index = group.interfaceList.findIndex((rule) => rule.key === key);
  if (index < 0) return;
  const list = group.interfaceList.slice();
  const [item] = list.splice(index, 1);
  if (!item) return;
  if (placement === 'up') list.splice(Math.max(0, index - 1), 0, item);
  else if (placement === 'down') list.splice(Math.min(list.length, index + 1), 0, item);
  else if (placement === 'top') list.unshift(item);
  else list.push(item);
  group.interfaceList = list;
  void persist();
}

/**
 * 搜索过滤（仅作用于展示，不改变数据索引，避免 index 错位误操作）。
 * 动作都在方案里，所以方案的名称 / 正文 / 动作也要参与搜索——扁平字段已经不是真相了。
 */
function matchesSearch(item: DefaultInterfaceObject): boolean {
  const keyword = searchText.value.trim().toLowerCase();
  if (!keyword) return true;
  const variantText = (item.responses ?? []).flatMap((v) => [v.name ?? '', v.responseText]);
  const schemeText = requestSchemesOf(item).flatMap((scheme) => [scheme.name ?? '', JSON.stringify(scheme.actions ?? {})]);
  return [item.request, item.requestDes, item.alias, item.matchMethod, ...variantText, ...schemeText]
    .some((v) => String(v ?? '').toLowerCase().includes(keyword));
}

const totalRuleCount = computed(() => ajaxDataList.value
  .reduce((sum, group) => sum + (group.interfaceList?.length ?? 0), 0));
const matchedRuleCount = computed(() => ajaxDataList.value
  .reduce((sum, group) => sum + (group.interfaceList ?? []).filter(matchesSearch).length, 0));
const hasSearch = computed(() => searchText.value.trim().length > 0);

function groupHasMatches(group: AjaxDataListObject): boolean {
  return !hasSearch.value || (group.interfaceList ?? []).some(matchesSearch);
}
function enabledCountOf(group: AjaxDataListObject): number {
  return (group.interfaceList ?? []).filter((rule) => rule.open).length;
}
/** 搜索时组头显示的是「命中数 / 总数」，而不是总数 */
function matchedCountOf(group: AjaxDataListObject): number {
  return (group.interfaceList ?? []).filter(matchesSearch).length;
}
/** 搜索时强制展开命中的规则，避免"搜到了但藏在折叠项里" */
function expandedOf(group: AjaxDataListObject): string[] {
  if (!hasSearch.value) return group.collapseActiveKeys;
  return (group.interfaceList ?? []).filter(matchesSearch).map((rule) => rule.key);
}
function onCollapseChangeGuarded(index: number, names: string[]): void {
  if (hasSearch.value) return;
  onCollapseChange(index, names);
}

/**
 * 本地写入计数：本页自己写 storage 时不再用 onChanged 覆盖列表，避免输入框失焦 / 下标失效。
 * 计数从「排防抖」一直持有到「写入落地」：只在落盘时计数的话，等待的那 250ms 里
 * 别的面板写 storage 就会把本页正在编辑的内容整块换掉。
 */
let localPersistCount = 0;
let panelContextTabId: number | null = null;
const ruleSaveError = ref('');
let ruleViewBase: RuleSnapshot = { list: [], revision: 0 };
let ruleWriteInFlight = false;

function stampDraftIdentities(): void {
  const normalized = ensureRuleIdentities(ajaxDataList.value);
  normalized.forEach((group, groupIndex) => {
    const draft = ajaxDataList.value[groupIndex]!;
    draft.id = group.id;
    if (JSON.stringify(draft.collapseActiveKeys) !== JSON.stringify(group.collapseActiveKeys)) draft.collapseActiveKeys = group.collapseActiveKeys;
    group.interfaceList.forEach((rule, ruleIndex) => {
      draft.interfaceList[ruleIndex]!.key = rule.key;
      rule.responses?.forEach((variant, variantIndex) => {
        const draftVariant = draft.interfaceList[ruleIndex]!.responses![variantIndex]!;
        draftVariant.id = variant.id;
        variant.conditions?.forEach((filter, filterIndex) => { draftVariant.conditions[filterIndex]!.id = filter.id; });
      });
      // 请求改写方案与响应方案共用一张 id 表：补全新 id 后也要回灌到草稿
      rule.lanes?.request?.schemes?.forEach((scheme, schemeIndex) => {
        const draftLanes = draft.interfaceList[ruleIndex]!.lanes;
        const draftScheme = draftLanes?.request?.schemes?.[schemeIndex];
        if (!draftScheme) return;
        draftScheme.id = scheme.id;
        scheme.conditions?.forEach((filter, filterIndex) => {
          const draftCondition = draftScheme.conditions?.[filterIndex];
          if (draftCondition) draftCondition.id = filter.id;
        });
      });
      rule.filters?.forEach((filter, filterIndex) => { draft.interfaceList[ruleIndex]!.filters![filterIndex]!.id = filter.id; });
    });
    group.filter?.forEach((filter, filterIndex) => { draft.filter![filterIndex]!.id = filter.id; });
  });
}

async function retryRuleSave(): Promise<void> {
  try {
    const latest = await readRules();
    const desired = cloneRules(ajaxDataList.value);
    const merged = applyRulePatches(latest.list, diffRules(ruleViewBase.list, desired));
    if (!merged) { ruleSaveError.value = t('ruleSaveManualConflict'); return; }
    ruleViewBase = latest;
    ajaxDataList.value = merged;
    ruleSaveError.value = '';
    await persist();
  } catch { ruleSaveError.value = t('ruleSaveFailed'); }
}

async function reloadRuleDraft(): Promise<void> {
  if (!window.confirm(t('ruleSaveDiscardConfirm'))) return;
  try {
    ruleViewBase = await readRules();
    ajaxDataList.value = cloneRules(ruleViewBase.list);
    ruleSaveError.value = '';
  } catch { ruleSaveError.value = t('ruleSaveFailed'); }
}

/**
 * 合并写入：给「逐键提交」的输入框用（变体名 / 状态码 / 响应头都直接走到这里）。
 *
 * 旧实现每个按键都做一遍 JSON.parse(JSON.stringify(整个列表)) + storage.local.set：
 * 规则一多（响应体动辄几百 KB）打字会发涩，storage.onChanged 也会被刷出一片，
 * 顺带把 pageScript 的规则同步频率一起抬高。
 *
 * 现在：首次调用排一个 250ms 定时器，期间的调用复用同一个待写入。
 * 列表快照在**落盘那一刻**才取，所以连打带改不会丢内容，也不会写进半截的中间态。
 * await persist() 的调用方（复制 / 拖拽）等到的是真正那次写入。
 */
const PERSIST_DEBOUNCE_MS = 250;
let persistTimer: number | undefined;
let persistSettle: ((write: Promise<void>) => void) | null = null;
let persistPromise: Promise<void> | null = null;

function persist(): Promise<void> {
  if (ruleSaveError.value) return Promise.resolve();
  if (persistPromise) return persistPromise;
  localPersistCount += 1;
  persistPromise = new Promise<void>((resolve, reject) => {
    persistSettle = (write) => write.then(resolve, reject);
  });
  persistTimer = window.setTimeout(flushPersist, PERSIST_DEBOUNCE_MS);
  return persistPromise;
}

/** 立刻落盘（到点 / 页面隐藏 / 卸载前）。没有待写入时是空操作。 */
function flushPersist(): void {
  if (!persistPromise || ruleWriteInFlight) return;
  if (persistTimer !== undefined) {
    window.clearTimeout(persistTimer);
    persistTimer = undefined;
  }
  const settle = persistSettle;
  persistSettle = null;
  persistPromise = null;
  stampDraftIdentities();
  const sent = cloneRules(ajaxDataList.value);
  ruleWriteInFlight = true;
  const write = writeRules(sent, { base: ruleViewBase }).then((snapshot) => {
    const pending = diffRules(sent, cloneRules(ajaxDataList.value));
    const merged = applyRulePatches(snapshot.list, pending);
    ruleViewBase = cloneRules(snapshot);
    if (!merged) { ruleSaveError.value = t('ruleSaveManualConflict'); return; }
    if (JSON.stringify(merged) !== JSON.stringify(ajaxDataList.value)) ajaxDataList.value = merged;
  }).catch((error: unknown) => {
    if (error instanceof RuleConflictError) console.warn('[rule-mutation-conflict] ' + JSON.stringify({ conflicts: error.conflicts, base: ruleViewBase.revision, remote: error.snapshot.revision }));
    ruleSaveError.value = t(error instanceof RuleConflictError ? 'ruleSaveManualConflict' : 'ruleSaveFailed');
  }).finally(() => {
    localPersistCount = Math.max(0, localPersistCount - 1);
    ruleWriteInFlight = false;
    if (persistPromise) {
      if (ruleSaveError.value) {
        const finish = persistSettle;
        persistSettle = null;
        persistPromise = null;
        localPersistCount = Math.max(0, localPersistCount - 1);
        finish?.(Promise.resolve());
      } else flushPersist();
    }
  });
  // 没有等待者也要把失败咽掉，否则是一条 unhandled rejection
  if (settle) settle(write);
  else void write.catch(() => { /* storage 自己会上报 */ });
}

onMounted(async () => {
  await initLocale();
  await initSkin();
  const state = await getState();
  // 只要 storage 里存在就用（包括用户主动清空的空数组），否则会错误回退到默认模板
  if (state.ajaxDataList) ajaxDataList.value = state.ajaxDataList;
  ruleViewBase = cachedRuleSnapshot() ?? { list: cloneRules(state.ajaxDataList), revision: 0 };
  const requestedTabId = Number(new URLSearchParams(location.search).get('tabId'));
  panelContextTabId = Number.isInteger(requestedTabId) && requestedTabId > 0 ? requestedTabId : null;
  if (panelContextTabId !== null) {
    const context = await browser.runtime.sendMessage({ type: 'ajaxTools_panel_context', action: 'get', tabId: panelContextTabId }) as { pageUrl?: string } | undefined;
    pageUrl.value = context?.pageUrl ?? '';
  } else pageUrl.value = '';
  showUnmatched.value = state.ajaxToolsShowUnmatchedGroups === true;
  // 迁移旧数据：getState 已把顶层 {"0":...} 和嵌套的 collapseActiveKeys:{} 归一化，
  // 这里对比原始值做一次写回洗白（setState 内部会 JSON 序列化，避免再次写坏）。
  // 注意不能只判断顶层是否 Array —— "顶层是数组但嵌套是 {}" 也必须修复。
  ajaxToolsSwitchOn.value = state.ajaxToolsSwitchOn;
  ajaxToolsSwitchOnNot200.value = state.ajaxToolsSwitchOnNot200;
  ajaxToolsTopLevelOnly.value = state.ajaxToolsTopLevelOnly;

  browser.runtime.onMessage.addListener((request: unknown) => {
    const msg = request as UpdatePageMessage;
    const contextMessage = request as { type?: string; context?: { tabId?: number; pageUrl?: string } };
    if (contextMessage?.type === 'ajaxTools_panel_context_changed' && contextMessage.context?.tabId === panelContextTabId) {
      pageUrl.value = contextMessage.context.pageUrl ?? '';
      return;
    }
    if (msg?.type === 'ajaxTools_updatePage' && msg.to === 'mainSettingSidePage') {
      // 外部消息统一归一化：防止非数组 / 嵌套 {} 导致 .flatMap 崩溃、Naive UI 渲染异常
      if (!Array.isArray(msg.ajaxDataList)) return;
      const normalized = normalizeAjaxDataList(msg.ajaxDataList);
      if (localPersistCount > 0 || ruleSaveError.value) return;
      void readRules().then((snapshot) => {
        if (localPersistCount > 0 || ruleSaveError.value) return;
        if (JSON.stringify(snapshot.list) !== JSON.stringify(normalized)) return;
        ruleViewBase = snapshot;
        ajaxDataList.value = snapshot.list;
      });
    }
  });

  // storage 变化实时同步：其他 main 标签页 / U-Network 面板改规则时，本页跟着更新
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes[StorageKey.ajaxToolsSwitchOn]) ajaxToolsSwitchOn.value = changes[StorageKey.ajaxToolsSwitchOn].newValue !== false;
    if (changes[StorageKey.ajaxToolsSwitchOnNot200]) ajaxToolsSwitchOnNot200.value = changes[StorageKey.ajaxToolsSwitchOnNot200].newValue !== false;
    if (changes[StorageKey.ajaxToolsTopLevelOnly]) ajaxToolsTopLevelOnly.value = changes[StorageKey.ajaxToolsTopLevelOnly].newValue !== false;
    if (changes[StorageKey.ajaxToolsShowUnmatchedGroups]) {
      showUnmatched.value = changes[StorageKey.ajaxToolsShowUnmatchedGroups].newValue === true;
    }
    if (localPersistCount > 0 || ruleSaveError.value) return;
    const change = changes[StorageKey.ajaxDataList];
    if (change && Array.isArray(change.newValue)) {
      const incoming = normalizeAjaxDataList(change.newValue);
      ruleViewBase = { list: cloneRules(incoming), revision: Number(changes.ajaxToolsRuleRevision?.newValue) || ruleViewBase.revision };
      // 原地替换内容，保持数组引用不变：避免正在编辑的输入框 / 编辑器被整块重建
      ajaxDataList.value.splice(0, ajaxDataList.value.length, ...incoming);
    }
  });

  document.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('message', onWindowMessage);
  watchRuleFailures();
  void notifyLegacyRulesOnce();
  // 防抖窗口里的编辑必须先落盘再走人，否则表现是「刚打的字没保存」。
  // 两个事件都要挂：侧栏收起 / 切后台走 visibilitychange，
  // 标签页或 iframe 被直接销毁时只有 pagehide 会触发（beforeunload 在 iframe 里并不可靠）。
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', flushPersist);
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener('message', onWindowMessage);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('pagehide', flushPersist);
  browser.storage.session.onChanged.removeListener(onRuleFailuresChanged);
  flushPersist();
});

/** 规则执行失败：读一次当前记录，并跟随 background 的汇总变化 */
function onRuleFailuresChanged(changes: Record<string, unknown>): void {
  if (!(RULE_FAILURES_KEY in changes)) return;
  void readRuleFailures().then((record) => { ruleFailures.value = record; }).catch(() => undefined);
}
function watchRuleFailures(): void {
  browser.storage.session.onChanged.addListener(onRuleFailuresChanged);
  onRuleFailuresChanged({ [RULE_FAILURES_KEY]: true });
}

/** storage 里出现过旧结构的规则：只提示一次（标记由 background 在过滤时落下） */
async function notifyLegacyRulesOnce(): Promise<void> {
  try {
    const state = await browser.storage.local.get(LEGACY_NOTICE_KEY) as Record<string, unknown>;
    if (state[LEGACY_NOTICE_KEY] !== true) return;
    await browser.storage.local.set({ [LEGACY_NOTICE_KEY]: 'seen' });
    showToast(t('legacyRulesNotice'), 'info', 12000);
  } catch { /* 提示失败不影响面板 */ }
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') flushPersist();
}

/** content script 把 iframe 搬进 / 搬出 Document PiP 时通知本页切换"独立/嵌入"形态 */
function onWindowMessage(event: MessageEvent): void {
  const data = event.data as { type?: string; on?: boolean } | null;
  if (data?.type !== 'ajaxTools_pip') return;
  pipMode.value = !!data.on;
}

/** ⌘/Ctrl+K 聚焦搜索；不带修饰键的 "/" 也可以；Esc 清空 */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
}
function onGlobalKeydown(event: KeyboardEvent): void {
  // 弹窗 / 抽屉打开时不抢快捷键：搜索框在遮罩后面，聚焦过去反而会让人以为失焦
  if (document.querySelector('.n-modal-container, .n-drawer-container')) return;
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && key === 'k') {
    event.preventDefault();
    topbarRef.value?.focusSearch();
    return;
  }
  if (key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target)) {
    event.preventDefault();
    topbarRef.value?.focusSearch();
    return;
  }
}

function toggleMaster(): void {
  ajaxToolsSwitchOn.value = !ajaxToolsSwitchOn.value;
  void setState({ ajaxToolsSwitchOn: ajaxToolsSwitchOn.value });
}
function onTopLevelOnlyChange(value: boolean): void {
  ajaxToolsTopLevelOnly.value = value;
  void setState({ ajaxToolsTopLevelOnly: value });
}
function onNon200Change(value: boolean): void {
  ajaxToolsSwitchOnNot200.value = value;
  void setState({ ajaxToolsSwitchOnNot200: value });
}
function toggleSkin(): void {
  void setSkin(isDark.value ? 'light' : 'dark');
}

function onGroupAdd() {
  const list = ajaxDataList.value;
  ajaxDataList.value = [...list, {
    summaryText: t('newGroupName'),
    collapseActiveKeys: [],
    headerClass: COLOR_MAP[list.length % COLOR_MAP.length],
    interfaceList: [{ ...defaultInterface() }],
  }];
  persist();
  showToast(t('groupAdded'), 'success');
}
function onGroupDelete(index: number) {
  ajaxDataList.value = ajaxDataList.value.filter((_, i) => i !== index);
  persist();
  showToast(t('groupDeleted'), 'info');
}
function onGroupMove(index: number, placement: 'top' | 'bottom') {
  const list = ajaxDataList.value.slice();
  const [item] = list.splice(index, 1);
  if (placement === 'top') list.unshift(item);
  else list.push(item);
  ajaxDataList.value = list;
  persist();
}
/** 组级页面正则：只在这些页面上生效（空 = 不限站点） */
function onGroupPageFilterChange(index: number, value: string) {
  const group = ajaxDataList.value[index];
  if (!group) return;
  group.pageUrlFilter = value;
  persist();
}
function onGroupSummaryTextChange(index: number, value: string) {
  ajaxDataList.value[index].summaryText = value;
  persist();
}
function onCollapseChange(index: number, keys: string | string[]) {
  ajaxDataList.value[index].collapseActiveKeys = Array.isArray(keys) ? keys : [keys];
  persist();
}
function onGroupOpenChange(index: number, open: boolean) {
  ajaxDataList.value[index].interfaceList = ajaxDataList.value[index].interfaceList.map((v) => {
    v.open = open;
    return v;
  });
  persist();
}
/** 按规则 key 查找当前所在分组和位置（列表被同步/重排后依然准确） */
function findRuleByKey(ruleKey: string): { group: AjaxDataListObject; item: DefaultInterfaceObject } | undefined {
  for (const group of ajaxDataList.value) {
    const item = group.interfaceList?.find((v) => v.key === ruleKey);
    if (item) return { group, item };
  }
  return undefined;
}
/**
 * 写字段：**原样保存**，不做任何压缩或重排。
 * 过去这里会对 headers / responseText 无条件 `JSON.parse` + `stringify(…, 4)`，
 * 保存即改变内容（也解释不清为什么"保存后格式变了"）；现在格式化只在两处显式发生：
 * 侧栏的「≡ 格式化」按钮、弹窗里 Monaco 的 Format Document。
 */
function assignRuleField(item: DefaultInterfaceObject, key: string, value: string | boolean): void {
  (item as unknown as Record<string, string | boolean>)[key] = value;
}
/** 模板内联编辑统一走 key 定位；旧数据没有 key 时用 group/interface 下标兜底 */
function onRuleFieldChange(
  ruleKey: string,
  groupIndex: number,
  interfaceIndex: number,
  key: string,
  value: string | boolean,
): void {
  const found = ruleKey ? findRuleByKey(ruleKey) : undefined;
  const item = found?.item ?? ajaxDataList.value[groupIndex]?.interfaceList?.[interfaceIndex];
  if (!item) return;
  // 顺手修复旧规则缺失 key 的情况，后续编辑即可稳定按 key 定位
  if (!item.key) item.key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  // 改匹配 URL 后 sourceUrl（捕获时的完整 URL）就过期了，行头会显示旧路径
  if (key === 'request' && typeof value === 'string') syncSourceUrl(item, value);
  assignRuleField(item, key, value);
  void persist();
}
function onInterfaceListAdd(index: number) {
  const group = ajaxDataList.value[index];
  if (!group) return;
  const key = String(Date.now());
  // 新规则要能立刻看到：如果分组是折叠的，先展开
  group.collapsed = false;
  group.collapseActiveKeys.push(key);
  group.interfaceList.push({ ...defaultInterface(), key });
  persist();
}
function onInterfaceListDelete(index: number, key: string) {
  const group = ajaxDataList.value[index];
  group.collapseActiveKeys = group.collapseActiveKeys.filter((k) => k !== key);
  group.interfaceList = group.interfaceList.filter((v) => v.key !== key);
  persist();
  showToast(t('ruleDeleted'), 'info');
}
/**
 * 规则匹配 URL 变化后，捕获时的 sourceUrl 就不再代表这条规则，行头会显示过期路径。
 * 必须在「写入新 request 之前」调用，否则比较的是刚写进去的新值，永远判等。
 */
function syncSourceUrl(item: DefaultInterfaceObject, nextRequest: string): void {
  if (item.request === nextRequest) return;
  delete item.sourceUrl;
}

/**
 * 规则设置保存：只写**这个弹窗拥有的字段** —— 匹配范围、页面范围与父规则条件。
 * 动作不在其中：请求改写在请求分区的方案里，响应在响应分区的方案里。
 * 过去这里写扁平字段而引擎读变体，就是「保存报成功、运行时没变化」的成因。
 */
function onInterfaceListSave(p: ModifyDataModalOnSave) {
  // 优先用 key 定位；旧数据没有 key 时才退回数字下标（并做越界保护）
  const found = p.ruleKey ? findRuleByKey(p.ruleKey) : undefined;
  const item = found?.item ?? ajaxDataList.value[p.groupIndex]?.interfaceList?.[p.interfaceIndex];
  if (!item) return;

  // 一次性写入并只持久化一次，避免多次 storage 写入互相竞争导致保存丢失
  // 必须先按旧 request 判断，再写新值：赋值之后 syncSourceUrl 里的相等判断永远成立
  if (p.request !== undefined) syncSourceUrl(item, p.request);
  item.request = p.request;
  item.matchType = p.matchType;
  item.matchMethod = p.matchMethod;
  item.pageUrlFilter = p.pageUrlFilter ?? '';
  item.filters = p.filters ?? [];
  item.filterMode = p.filterMode ?? 'all';
  // 别名同步到旧字段，保证导出 / 旧版本导入仍然可读
  if (p.alias !== undefined) { item.alias = p.alias; item.requestDes = p.alias; }
  void persist();
  showToast(t('ruleSaved'), 'success');
}

/** 打开全屏编辑器，编辑指定变体 */
/**
 * 打开变体编辑器。
 * 注意：变体是规则的子项，URL / 别名 / 匹配方式都是规则级的，不属于变体。
 * 过去这里复用规则弹窗，用户点变体铅笔会看到一堆无关字段，所以拆成独立弹窗。
 */
function openVariantEditor(groupIndex: number, item: DefaultInterfaceObject, variantId: string): void {
  const variants = ensureVariants(item);
  const variant = variants.find((v) => v.id === variantId);
  if (!variant) return;
  variantModalRef.value?.openModal({
    ruleKey: item.key,
    variantId,
    name: variant.name ?? '',
    request: item.request,
    matchMethod: item.matchMethod,
    responseText: variant.responseText ?? '',
    responseLanguage: variant.language ?? 'json',
    responseHeaders: variant.responseHeaders ?? '',
    statusCode: variant.statusCode ?? '',
    bodyMode: variant.bodyMode,
    binaryKey: variant.binaryKey,
    binaryMeta: variant.binaryMeta,
    streamKind: variant.streamKind,
    sseKeepOpen: variant.sseKeepOpen ?? false,
    conditions: variant.conditions ?? [],
    conditionMode: variant.conditionMode ?? 'all',
  });
}

/** 响应编辑器保存：新建就往响应分区追加，编辑只写这个方案自己的字段，规则级字段一概不碰 */
function onVariantSave(p: VariantEditorSave) {
  const item = findRule(p.ruleKey);
  if (!item) return;
  const variants = ensureVariants(item);
  if (!p.variantId) {
    variants.push({
      ...defaultVariant(),
      name: p.name,
      responseText: p.responseText,
      bodyMode: p.bodyMode,
      executionMode: p.executionMode,
      language: p.language,
      responseHeaders: p.responseHeaders,
      statusCode: p.statusCode,
      sseKeepOpen: p.sseKeepOpen,
      streamKind: p.streamKind,
      binaryKey: p.binaryKey,
      binaryMeta: p.binaryMeta,
      conditions: p.conditions,
      conditionMode: p.conditionMode,
    });
    void persist();
    return;
  }
  const variant = variants.find((v) => v.id === p.variantId);
  if (!variant) return;
  variant.name = p.name;
  variant.conditions = p.conditions;
  variant.conditionMode = p.conditionMode;
  variant.responseText = p.responseText;
  variant.language = p.language;
  variant.responseHeaders = p.responseHeaders;
  variant.statusCode = p.statusCode;
  variant.sseKeepOpen = p.sseKeepOpen;
  variant.streamKind = p.streamKind;
  variant.binaryKey = p.binaryKey;
  variant.binaryMeta = p.binaryMeta;
  // 执行方式由内容形态决定；正文留空时 bodyMode 区分“占位”与“明确返回空响应”
  variant.executionMode = p.executionMode;
  if (p.bodyMode) variant.bodyMode = p.bodyMode;
  else delete variant.bodyMode;
  void persist();
}

function openEdit(groupIndex: number, interfaceIndex: number, v: DefaultInterfaceObject) {
  modifyModalRef.value?.openModal({
    groupIndex, interfaceIndex, ruleKey: v.key,
    request: v.request,
    alias: v.alias ?? v.requestDes ?? '',
    matchType: v.matchType,
    matchMethod: v.matchMethod,
    pageUrlFilter: v.pageUrlFilter ?? '',
    filters: (v.filters ?? []).map((filter) => ({ ...filter })),
    filterMode: v.filterMode ?? 'all',
  });
}
function onImported(data: AjaxDataListObject[]) {
  if (!Array.isArray(data)) return;
  const { list, added, dropped } = planRuleImport(ajaxDataList.value, data);
  ajaxDataList.value = list;
  persist();
  // 旧结构的规则不解释、不迁移：明确告诉用户忽略了多少条
  if (dropped > 0) showToast(`${dropped} ${t('legacyRulesIgnored')}`, 'info', 6000);
  if (added === 0) showToast(t('allDuplicated'), 'info');
  else showToast(`${t('importDone')} · ${added}`, 'success');
}
/** 导入 / 批量添加的目标分组：已有分组追加，或按名称新建（groupIndex = -1） */
function onImportedInto(payload: { groupIndex: number; groupId?: string; newGroupName?: string; rules: DefaultInterfaceObject[] }): void {
  if (!Array.isArray(payload.rules) || !payload.rules.length) return;
  let group = payload.groupId ? ajaxDataList.value.find((entry) => entry.id === payload.groupId) : payload.groupIndex >= 0 ? ajaxDataList.value[payload.groupIndex] : undefined;
  if (payload.groupIndex >= 0 && !group) { showToast(t('captureTargetChanged'), 'error'); return; }
  if (!group) {
    group = {
      summaryText: payload.newGroupName?.trim() || t('newGroupName'),
      collapsed: false,
      collapseActiveKeys: [],
      headerClass: COLOR_MAP[ajaxDataList.value.length % COLOR_MAP.length],
      interfaceList: [],
    };
    ajaxDataList.value.push(group);
  }
  const { rules: fresh, dropped } = uniqueImportedRules(group.interfaceList ?? [], payload.rules);
  if (dropped > 0) showToast(`${dropped} ${t('legacyRulesIgnored')}`, 'info', 6000);
  if (!fresh.length) {
    showToast(t('allDuplicated'), 'info');
    return;
  }
  group.collapsed = false;
  group.interfaceList = [...(group.interfaceList ?? []), ...fresh];
  group.collapseActiveKeys = [...group.collapseActiveKeys, ...fresh.map((v) => v.key)];
  persist();
  showToast(`${t('importDone')} · ${fresh.length}`, 'success');
}
function iconOf(name: string) {
  return () => h(AppIcon, { name, size: 15 });
}
function groupDropdownItems(index: number) {
  return [
    { label: t('enableAll'), key: 'enableAll', icon: iconOf('check') },
    { label: t('disableAll'), key: 'disableAll', icon: iconOf('pause') },
    { type: 'divider', key: 'd0' },
    { label: t('expandAllRules'), key: 'expandAllRules', icon: iconOf('chevron-down'), disabled: isGroupCollapsed(ajaxDataList.value[index]) },
    { label: t('collapseAllRules'), key: 'collapseAllRules', icon: iconOf('chevron-right'), disabled: isGroupCollapsed(ajaxDataList.value[index]) },
    { type: 'divider', key: 'd1' },
    { label: t('moveTop'), key: 'top', icon: iconOf('arrow-up'), disabled: index === 0 },
    { label: t('moveBottom'), key: 'bottom', icon: iconOf('arrow-down'), disabled: index === ajaxDataList.value.length - 1 },
    { type: 'divider', key: 'd2' },
    { label: t('deleteGroup'), key: 'delete', icon: iconOf('trash') },
  ];
}
function onGroupSelect(index: number, key: string) {
  if (key === 'delete') onGroupDelete(index);
  else if (key === 'enableAll' || key === 'disableAll') onGroupOpenChange(index, key === 'enableAll');
  else if (key === 'expandAllRules') setAllRulesExpanded(index, true);
  else if (key === 'collapseAllRules') setAllRulesExpanded(index, false);
  else if (key === 'top' || key === 'bottom') onGroupMove(index, key);
}
function runMenu(key: string) {
  if (key === 'import' || key === 'importSettings') importModalRef.value?.open();
  else if (key === 'importHar') harModalRef.value?.open();
  else if (key === 'exportBackup') backupModalRef.value?.open();
  else if (key === 'operationHistory') operationHistoryRef.value?.open();
  else if (key === 'exportSettings') void onExportSettings();
  else if (key === 'collapseAllGroups') setAllGroupsCollapsed(true);
  else if (key === 'expandAllGroups') setAllGroupsCollapsed(false);
  else if (key === 'dnr') window.open(assetUrl('dnr.html'), '_blank');
  else if (key === 'newtab') window.open(assetUrl('main.html'), '_blank');
}
async function onExportSettings(): Promise<void> {
  const settings = await collectSettings();
  const stamp = new Date().toISOString().slice(0, 10);
  exportJSON(`AjaxInterceptorSettings_${stamp}`, buildSettingsFile(settings));
  showToast(t('settingsExported'), 'success');
}
function onLocaleChange(next: Locale) { setLocale(next); }

/** 备份导出完成：告诉用户包里都有什么 */
function backupSummaryParts(summary: { rules: number; settings: boolean; binaries: number; bodies: number }): string[] {
  return [
    summary.rules ? `${t('backupRules')} ${summary.rules}` : '',
    summary.settings ? t('backupSettings') : '',
    summary.binaries ? `${t('backupBinaries')} ${summary.binaries}` : '',
    summary.bodies ? `${t('backupBodies')} ${summary.bodies}` : '',
  ].filter(Boolean);
}
function onBackupExported(summary: { rules: number; settings: boolean; binaries: number; bodies: number }): void {
  showToast(`${t('backupExported')} ${backupSummaryParts(summary).join(' · ')}`, 'success', 4200);
}

/** 恢复备份 / 导入设置后，把界面状态重新对齐（否则会出现「导入了但开关没变」） */
async function refreshFromStorage(): Promise<void> {
  // 导入的设置可能包含语言：只在 storage 里改值不会更新内存里的 locale
  await initLocale();
  const state = await getState(['ajaxToolsSwitchOn', 'ajaxToolsSwitchOnNot200', 'ajaxToolsTopLevelOnly', 'ajaxDataList']);
  ajaxToolsSwitchOn.value = state.ajaxToolsSwitchOn;
  ajaxToolsSwitchOnNot200.value = state.ajaxToolsSwitchOnNot200;
  ajaxToolsTopLevelOnly.value = state.ajaxToolsTopLevelOnly;
  if (state.ajaxDataList) ajaxDataList.value = state.ajaxDataList;
  ruleViewBase = cachedRuleSnapshot() ?? ruleViewBase;
  await initSkin();
}
function onBackupRestored(summary: { rules: number; settings: boolean; binaries: number; bodies: number }): void {
  void refreshFromStorage().then(() => {
    showToast(`${t('restoreDone')} ${backupSummaryParts(summary).join(' · ')}`, 'success', 4200);
  });
}

/** 分组级折叠：折叠后只保留组头，不再渲染规则行（否则组多时永远找不到下一组） */
function isGroupCollapsed(group: AjaxDataListObject): boolean {
  return group.collapsed === true;
}
function onGroupCollapseToggle(index: number): void {
  if (hasSearch.value) return;
  const group = ajaxDataList.value[index];
  if (!group) return;
  group.collapsed = !group.collapsed;
  void persist();
}
/** 全局折叠 / 展开：组多时先看目录，再按需展开 */
function setAllGroupsCollapsed(collapsed: boolean): void {
  if (hasSearch.value) searchText.value = '';
  for (const group of ajaxDataList.value) group.collapsed = collapsed;
  void persist();
}
/** 分组仍展开时，批量展开 / 折叠组内所有规则的编辑器 */
function setAllRulesExpanded(index: number, expanded: boolean): void {
  const group = ajaxDataList.value[index];
  if (!group) return;
  group.collapseActiveKeys = expanded ? group.interfaceList.map((v) => v.key) : [];
  void persist();
}

</script>
