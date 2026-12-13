<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" style="height: 100%">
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
        <PanelBanners
          :save-error="ruleSaveError"
          :paused="!ajaxToolsSwitchOn"
          @retry="retryRuleSave"
          @reload="reloadRuleDraft"
          @resume="toggleMaster"
        />

        <PanelEmptyState
          v-if="ajaxDataList.length < 1"
          icon="zap"
          :title="t('emptyTitle')"
          :desc="t('emptyDesc')"
          :foot="t('emptyOrDevtools')"
        >
          <n-button type="primary" size="small" @click="onGroupAdd">
            <template #icon><AppIcon name="plus" :size="15" /></template>
            {{ t('addGroup') }}
          </n-button>
          <n-button size="small" @click="importModalRef?.open()">
            <template #icon><AppIcon name="inbox" :size="15" /></template>
            {{ t('import') }}
          </n-button>
        </PanelEmptyState>

        <PanelEmptyState
          v-else-if="hasSearch && matchedRuleCount === 0"
          icon="search"
          variant-class="at-empty-search"
          :title="t('searchNoResultTitle')"
          :desc="t('searchNoResultDesc')"
        >
          <n-button size="small" @click="searchText = ''">{{ t('clearSearch') }}</n-button>
        </PanelEmptyState>

        <PanelEmptyState
          v-if="ajaxDataList.length > 0 && visibleGroups.length === 0"
          icon="filter"
          variant-class="at-empty-filtered"
          :title="t('allUnmatchedTitle')"
          :desc="t('allUnmatchedDesc')"
        >
          <n-button size="small" type="primary" @click="onShowUnmatchedChange(true)">
            <template #icon><AppIcon name="eye" :size="15" /></template>
            {{ t('showUnmatched') }}
          </n-button>
        </PanelEmptyState>

        <VueDraggable
          v-model="ajaxDataList"
          class="at-group-list"
          handle=".at-group-drag"
          :animation="120"
          :disabled="groupDragDisabled"
          ghost-class="at-drag-ghost"
          @end="persist"
        >
          <GroupCard
            v-for="view in visibleGroups"
            :key="view.group.id ?? view.group.summaryText"
            v-show="groupHasMatches(view.group)"
            :group="view.group"
            :index="view.index"
            :read-only="false"
            :unmatched="!view.matched"
            :collapsed="isGroupCollapsed(view.group)"
            :searching="hasSearch"
            :visible="groupHasMatches(view.group)"
            :expanded-names="expandedOf(view.group)"
            :dragging-key="dragState?.groupIndex === view.index ? (dragState?.key ?? null) : null"
            :enabled-count="enabledCountOf(view.group)"
            :matched-count="matchedCountOf(view.group)"
            :mutate-group="applyGroupChange"
            :mutate-rule="applyRuleChange"
            :duplicate-rule="(key: string) => duplicateRule(view.index, key)"
            :remove-group="() => onGroupDelete(view.index)"
            :move-group="(placement: 'top' | 'bottom') => onGroupMove(view.index, placement)"
            :rule-visible="matchesSearch"
            :rule-failures="ruleFailures"
            :drop-indicator="(i: number) => dropIndicatorFor(view.index, i)"
            :drop-hint="!!dragState && dragState.groupIndex !== view.index"
            @drag-over-group="onGroupDragOver(view.index)"
            @drop-on-group="(event: DragEvent) => onGroupDrop(view.index, event)"
            @rule-edit="
              (item: DefaultInterfaceObject) => openEdit(view.index, view.group.interfaceList.indexOf(item), item)
            "
            @rule-filters="openFilters"
            @rule-copy-to-group="(item: DefaultInterfaceObject) => openRuleCopy(view.group.id!, item.key)"
            @rule-add-request-scheme="onRequestSchemeAdd"
            @rule-open-request-scheme-editor="openRequestSchemeEditor"
            @rule-add-variant="onVariantAdd"
            @rule-copy-variant-to-group="
              (item: DefaultInterfaceObject, id: string) => openRuleCopy(view.group.id!, item.key, id)
            "
            @rule-open-variant-editor="
              (item: DefaultInterfaceObject, id: string) => openVariantEditor(view.index, item, id)
            "
            @rule-drag-start="
              (item: DefaultInterfaceObject, event: DragEvent) => onRuleDragStart(view.index, item, event)
            "
            @rule-drag-over="(i: number, position: 'before' | 'after') => onRuleDragOver(view.index, i, position)"
            @rule-drop="
              (i: number, position: 'before' | 'after', copy: boolean) => onRuleDrop(view.index, i, position, copy)
            "
            @rule-drag-end="resetDrag"
          />
        </VueDraggable>
      </main>

      <RuleFiltersModal
        v-model:show="filtersOpen"
        :rule="filtersRule"
        :page-url-filter="filtersRule?.pageUrlFilter ?? ''"
        @save="onFiltersSave"
      />
      <RuleOperationHistory ref="operationHistoryRef" :show-trigger="false" />
      <ModifyDataModal ref="modifyModalRef" @save="onInterfaceListSave" @open-filters="onModalOpenFilters" />
      <VariantEditorModal ref="variantModalRef" :save-variant="onVariantSave" />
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
      <ImportJsonModal
        ref="importModalRef"
        :groups="ajaxDataList"
        @imported="onImported"
        @imported-into="onImportedInto"
        @restored="onBackupRestored"
        @settings-imported="onBackupRestored"
      />
      <ExportBackupModal ref="backupModalRef" @exported="onBackupExported" />
      <ToastHost />
    </div>
  </n-config-provider>
</template>

<script setup lang="ts">
import { ref, onMounted, computed, nextTick } from 'vue';
import type {
  AjaxDataListObject,
  DefaultInterfaceObject,
  FilterMode,
  RequestSchemeModalSave,
  RuleFilter,
  UpdatePageMessage,
  VariantEditorSave,
} from '../../types';
import { defaultAjaxDataList, defaultInterface, COLOR_MAP, normalizeRule } from '@ajax-tools/rule-engine';
import { getState, setState, StorageKey, normalizeAjaxDataList } from '../../utils/storage';
import { readRules, writeRules } from '../../utils/storage/ruleClient';
import { cloneRules } from '../../utils/storage/ruleMutations';
import { applyRequestSchemeSave, applyVariantSave, findRuleByKey } from '../../utils/rules/ruleEdits';
import { assetUrl } from '../../utils/runtime';
import { popupWindow } from '../../utils/ui/pictureInPicture';
import ModifyDataModal, { type ModifyDataModalOnSave } from './modals/ModifyDataModal.vue';
import VariantEditorModal from './modals/VariantEditorModal.vue';
import RequestSchemeModal from './modals/RequestSchemeModal.vue';
import ImportJsonModal from './modals/ImportJsonModal.vue';
import ImportHarModal from './modals/ImportHarModal.vue';
import { t, locale, setLocale, initLocale, type Locale } from '../../utils/i18n';
import ExportBackupModal from './modals/ExportBackupModal.vue';
import RuleFiltersModal from './modals/RuleFiltersModal.vue';
import CopyToGroupModal from './modals/CopyToGroupModal.vue';
import RuleOperationHistory from '../../components/rules/RuleOperationHistory.vue';
import { groupMatchesPage } from '@ajax-tools/rule-engine';
import { binaryKeysOf } from '@ajax-tools/rule-engine';
import { planRuleCopy, type RuleCopyMode } from '../../utils/rules/ruleCopyPlan';
import { planRuleImport, uniqueImportedRules } from '../../utils/rules/ruleImportPlan';
import { getEntry, putEntry, removeUnreferencedRuleResources } from '../../utils/storage/responseCache';
import AppIcon from '../../components/ui/AppIcon.vue';
import TopBar from './components/TopBar.vue';
import PanelBanners from './components/PanelBanners.vue';
import PanelEmptyState from './components/PanelEmptyState.vue';
import { useRuleSearch } from './composables/useRuleSearch';
import { useRulePersistence } from './composables/useRulePersistence';
import { useRuleFailures } from './composables/useRuleFailures';
import { usePanelShortcuts } from './composables/usePanelShortcuts';
import { notifyLegacyRulesOnce } from '../../utils/ui/legacyNotice';
import GroupCard from './components/GroupCard.vue';
import { useRuleDrag } from './composables/useRuleDrag';
import { VueDraggable } from 'vue-draggable-plus';
import ToastHost from './components/ToastHost.vue';
import { showToast } from '../../utils/ui/toast';
import { themeOverrides } from '../../utils/ui/theme';
import { initSkin, setSkin, isDark } from '../../utils/ui/skin';
import { collectSettings, buildSettingsFile } from '../../utils/storage/settingsFile';
import { exportJSON } from '../../utils/storage/exportJson';
import { darkTheme } from 'naive-ui';

const ajaxDataList = ref<AjaxDataListObject[]>(defaultAjaxDataList());
let panelContextTabId: number | null = null;
const {
  ruleSaveError,
  isLocalWrite,
  setBaseFromCached,
  adoptExternal,
  replaceDraft,
  persist,
  retryRuleSave,
  reloadRuleDraft,
} = useRulePersistence(ajaxDataList);
const ajaxToolsSwitchOn = ref(true);
const ajaxToolsSwitchOnNot200 = ref(true);
const ajaxToolsTopLevelOnly = ref(true);
const modifyModalRef = ref<InstanceType<typeof ModifyDataModal> | null>(null);
const variantModalRef = ref<InstanceType<typeof VariantEditorModal> | null>(null);
const requestSchemeModalRef = ref<InstanceType<typeof RequestSchemeModal> | null>(null);
/** 最近一次执行失败的规则（background 汇总在 storage.session，规则保存后清除） */
const { ruleFailures } = useRuleFailures();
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
const copySourceRule = computed(() =>
  ajaxDataList.value
    .find((group) => group.id === copySourceGroupId.value)
    ?.interfaceList.find((rule) => rule.key === copySourceRuleKey.value),
);
/** 搜索框在 TopBar 内部，快捷键必须经它暴露的方法转发（写死的 ref 从未绑定，等于快捷键全哑） */
const topbarRef = ref<InstanceType<typeof TopBar> | null>(null);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** 是否在 iframe 里（宿主侧栏 / PiP），用于隐藏"打开画中画"入口 */
const inIframe = computed(() => window.self !== window.top);
/** PiP：直接打开带 ?pip=1；宿主侧栏搬进 PiP 时由 content script postMessage 通知 */
const { pipMode } = usePanelShortcuts(topbarRef);
/** 嵌在网页右侧栏：品牌、总开关、主题都交给宿主动作条，避免两层工具栏重复 */
const embedded = computed(() => inIframe.value && !pipMode.value);
const version = '0.0.11';

/* ---------------- 组规则 / 未匹配分组 ---------------- */

/** 当前页面 URL：content script 写入 storage，组规则按它求值（空 = 页面未知，全部视为匹配） */
const pageUrl = ref('');
const showUnmatched = ref(false);
const pageKnown = computed(() => !!pageUrl.value);

/** 组视图：matched 决定默认是否显示、显示后是否只读 */
const groupViews = computed(() =>
  ajaxDataList.value.map((group, index) => ({
    group,
    index,
    matched: groupMatchesPage(group, pageUrl.value),
  })),
);

const hiddenGroups = computed(() => (pageKnown.value ? groupViews.value.filter((view) => !view.matched) : []));
const visibleGroups = computed(() =>
  groupViews.value.filter((view) => !pageKnown.value || view.matched || showUnmatched.value),
);

async function onShowUnmatchedChange(value: boolean): Promise<void> {
  showUnmatched.value = value;
  await setState({ ajaxToolsShowUnmatchedGroups: value });
}
function toggleUnmatched(): void {
  void onShowUnmatchedChange(!showUnmatched.value);
}
/* ---------------- 筛选大列表 ---------------- */
const filtersOpen = ref(false);
const filtersRuleKey = ref('');
const filtersRule = computed(() =>
  filtersRuleKey.value ? (findRuleByKey(ajaxDataList.value, filtersRuleKey.value)?.item ?? null) : null,
);
/**
 * 筛选条件的唯一编辑入口（行头 ⚙ 与规则弹窗里的 ⚙ 都打开这一个弹层）。
 * 两处入口、一份状态，不产生两处真相。
 */
function openFilters(item: DefaultInterfaceObject): void {
  filtersRuleKey.value = item.key;
  filtersOpen.value = true;
}
function onModalOpenFilters(ruleKey: string): void {
  const item = ruleKey ? findRuleByKey(ajaxDataList.value, ruleKey)?.item : undefined;
  if (item) {
    openFilters(item);
  }
}
function onFiltersSave(payload: { filters: RuleFilter[]; mode: FilterMode; pageUrlFilter?: string }): void {
  const item = filtersRuleKey.value ? findRuleByKey(ajaxDataList.value, filtersRuleKey.value)?.item : undefined;
  if (!item) return;
  item.filters = payload.filters;
  item.filterMode = payload.mode;
  if (payload.pageUrlFilter !== undefined) {
    item.pageUrlFilter = payload.pageUrlFilter;
  }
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
} = useRuleDrag(
  ajaxDataList,
  () => persist(),
  (sourceGroupId, ruleKey, targetGroupId) => openRuleCopy(sourceGroupId, ruleKey, undefined, targetGroupId),
);

/* ---------------- 规则的两个分区 ---------------- */

/**
 * 取规则并保证有 responses 数组。normalizeRule 只保证结构、把结果写回原对象，
 * 不生成任何方案：新模型没有兜底，空数组就是“响应处理区没有方案”。
 */
/** 子组件改规则 / 分组的统一入口：按 key / id 找当前对象，再持久化 */
function applyRuleChange(rule: DefaultInterfaceObject, change: (target: DefaultInterfaceObject) => void): void {
  const target = findRule(rule.key);
  if (!target) return;
  change(target);
  void persist();
}
function applyGroupChange(group: AjaxDataListObject, change: (target: AjaxDataListObject) => void): void {
  const target = ajaxDataList.value.find((entry) => entry.id === group.id);
  if (!target) return;
  change(target);
  void persist();
}

function findRule(ruleKey: string): DefaultInterfaceObject | undefined {
  return findRuleByKey(ajaxDataList.value, ruleKey)?.item;
}

/* ---------- 请求改写方案 ---------- */

function onRequestSchemeAdd(item: DefaultInterfaceObject): void {
  const target = findRule(item.key);
  if (!target) return;
  requestSchemeModalRef.value?.openForRule(target);
}

function openRequestSchemeEditor(item: DefaultInterfaceObject, id: string): void {
  const target = findRule(item.key);
  if (!target) return;
  requestSchemeModalRef.value?.openForRule(target, id);
}

/** 方案编辑器保存：新建就追加到请求分区末尾，编辑只覆盖这一个方案 */
function onRequestSchemeSave(payload: RequestSchemeModalSave): void {
  const item = findRule(payload.ruleKey);
  if (!item) return;
  applyRequestSchemeSave(item, payload);
  void persist();
  showToast(t('ruleSaved'), 'success');
}

/* ---------- 响应方案 ---------- */

/** 添加响应：打开统一的响应编辑器，保存后才落一行（不往列表里塞空占位行） */
function onVariantAdd(item: DefaultInterfaceObject): void {
  const target = findRule(item.key);
  if (!target) return;
  variantModalRef.value?.openModal({ ruleKey: target.key, request: target.request, matchMethod: target.matchMethod });
}

/** 响应方案可以删到空：没有方案的规则不参与拦截，也不会被自动补兜底 */
function openRuleCopy(groupId: string, ruleKey: string, variantId?: string, preferredTargetGroupId?: string): void {
  if (
    !ajaxDataList.value.some(
      (group) => group.id === groupId && group.interfaceList.some((rule) => rule.key === ruleKey),
    )
  ) {
    return;
  }
  copySourceGroupId.value = groupId;
  copySourceRuleKey.value = ruleKey;
  copySourceVariantId.value = variantId;
  copyPreferredTargetGroupId.value = preferredTargetGroupId;
  copyModalOpen.value = true;
}

async function confirmRuleCopy(selection: {
  targetGroupId: string;
  targetRuleKey?: string;
  mode: RuleCopyMode;
  conflictAction?: 'update' | 'disabled';
  acknowledgeParentMismatch: boolean;
}): Promise<void> {
  if (copySubmitting.value) return;
  copySubmitting.value = true;
  try {
    const base = await readRules();
    const sourceGroup = base.list.find((group) => group.id === copySourceGroupId.value);
    const sourceRule = sourceGroup?.interfaceList.find((rule) => rule.key === copySourceRuleKey.value);
    const targetGroup = base.list.find((group) => group.id === selection.targetGroupId);
    if (!sourceGroup || !sourceRule || !targetGroup) throw new Error('stale-target');
    const plan = planRuleCopy({
      sourceGroup,
      sourceRule,
      sourceVariantId: copySourceVariantId.value,
      targetGroup,
      targetRuleKey: selection.targetRuleKey,
      mode: selection.mode,
      conflictAction: selection.conflictAction,
      acknowledgeParentMismatch: selection.acknowledgeParentMismatch,
    });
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
      await putEntry<'blob'>({
        key,
        type: 'blob',
        blob: entry.blob,
        hostname: entry.hostname,
        ruleKey,
        mime: entry.mime,
        url: entry.url,
      });
      resourceMap.set(oldKey, key);
      return key;
    };
    const originalTargetRule = selection.targetRuleKey
      ? targetGroup.interfaceList.find((rule) => rule.key === selection.targetRuleKey)
      : undefined;
    for (const rule of [plan.rule]) {
      const pairs: Array<{ oldKey: string; set: (key: string) => void }> = [];
      const newRule = selection.mode === 'copy-rule';
      const oldVariants = new Map(
        (originalTargetRule?.responses ?? []).map((variant) => [variant.id, variant.binaryKey]),
      );
      if (newRule && rule.binaryKey) {
        pairs.push({
          oldKey: rule.binaryKey,
          set: (key) => {
            rule.binaryKey = key;
          },
        });
      }
      for (const variant of rule.responses ?? []) {
        const oldBinaryKey = oldVariants.get(variant.id);
        if (variant.binaryKey && (newRule || variant.binaryKey !== oldBinaryKey)) {
          pairs.push({
            oldKey: variant.binaryKey,
            set: (key) => {
              variant.binaryKey = key;
            },
          });
        }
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
          kind:
            selection.mode === 'copy-rule'
              ? 'copy-rule'
              : selection.mode === 'copy-variant'
                ? 'copy-variant'
                : 'merge-responses',
          summary:
            selection.mode === 'copy-rule'
              ? t('copyRuleHistorySummary')
              : selection.mode === 'copy-variant'
                ? t('copyVariantHistorySummary')
                : t('mergeHistorySummary'),
          resourceKeys: [...resourceMap.values()],
        },
      });
    } catch (error) {
      const current = await readRules().catch(() => undefined);
      if (current) {
        await removeUnreferencedRuleResources(
          [...resourceMap.values()],
          new Set(current.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf))),
        );
      }
      throw error;
    }
    copyModalOpen.value = false;
    showToast(
      `${t('copyComplete')} · ${target.summaryText} · +${plan.added} / ~${plan.updated} / =${plan.skipped}`,
      'success',
      4200,
    );
  } catch (error) {
    showToast(
      t(
        error instanceof Error && error.message === 'copy-missing-resource'
          ? 'copyMissingResource'
          : error instanceof Error && error.message === 'stale-target'
            ? 'captureTargetChanged'
            : 'copyFailed',
      ),
      'error',
      6000,
    );
  } finally {
    copySubmitting.value = false;
  }
}

/**
 * 上移 / 下移：只在**同一阶段**内交换位置。
 * 静态 Mock 之间比先后、JS 转换之间比先后；跨阶段交换不改变任何判定结果，
 * 界面又是分阶段展示的，跨阶段移动只会让人以为“点了没反应”。
 */
const {
  searchText,
  hasSearch,
  totalRuleCount,
  matchedRuleCount,
  matchesSearch,
  groupHasMatches,
  enabledCountOf,
  matchedCountOf,
  expandedOf,
} = useRuleSearch(ajaxDataList);
/** 搜索/未匹配过滤时可见分组少于全量，拖动会重排错位，直接禁用。 */
const groupDragDisabled = computed(() => hasSearch.value || visibleGroups.value.length !== ajaxDataList.value.length);

onMounted(async () => {
  await initLocale();
  await initSkin();
  const state = await getState();
  // 只要 storage 里存在就用（包括用户主动清空的空数组），否则会错误回退到默认模板
  if (state.ajaxDataList) {
    ajaxDataList.value = state.ajaxDataList;
  }
  setBaseFromCached(state.ajaxDataList);
  const requestedTabId = Number(new URLSearchParams(location.search).get('tabId'));
  panelContextTabId = Number.isInteger(requestedTabId) && requestedTabId > 0 ? requestedTabId : null;
  if (panelContextTabId !== null) {
    const context = (await browser.runtime.sendMessage({
      type: 'ajaxTools_panel_context',
      action: 'get',
      tabId: panelContextTabId,
    })) as { pageUrl?: string } | undefined;
    pageUrl.value = context?.pageUrl ?? '';
  } else {
    pageUrl.value = '';
  }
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
    if (
      contextMessage?.type === 'ajaxTools_panel_context_changed' &&
      contextMessage.context?.tabId === panelContextTabId
    ) {
      pageUrl.value = contextMessage.context.pageUrl ?? '';
      return;
    }
    if (msg?.type === 'ajaxTools_updatePage' && msg.to === 'mainSettingSidePage') {
      // 外部消息统一归一化：防止非数组 / 嵌套 {} 导致 .flatMap 崩溃、Naive UI 渲染异常
      if (!Array.isArray(msg.ajaxDataList)) return;
      const normalized = normalizeAjaxDataList(msg.ajaxDataList);
      if (isLocalWrite() || ruleSaveError.value) return;
      void readRules().then((snapshot) => {
        if (isLocalWrite() || ruleSaveError.value) return;
        if (JSON.stringify(snapshot.list) !== JSON.stringify(normalized)) return;
        replaceDraft(snapshot);
      });
    }
  });

  // storage 变化实时同步：其他 main 标签页 / U-Network 面板改规则时，本页跟着更新
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes[StorageKey.ajaxToolsSwitchOn]) {
      ajaxToolsSwitchOn.value = changes[StorageKey.ajaxToolsSwitchOn].newValue !== false;
    }
    if (changes[StorageKey.ajaxToolsSwitchOnNot200]) {
      ajaxToolsSwitchOnNot200.value = changes[StorageKey.ajaxToolsSwitchOnNot200].newValue !== false;
    }
    if (changes[StorageKey.ajaxToolsTopLevelOnly]) {
      ajaxToolsTopLevelOnly.value = changes[StorageKey.ajaxToolsTopLevelOnly].newValue !== false;
    }
    if (changes[StorageKey.ajaxToolsShowUnmatchedGroups]) {
      showUnmatched.value = changes[StorageKey.ajaxToolsShowUnmatchedGroups].newValue === true;
    }
    if (isLocalWrite() || ruleSaveError.value) return;
    const change = changes[StorageKey.ajaxDataList];
    if (change && Array.isArray(change.newValue)) {
      adoptExternal(
        normalizeAjaxDataList(change.newValue),
        Number(changes.ajaxToolsRuleRevision?.newValue) || undefined,
      );
    }
  });

  void notifyLegacyRulesOnce();
});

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
  ajaxDataList.value = [
    ...list,
    {
      summaryText: t('newGroupName'),
      collapseActiveKeys: [],
      headerClass: COLOR_MAP[list.length % COLOR_MAP.length],
      interfaceList: [{ ...defaultInterface() }],
    },
  ];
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
  if (placement === 'top') {
    list.unshift(item);
  } else {
    list.push(item);
  }
  ajaxDataList.value = list;
  persist();
}
/** 组级页面正则：只在这些页面上生效（空 = 不限站点） */
/**
 * 写字段：**原样保存**，不做任何压缩或重排。
 * 过去这里会对 headers / responseText 无条件 `JSON.parse` + `stringify(…, 4)`，
 * 保存即改变内容（也解释不清为什么"保存后格式变了"）；现在格式化只在两处显式发生：
 * 侧栏的「≡ 格式化」按钮、弹窗里 Monaco 的 Format Document。
 */
/**
 * 规则匹配 URL 变化后，捕获时的 sourceUrl 就不再代表这条规则，行头会显示过期路径。
 * 必须在「写入新 request 之前」调用，否则比较的是刚写进去的新值，永远判等。
 */
function syncSourceUrl(item: DefaultInterfaceObject, nextRequest: string): void {
  if (item.request === nextRequest) return;
  delete item.sourceUrl;
}

function onInterfaceListSave(p: ModifyDataModalOnSave) {
  // 优先用 key 定位；旧数据没有 key 时才退回数字下标（并做越界保护）
  const found = p.ruleKey ? findRuleByKey(ajaxDataList.value, p.ruleKey) : undefined;
  const item = found?.item ?? ajaxDataList.value[p.groupIndex]?.interfaceList?.[p.interfaceIndex];
  if (!item) return;

  // 一次性写入并只持久化一次，避免多次 storage 写入互相竞争导致保存丢失
  // 必须先按旧 request 判断，再写新值：赋值之后 syncSourceUrl 里的相等判断永远成立
  if (p.request !== undefined) {
    syncSourceUrl(item, p.request);
  }
  item.request = p.request;
  item.matchType = p.matchType;
  item.matchMethod = p.matchMethod;
  item.pageUrlFilter = p.pageUrlFilter ?? '';
  item.filters = p.filters ?? [];
  item.filterMode = p.filterMode ?? 'all';
  // 别名同步到旧字段，保证导出 / 旧版本导入仍然可读
  if (p.alias !== undefined) {
    item.alias = p.alias;
    item.requestDes = p.alias;
  }
  void persist();
  showToast(t('ruleSaved'), 'success');
}

/** 打开全屏编辑器，编辑指定变体 */
/**
 * 打开变体编辑器。
 * 注意：变体是规则的子项，URL / 别名 / 匹配方式都是规则级的，不属于变体。
 * 过去这里复用规则弹窗，用户点变体铅笔会看到一堆无关字段，所以拆成独立弹窗。
 */
function openVariantEditor(_groupIndex: number, item: DefaultInterfaceObject, variantId: string): void {
  variantModalRef.value?.openForRule(item, variantId);
}

/** 响应编辑器保存：新建就往响应分区追加，编辑只写这个方案自己的字段，规则级字段一概不碰 */
async function onVariantSave(p: VariantEditorSave): Promise<void> {
  // Finish pending inline edits before using a fresh storage snapshot for this explicit save.
  await persist();
  if (ruleSaveError.value) throw new Error(ruleSaveError.value);
  const base = await readRules();
  const list = cloneRules(base.list);
  const found = findRuleByKey(list, p.ruleKey);
  const target = found?.item;
  if (!target || (p.variantId && !normalizeRule(target).responses.some((variant) => variant.id === p.variantId))) {
    throw new Error(t('captureTargetChanged'));
  }
  let payload = p;
  if (p.variantId && p.baseVariant) {
    const current = normalizeRule(target).responses.find((variant) => variant.id === p.variantId)!;
    const fields = {
      management: ['name'],
      conditions: ['conditions', 'conditionMode'],
      execution: [
        'responseText',
        'bodyMode',
        'language',
        'executionMode',
        'responseHeaders',
        'statusCode',
        'sseKeepOpen',
        'streamKind',
        'binaryKey',
        'binaryMeta',
      ],
    } as const;
    const merged = { ...p };
    for (const groupFields of Object.values(fields)) {
      const read = (source: Record<string, unknown>) =>
        Object.fromEntries(groupFields.map((key) => [key, source[key]]));
      const baseValues = read(p.baseVariant as Record<string, unknown>);
      const draftValues = read(p as unknown as Record<string, unknown>);
      const currentValues = read(current as unknown as Record<string, unknown>);
      const draftChanged = JSON.stringify(draftValues) !== JSON.stringify(baseValues);
      const remoteChanged = JSON.stringify(currentValues) !== JSON.stringify(baseValues);
      if (draftChanged && remoteChanged && JSON.stringify(draftValues) !== JSON.stringify(currentValues)) {
        throw new Error(t('variantConcurrentConflict'));
      }
      if (!draftChanged) {
        Object.assign(merged, currentValues);
      }
    }
    payload = merged;
  }
  applyVariantSave(target, payload);
  const savedVariantId = p.variantId ?? normalizeRule(target).responses.at(-1)?.id;
  if (found) {
    found.group.collapsed = false;
    found.group.collapseActiveKeys = [...new Set([...found.group.collapseActiveKeys, target.key])];
  }
  const snapshot = await writeRules(list, { base });
  replaceDraft(snapshot);
  await nextTick();
  if (savedVariantId) {
    document
      .querySelector<HTMLElement>(
        `.at-rule-item[data-rule-key="${CSS.escape(target.key)}"] [data-variant-id="${CSS.escape(savedVariantId)}"]`,
      )
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  showToast(t('ruleSaved'), 'success');
}

function openEdit(groupIndex: number, interfaceIndex: number, v: DefaultInterfaceObject) {
  modifyModalRef.value?.openForRule(v, groupIndex, interfaceIndex);
}
function onImported(data: AjaxDataListObject[]) {
  if (!Array.isArray(data)) return;
  const { list, added, dropped } = planRuleImport(ajaxDataList.value, data);
  ajaxDataList.value = list;
  persist();
  // 旧结构的规则不解释、不迁移：明确告诉用户忽略了多少条
  if (dropped > 0) {
    showToast(`${dropped} ${t('legacyRulesIgnored')}`, 'info', 6000);
  }
  if (added === 0) {
    showToast(t('allDuplicated'), 'info');
  } else {
    showToast(`${t('importDone')} · ${added}`, 'success');
  }
}
/** 导入 / 批量添加的目标分组：已有分组追加，或按名称新建（groupIndex = -1） */
function onImportedInto(payload: {
  groupIndex: number;
  groupId?: string;
  newGroupName?: string;
  rules: DefaultInterfaceObject[];
}): void {
  if (!Array.isArray(payload.rules) || !payload.rules.length) return;
  let group = payload.groupId
    ? ajaxDataList.value.find((entry) => entry.id === payload.groupId)
    : payload.groupIndex >= 0
      ? ajaxDataList.value[payload.groupIndex]
      : undefined;
  if (payload.groupIndex >= 0 && !group) {
    showToast(t('captureTargetChanged'), 'error');
    return;
  }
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
  if (dropped > 0) {
    showToast(`${dropped} ${t('legacyRulesIgnored')}`, 'info', 6000);
  }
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
function runMenu(key: string) {
  if (key === 'import' || key === 'importSettings') {
    importModalRef.value?.open();
  } else if (key === 'importHar') {
    harModalRef.value?.open();
  } else if (key === 'exportBackup') {
    backupModalRef.value?.open();
  } else if (key === 'operationHistory') {
    operationHistoryRef.value?.open();
  } else if (key === 'exportSettings') {
    void onExportSettings();
  } else if (key === 'collapseAllGroups') {
    setAllGroupsCollapsed(true);
  } else if (key === 'expandAllGroups') {
    setAllGroupsCollapsed(false);
  } else if (key === 'dnr') {
    window.open(assetUrl('dnr.html'), '_blank');
  } else if (key === 'newtab') {
    window.open(assetUrl('main.html'), '_blank');
  }
}
async function onExportSettings(): Promise<void> {
  const settings = await collectSettings();
  const stamp = new Date().toISOString().slice(0, 10);
  exportJSON(`AjaxInterceptorSettings_${stamp}`, buildSettingsFile(settings));
  showToast(t('settingsExported'), 'success');
}
function onLocaleChange(next: Locale) {
  setLocale(next);
}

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
  const state = await getState([
    'ajaxToolsSwitchOn',
    'ajaxToolsSwitchOnNot200',
    'ajaxToolsTopLevelOnly',
    'ajaxDataList',
  ]);
  ajaxToolsSwitchOn.value = state.ajaxToolsSwitchOn;
  ajaxToolsSwitchOnNot200.value = state.ajaxToolsSwitchOnNot200;
  ajaxToolsTopLevelOnly.value = state.ajaxToolsTopLevelOnly;
  if (state.ajaxDataList) {
    ajaxDataList.value = state.ajaxDataList;
  }
  setBaseFromCached(state.ajaxDataList ?? ajaxDataList.value);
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
function setAllGroupsCollapsed(collapsed: boolean): void {
  if (hasSearch.value) {
    searchText.value = '';
  }
  for (const group of ajaxDataList.value) group.collapsed = collapsed;
  void persist();
}
/** 分组仍展开时，批量展开 / 折叠组内所有规则的编辑器 */
</script>
