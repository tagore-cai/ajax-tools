<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed, watch, reactive, h } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject, FilterMode, RuleFilter, UpdatePageMessage } from '../../types';
import { defaultAjaxDataList, defaultInterface, COLOR_MAP, HTTP_METHOD_MAP } from '../../utils/rules/constants';
import { getState, setState, StorageKey, normalizeAjaxDataList } from '../../utils/storage';
import { prettyJsonIfValid } from '../../utils/rules/jsonText';
import { assetUrl } from '../../utils/storage/runtime';
import { popupWindow } from '../../utils/ui/pictureInPicture';
import ModifyDataModal, { type ModifyDataModalOnSave } from '../modals/ModifyDataModal.vue';
import VariantEditorModal, { type VariantEditorSave } from '../modals/VariantEditorModal.vue';
import CodeEditor from '../editor/CodeEditor.vue';
import ImportJsonModal from '../modals/ImportJsonModal.vue';
import ImportHarModal from '../modals/ImportHarModal.vue';
import { t, locale, setLocale, initLocale, type Locale } from '../../utils/i18n';
import { removeByRuleKey, removeEntry, getEntry, putEntry } from '../../utils/storage/responseCache';
import { ruleKindOf, RULE_KIND_LABEL, type RuleKind } from '../../utils/rules/kind';
import { isValidRegex } from '../../utils/rules/match';
import ExportBackupModal from '../modals/ExportBackupModal.vue';
import RuleItem from '../rules/RuleItem.vue';
import RuleFiltersModal from '../rules/RuleFiltersModal.vue';
import FilterListEditor from '../rules/FilterListEditor.vue';
import { groupMatchesPage } from '../../utils/rules/groupScope';
import { normalizeRule, flattenRule, defaultVariant, newVariantId, binaryKeysOf } from '../../utils/rules/variant';
import type { ResponseVariant } from '../../types';
import { textKindOf, languageOfTextKind, streamKindOfTextKind, formatTextByKind, type TextKind } from '../../utils/rules/textKind';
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
const importModalRef = ref<InstanceType<typeof ImportJsonModal> | null>(null);
const harModalRef = ref<InstanceType<typeof ImportHarModal> | null>(null);
const backupModalRef = ref<InstanceType<typeof ExportBackupModal> | null>(null);
const searchText = ref('');
const searchRef = ref<HTMLInputElement | null>(null);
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

function openFilters(item: DefaultInterfaceObject): void {
  filtersRuleKey.value = item.key;
  filtersOpen.value = true;
}
function onFiltersSave(payload: { filters: RuleFilter[]; mode: FilterMode }): void {
  const item = filtersRuleKey.value ? findRuleByKey(filtersRuleKey.value)?.item : undefined;
  if (!item) return;
  item.filters = payload.filters;
  item.filterMode = payload.mode;
  void persist();
}

/* ---------------- 拖拽排序 / 跨组移动 / 复制 ---------------- */
const {
  dragState,
  dropTarget,
  dragCopy,
  onRuleDragStart,
  onRuleDragOver,
  dropIndicatorFor,
  resetDrag,
  duplicateRule,
  moveDragged,
  onRuleDrop,
  onGroupDragOver,
  onGroupDrop,
} = useRuleDrag(ajaxDataList, () => persist());

/* ---------------- 二进制规则 ---------------- */
function applyBinary(item: DefaultInterfaceObject, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }): void {
  item.binaryKey = payload.binaryKey;
  item.binaryMeta = payload.binaryMeta;
  item.language = 'binary';
  delete item.streamKind;
  item.responseText = '';
  void persist();
}
function clearBinary(item: DefaultInterfaceObject): void {
  const oldKey = item.binaryKey;
  delete item.binaryKey;
  delete item.binaryMeta;
  if (item.language === 'binary') item.language = 'text/plain';
  if (oldKey && !ajaxDataList.value.some((group) => group.interfaceList.some((rule) => rule.key !== item.key && rule.binaryKey === oldKey))) {
    void removeEntry(oldKey).catch(() => {});
  }
  void persist();
}

/* ---------------- 类型切换 / 格式化 ---------------- */
function onRuleTypeChange(item: DefaultInterfaceObject, kind: TextKind): void {
  item.language = languageOfTextKind(kind);
  const streamKind = streamKindOfTextKind(kind);
  if (streamKind) item.streamKind = streamKind;
  else delete item.streamKind;
  if (kind !== 'binary' && item.binaryKey) {
    delete item.binaryKey;
    delete item.binaryMeta;
  }
  if (kind === 'sse' && item.sseKeepOpen === undefined) item.sseKeepOpen = false;
  void persist();
}

/* ---------------- 响应变体 ---------------- */
/** 取规则并保证有 responses 数组（老数据现场归一化） */
function ensureVariants(item: DefaultInterfaceObject): ResponseVariant[] {
  const normalized = normalizeRule(item);
  if (!Array.isArray(item.responses) || !item.responses.length) {
    item.responses = normalized.responses;
  }
  return item.responses;
}

function onVariantAdd(item: DefaultInterfaceObject): void {
  const list = ensureVariants(item);
  list.push({ ...defaultVariant(), name: '' });
  void persist();
}

function onVariantRemove(item: DefaultInterfaceObject, id: string): void {
  const list = ensureVariants(item);
  if (list.length <= 1) return; // 至少留一个，否则规则没有响应可用
  const target = list.find((v) => v.id === id);
  const index = list.findIndex((v) => v.id === id);
  if (index < 0) return;
  list.splice(index, 1);
  // 变体被删后，它的二进制文件若无人引用则一并清理
  if (target?.binaryKey) void dropBinaryIfUnused(target.binaryKey);
  void persist();
}

function onVariantDuplicate(item: DefaultInterfaceObject, id: string): void {
  const list = ensureVariants(item);
  const index = list.findIndex((v) => v.id === id);
  if (index < 0) return;
  const source = list[index]!;
  const clone: ResponseVariant = {
    ...JSON.parse(JSON.stringify(source)),
    id: newVariantId(),
    name: (source.name ? source.name + ' ' : '') + t('ruleCopied'),
  };
  list.splice(index + 1, 0, clone);
  void persist();
}

function onVariantMove(item: DefaultInterfaceObject, id: string, placement: 'up' | 'down'): void {
  const list = ensureVariants(item);
  const index = list.findIndex((v) => v.id === id);
  if (index < 0) return;
  const next = placement === 'up' ? index - 1 : index + 1;
  if (next < 0 || next >= list.length) return;
  const [row] = list.splice(index, 1);
  list.splice(next, 0, row!);
  void persist();
}

function onVariantUpdate(item: DefaultInterfaceObject, id: string, patch: Partial<ResponseVariant>): void {
  const list = ensureVariants(item);
  const target = list.find((v) => v.id === id);
  if (!target) return;
  const prevBinaryKey = target.binaryKey;
  Object.assign(target, patch);
  // 切换类型时清掉二进制引用（patch 里已置 undefined）：判断 IDB 记录是否还有别处引用
  if (prevBinaryKey && !target.binaryKey) void dropBinaryIfUnused(prevBinaryKey);
  flattenRule(item);
  void persist();
}

function onVariantBinary(item: DefaultInterfaceObject, id: string, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }): void {
  const list = ensureVariants(item);
  const target = list.find((v) => v.id === id);
  if (!target) return;
  const prev = target.binaryKey;
  target.binaryKey = payload.binaryKey;
  target.binaryMeta = payload.binaryMeta;
  target.language = 'binary';
  if (prev && prev !== payload.binaryKey) void dropBinaryIfUnused(prev);
  flattenRule(item);
  void persist();
}

function onVariantClearBinary(item: DefaultInterfaceObject, id: string): void {
  const list = ensureVariants(item);
  const target = list.find((v) => v.id === id);
  if (!target) return;
  const prev = target.binaryKey;
  target.binaryKey = undefined;
  target.binaryMeta = undefined;
  if (target.language === 'binary') target.language = 'json';
  if (prev) void dropBinaryIfUnused(prev);
  flattenRule(item);
  void persist();
}

function onVariantFormat(item: DefaultInterfaceObject, id: string): void {
  const list = ensureVariants(item);
  const target = list.find((v) => v.id === id);
  if (!target) return;
  const pretty = formatTextByKind(target.responseText, textKindOf({ ...target } as Partial<DefaultInterfaceObject>));
  if (pretty === target.responseText) return;
  target.responseText = pretty;
  flattenRule(item);
  void persist();
}

/** 二进制记录是否还有别的规则/变体引用；没有才删 IDB */
async function dropBinaryIfUnused(binaryKey: string): Promise<void> {
  const stillUsed = ajaxDataList.value.some((group) => group.interfaceList.some((rule) => binaryKeysOf(rule).includes(binaryKey)));
  if (!stillUsed) await removeEntry(binaryKey).catch(() => {});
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


/** 搜索过滤（仅作用于展示，不改变数据索引，避免 index 错位误操作） */
function matchesSearch(item: DefaultInterfaceObject): boolean {
  const keyword = searchText.value.trim().toLowerCase();
  if (!keyword) return true;
  return [item.request, item.requestDes, item.matchMethod, item.responseText]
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

/** 本地写入计数：本页自己写 storage 时不再用 onChanged 覆盖列表，避免输入框失焦 / 下标失效 */
let localPersistCount = 0;
function persist(newList?: AjaxDataListObject[]): Promise<void> {
  localPersistCount += 1;
  return setState({ ajaxDataList: newList ?? ajaxDataList.value })
    .finally(() => { localPersistCount = Math.max(0, localPersistCount - 1); });
}

onMounted(async () => {
  await initLocale();
  await initSkin();
  const state = await getState();
  // 只要 storage 里存在就用（包括用户主动清空的空数组），否则会错误回退到默认模板
  if (state.ajaxDataList) ajaxDataList.value = state.ajaxDataList;
  pageUrl.value = state.ajaxToolsPageUrl || document.referrer || '';
  showUnmatched.value = state.ajaxToolsShowUnmatchedGroups === true;
  // 迁移旧数据：getState 已把顶层 {"0":...} 和嵌套的 collapseActiveKeys:{} 归一化，
  // 这里对比原始值做一次写回洗白（setState 内部会 JSON 序列化，避免再次写坏）。
  // 注意不能只判断顶层是否 Array —— "顶层是数组但嵌套是 {}" 也必须修复。
  const raw = (await browser.storage.local.get(StorageKey.ajaxDataList)) as { ajaxDataList?: unknown };
  if (raw.ajaxDataList !== undefined
      && JSON.stringify(raw.ajaxDataList) !== JSON.stringify(ajaxDataList.value)) {
    void setState({ ajaxDataList: ajaxDataList.value });
  }
  ajaxToolsSwitchOn.value = state.ajaxToolsSwitchOn;
  ajaxToolsSwitchOnNot200.value = state.ajaxToolsSwitchOnNot200;
  ajaxToolsTopLevelOnly.value = state.ajaxToolsTopLevelOnly;

  browser.runtime.onMessage.addListener((request: unknown) => {
    const msg = request as UpdatePageMessage;
    if (msg?.type === 'ajaxTools_updatePage' && msg.to === 'mainSettingSidePage') {
      // 外部消息统一归一化：防止非数组 / 嵌套 {} 导致 .flatMap 崩溃、Naive UI 渲染异常
      if (!Array.isArray(msg.ajaxDataList)) return;
      const normalized = normalizeAjaxDataList(msg.ajaxDataList);
      ajaxDataList.value = normalized;
      setState({ ajaxDataList: normalized });
    }
  });

  // storage 变化实时同步：其他 main 标签页 / U-Network 面板改规则时，本页跟着更新
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes[StorageKey.ajaxToolsPageUrl]) {
      pageUrl.value = String(changes[StorageKey.ajaxToolsPageUrl].newValue ?? '');
    }
    if (changes[StorageKey.ajaxToolsShowUnmatchedGroups]) {
      showUnmatched.value = changes[StorageKey.ajaxToolsShowUnmatchedGroups].newValue === true;
    }
    if (localPersistCount > 0) return;
    const change = changes[StorageKey.ajaxDataList];
    if (change && Array.isArray(change.newValue)) {
      const incoming = normalizeAjaxDataList(change.newValue);
      // 原地替换内容，保持数组引用不变：避免正在编辑的输入框 / 编辑器被整块重建
      ajaxDataList.value.splice(0, ajaxDataList.value.length, ...incoming);
    }
  });

  document.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('message', onWindowMessage);
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener('message', onWindowMessage);
});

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
    searchRef.value?.focus();
    searchRef.value?.select();
    return;
  }
  if (key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target)) {
    event.preventDefault();
    searchRef.value?.focus();
    return;
  }
  if (event.key === 'Escape' && document.activeElement === searchRef.value && searchText.value) {
    searchText.value = '';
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
  // 删除该组所有规则的持久化 body
  for (const item of ajaxDataList.value[index]?.interfaceList ?? []) {
    void removeByRuleKey(item.key).catch(() => {});
    if (item.binaryKey) void removeEntry(item.binaryKey as string).catch(() => {});
  }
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
    const item = group.interfaceList?.find(v => v.key === ruleKey);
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
/** 写字段（不格式化）：内联编辑器每敲一个字符都走这里，边输入边美化会让光标乱跳 */
function onRuleFieldChangeRaw(
  ruleKey: string,
  groupIndex: number,
  interfaceIndex: number,
  key: string,
  value: string | boolean,
): void {
  const found = ruleKey ? findRuleByKey(ruleKey) : undefined;
  const item = found?.item ?? ajaxDataList.value[groupIndex]?.interfaceList?.[interfaceIndex];
  if (!item) return;
  if (!item.key) item.key = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  (item as unknown as Record<string, string | boolean>)[key] = value;
  void persist();
}

/** 「格式化」按钮：只有用户点了才美化响应体，合法 JSON 变多行，SSE / 纯文本原样 */
function onRuleResponseFormat(ruleKey: string, groupIndex: number, interfaceIndex: number): void {
  const found = ruleKey ? findRuleByKey(ruleKey) : undefined;
  const item = found?.item ?? ajaxDataList.value[groupIndex]?.interfaceList?.[interfaceIndex];
  if (!item || typeof item.responseText !== 'string') return;
  // 按类型格式化：JSON 美化、SSE/WS 规范帧；text/js 原样返回（按钮不会展示）
  const pretty = formatTextByKind(item.responseText, textKindOf(item));
  if (pretty === item.responseText) return;
  item.responseText = pretty;
  void persist();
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
  void removeByRuleKey(key).catch(() => {});
  const rule = ajaxDataList.value[index]?.interfaceList?.find(v => v.key === key);
  // 二进制文件可能被「复制规则」共享：只有没有其它规则引用时才删除 IDB 记录
  const binaryShared = rule?.binaryKey
    ? ajaxDataList.value.some((group) => group.interfaceList.some((item) => item.key !== key && item.binaryKey === rule.binaryKey))
    : false;
  if (rule?.binaryKey && !binaryShared) void removeEntry(rule.binaryKey as string).catch(() => {});
  const group = ajaxDataList.value[index];
  group.collapseActiveKeys = group.collapseActiveKeys.filter(k => k !== key);
  group.interfaceList = group.interfaceList.filter(v => v.key !== key);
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

function onInterfaceListSave(p: ModifyDataModalOnSave) {
  // 优先用 key 定位；旧数据没有 key 时才退回数字下标（并做越界保护）
  const found = p.ruleKey ? findRuleByKey(p.ruleKey) : undefined;
  const item = found?.item ?? ajaxDataList.value[p.groupIndex]?.interfaceList?.[p.interfaceIndex];
  if (!item) return;

  // 从变体编辑器打开：响应体/类型/条件写回该变体，请求侧字段仍写规则
  const target = editingVariant.value && editingVariant.value.ruleKey === item.key
    ? ensureVariants(item).find((v) => v.id === editingVariant.value!.variantId)
    : undefined;
  editingVariant.value = null;
  if (target) {
    if (p.responseEditorValue !== undefined) target.responseText = p.responseEditorValue;
    if (p.language !== undefined) target.language = p.language;
    if (p.streamKind !== undefined) target.streamKind = p.streamKind as 'sse' | 'ws' | undefined;
    if (p.binaryKey !== undefined) target.binaryKey = p.binaryKey || undefined;
    if (p.sseKeepOpen !== undefined) target.sseKeepOpen = p.sseKeepOpen;
    target.conditions = (p.filters ?? []).map((filter) => ({ ...filter }));
    target.conditionMode = p.filterMode ?? 'all';
    flattenRule(item);
    // 请求侧字段仍属于规则本身
    syncSourceUrl(item, p.request);
    item.request = p.request;
    if (p.alias !== undefined) { item.alias = p.alias; item.requestDes = p.alias; }
    item.matchType = p.matchType;
    item.matchMethod = p.matchMethod;
    item.pageUrlFilter = p.pageUrlFilter ?? '';
    item.replacementMethod = p.replacementMethod;
    item.replacementUrl = p.replacementUrl;
    item.replacementStatusCode = p.replacementStatusCode;
    item.headers = p.headersEditorValue ?? item.headers;
    item.requestPayloadText = p.requestPayloadEditorValue ?? item.requestPayloadText;
    void persist();
    showToast(t('ruleSaved'), 'success');
    return;
  }
  const map: Partial<Record<keyof ModifyDataModalOnSave, string | boolean>> = {
    request: p.request,
    alias: p.alias,
    matchType: p.matchType,
    matchMethod: p.matchMethod,
    pageUrlFilter: p.pageUrlFilter,
    replacementMethod: p.replacementMethod,
    replacementUrl: p.replacementUrl,
    replacementStatusCode: p.replacementStatusCode,
    headersEditorValue: p.headersEditorValue,
    requestPayloadEditorValue: p.requestPayloadEditorValue,
    responseEditorValue: p.responseEditorValue,
    language: p.language,
    binaryKey: p.binaryKey ?? '',
    sseKeepOpen: p.sseKeepOpen,
  };
  const fieldMap: Record<string, string> = {
    headersEditorValue: 'headers',
    requestPayloadEditorValue: 'requestPayloadText',
    responseEditorValue: 'responseText',
  };
  // 一次性写入并只持久化一次，避免多次 storage 写入互相竞争导致保存丢失
  // 必须先按旧 request 判断，再写新值：assignRuleField 写完之后
  // syncSourceUrl 里的 item.request === nextRequest 永远成立，sourceUrl 清不掉。
  if (p.request !== undefined) syncSourceUrl(item, p.request);
  for (const [k, v] of Object.entries(map)) {
    if (v !== undefined) assignRuleField(item, fieldMap[k] ?? k, v);
  }
  // streamKind 必须能「写空」：弹窗里把 Response 类型改回 json 时就是取消流规则。
  // 旧实现 `if (p.streamKind)` 只写不清，导致流规则永远改不回普通 HTTP。
  if (p.streamKind) {
    item.streamKind = p.streamKind;
  } else {
    delete item.streamKind;
  }
  item.filters = p.filters ?? [];
  item.filterMode = p.filterMode ?? 'all';
  if (p.binaryMeta) item.binaryMeta = p.binaryMeta;
  else if (!p.binaryKey) delete item.binaryMeta;
  // 别名同步到旧字段，保证导出 / 旧版本导入仍然可读
  if (p.alias !== undefined) item.requestDes = p.alias;
  void persist();
  showToast(t('ruleSaved'), 'success');
}
function onInterfaceMove(index: number, i: number, placement: 'top' | 'bottom') {
  if (!ajaxDataList.value[index]?.interfaceList?.[i]) return;
  const list = ajaxDataList.value[index].interfaceList.slice();
  const [item] = list.splice(i, 1);
  if (placement === 'top') list.unshift(item);
  else list.push(item);
  ajaxDataList.value[index].interfaceList = list;
  persist();
}
/** 打开全屏编辑器，编辑指定变体 */
/** 弹窗当前编辑的变体（key = 规则 key，value = 变体 id）：保存时据此写回变体而不是规则 */
const editingVariant = ref<{ ruleKey: string; variantId: string } | null>(null);

/**
 * 打开变体编辑器。
 * 注意：变体是规则的子项，URL / 别名 / 匹配方式都是规则级的，不属于变体。
 * 过去这里复用规则弹窗，用户点变体铅笔会看到一堆无关字段，所以拆成独立弹窗。
 */
function openVariantEditor(groupIndex: number, item: DefaultInterfaceObject, variantId: string): void {
  const variants = ensureVariants(item);
  const variant = variants.find((v) => v.id === variantId);
  if (!variant) return;
  editingVariant.value = { ruleKey: item.key, variantId };
  variantModalRef.value?.openModal({
    ruleKey: item.key,
    variantId,
    name: variant.name ?? '',
    request: item.request,
    responseText: variant.responseText ?? '',
    responseLanguage: variant.language ?? 'json',
    responseHeaders: variant.responseHeaders ?? '',
    statusCode: variant.statusCode ?? '',
    binaryKey: variant.binaryKey,
    binaryMeta: variant.binaryMeta,
    streamKind: variant.streamKind,
    sseKeepOpen: variant.sseKeepOpen ?? false,
    conditions: variant.conditions ?? [],
    conditionMode: variant.conditionMode ?? 'all',
  });
}

/** 变体编辑器保存：只写变体自己的字段，规则级字段一概不碰 */
function onVariantSave(p: VariantEditorSave): void {
  const found = p.ruleKey ? findRuleByKey(p.ruleKey) : undefined;
  const item = found?.item;
  if (!item) return;
  const variants = ensureVariants(item);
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
  // 同步扁平字段：pageScript 与导出仍读它们
  flattenRule(item);
  void persist();
  editingVariant.value = null;
}

function openEdit(groupIndex: number, interfaceIndex: number, v: DefaultInterfaceObject) {
  modifyModalRef.value?.openModal({
    groupIndex, interfaceIndex, ruleKey: v.key, activeTab: 'Response',
    request: v.request,
    alias: v.alias ?? v.requestDes ?? '',
    matchType: v.matchType,
    matchMethod: v.matchMethod,
    pageUrlFilter: v.pageUrlFilter ?? '',
    filters: (v.filters ?? []).map((filter) => ({ ...filter })),
    filterMode: v.filterMode ?? 'all',
    replacementMethod: v.replacementMethod,
    replacementUrl: v.replacementUrl,
    replacementStatusCode: v.replacementStatusCode,
    headersText: v.headers,
    requestPayloadText: v.requestPayloadText,
    responseLanguage: v.language,
    responseText: v.responseText,
    binaryKey: v.binaryKey,
    binaryMeta: v.binaryMeta,
    streamKind: v.streamKind,
    sseKeepOpen: v.sseKeepOpen,
  });
}
function onImported(data: AjaxDataListObject[]) {
  if (!Array.isArray(data)) return;
  const signature = (v: DefaultInterfaceObject) => `${v.matchType ?? ''}|${v.matchMethod ?? ''}|${v.request ?? ''}`;
  const existing = new Set(
    ajaxDataList.value.flatMap((g) => g.interfaceList ?? []).map(signature),
  );
  let added = 0;
  const merged = ajaxDataList.value.map((g) => ({ ...g, interfaceList: [...(g.interfaceList ?? [])] }));
  for (const group of data) {
    const fresh = (group.interfaceList ?? []).filter((item) => {
      const sig = signature(item);
      if (existing.has(sig)) return false;
      existing.add(sig);
      added += 1;
      return true;
    });
    if (fresh.length) merged.push({ ...group, interfaceList: fresh });
  }
  ajaxDataList.value = merged;
  persist();
  if (added === 0) showToast(t('allDuplicated'), 'info');
  else showToast(`${t('importDone')} · ${added}`, 'success');
}
/** 导入 / 批量添加的目标分组：已有分组追加，或按名称新建（groupIndex = -1） */
function onImportedInto(payload: { groupIndex: number; newGroupName?: string; rules: DefaultInterfaceObject[] }): void {
  if (!Array.isArray(payload.rules) || !payload.rules.length) return;
  let group = payload.groupIndex >= 0 ? ajaxDataList.value[payload.groupIndex] : undefined;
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
  const signature = (v: DefaultInterfaceObject) => `${v.matchType ?? ''}|${v.matchMethod ?? ''}|${v.request ?? ''}`;
  const existing = new Set((group.interfaceList ?? []).map(signature));
  const fresh = payload.rules.filter((rule) => {
    const sig = signature(rule);
    if (existing.has(sig)) return false;
    existing.add(sig);
    return true;
  });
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
function interfaceDropdownItems(index: number, i: number) {
  const len = ajaxDataList.value[index].interfaceList.length;
  return [
    { label: t('editData'), key: 'edit', icon: iconOf('pencil') },
    { label: t('moveTop'), key: 'top', icon: iconOf('arrow-up'), disabled: i === 0 },
    { label: t('moveBottom'), key: 'bottom', icon: iconOf('arrow-down'), disabled: i === len - 1 },
    { type: 'divider', key: 'd3' },
    { label: t('deleteRule'), key: 'delete', icon: iconOf('trash') },
  ];
}
function onInterfaceSelect(groupIndex: number, interfaceIndex: number, key: string) {
  if (key === 'edit') openEdit(groupIndex, interfaceIndex, ajaxDataList.value[groupIndex].interfaceList[interfaceIndex]);
  else if (key === 'delete') onInterfaceListDelete(groupIndex, ajaxDataList.value[groupIndex].interfaceList[interfaceIndex].key);
  else onInterfaceMove(groupIndex, interfaceIndex, key as 'top' | 'bottom');
}
function runMenu(key: string) {
  if (key === 'import' || key === 'importSettings') importModalRef.value?.open();
  else if (key === 'importHar') harModalRef.value?.open();
  else if (key === 'exportBackup') backupModalRef.value?.open();
  else if (key === 'exportSettings') void onExportSettings();
  else if (key === 'collapseAllGroups') setAllGroupsCollapsed(true);
  else if (key === 'expandAllGroups') setAllGroupsCollapsed(false);
  else if (key === 'dnr') window.open(assetUrl('dnr.html'), '_blank');
  else if (key === 'newtab') window.open(assetUrl('main.html'), '_blank');
}
function mainMenuItems() {
  return [
    { label: t('import'), key: 'import', icon: iconOf('inbox') },
    { label: t('importHar'), key: 'importHar', icon: iconOf('file') },
    { label: t('exportBackup'), key: 'exportBackup', icon: iconOf('download') },
    { type: 'divider', key: 'd1' },
    { label: t('importSettings'), key: 'importSettings', icon: iconOf('settings') },
    { label: t('exportSettings'), key: 'exportSettings', icon: iconOf('download') },
    { type: 'divider', key: 'd2' },
    { label: t('collapseAllGroups'), key: 'collapseAllGroups', icon: iconOf('chevron-right') },
    { label: t('expandAllGroups'), key: 'expandAllGroups', icon: iconOf('chevron-down') },
    { type: 'divider', key: 'd3' },
    { label: t('dnrPage'), key: 'dnr', icon: iconOf('layers') },
    { label: t('newTab'), key: 'newtab', icon: iconOf('external') },
  ];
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
  await initSkin();
}
function onBackupRestored(summary: { rules: number; settings: boolean; binaries: number; bodies: number }): void {
  void refreshFromStorage().then(() => {
    showToast(`${t('restoreDone')} ${backupSummaryParts(summary).join(' · ')}`, 'success', 4200);
  });
}

/** 组开关展示的是「是否有规则启用」，与「是否展开」是两件事 */
function isGroupEnabled(group: AjaxDataListObject): boolean {
  return !!group.interfaceList.find(v => v.open);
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
  group.collapseActiveKeys = expanded ? group.interfaceList.map(v => v.key) : [];
  void persist();
}

/**
 * 规则类型徽标。列表里原本所有规则长得一样：SSE/WS 规则显示的是协议帧文本，
 * 二进制规则的 textarea 是空的，用户无法区分「故意为空」还是「忘了填」。
 * 判定复用 ruleKindOf，与引擎/弹窗永远同源。
 */
function ruleKind(item: DefaultInterfaceObject): RuleKind {
  return ruleKindOf(item);
}
function ruleKindTitle(item: DefaultInterfaceObject): string {
  const kind = ruleKindOf(item);
  if (kind === 'sse') return item.sseKeepOpen ? t('kindSseKeepTip') : t('kindSseCloseTip');
  if (kind === 'ws') return t('kindWsTip');
  if (kind === 'binary') return t('kindBinaryTip');
  return t('kindHttpTip');
}
function ruleKindSub(item: DefaultInterfaceObject): string {
  if (ruleKindOf(item) !== 'sse') return '';
  return item.sseKeepOpen ? t('sseKeepOpen') : t('sseCloseAfterSend');
}
/** SSE 徽标点击即切 keepOpen：这是最常调的一个开关，不该每次都开弹窗 */
function onToggleSseKeepOpen(item: DefaultInterfaceObject): void {
  item.sseKeepOpen = !item.sseKeepOpen;
  void persist();
}
function onRuleKindClick(groupIndex: number, interfaceIndex: number, item: DefaultInterfaceObject): void {
  if (ruleKindOf(item) === 'sse') onToggleSseKeepOpen(item);
  else openEdit(groupIndex, interfaceIndex, item);
}

/* ---------------- 二进制规则的文件信息（IDB 异步读取，按 key 缓存） ---------------- */

const binaryMeta = reactive<Record<string, string>>({});

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

async function loadBinaryMeta(key: string): Promise<void> {
  if (!key || binaryMeta[key]) return;
  binaryMeta[key] = t('fileReading');
  try {
    const entry = await getEntry('blob', key);
    const blob = entry?.blob as Blob | undefined;
    if (!blob) {
      binaryMeta[key] = t('fileMissing');
      return;
    }
    const name = (blob as File).name || t('untitledFile');
    binaryMeta[key] = [name, formatBytes(blob.size), entry?.mime || blob.type].filter(Boolean).join(' · ');
  } catch {
    binaryMeta[key] = t('fileReadFailed');
  }
}

/** 规则列表变化时补齐缺失的文件信息（同一 key 只读一次） */
watch(
  ajaxDataList,
  (list) => {
    for (const group of list) {
      for (const rule of group.interfaceList ?? []) {
        if (rule.binaryKey && !binaryMeta[rule.binaryKey]) void loadBinaryMeta(rule.binaryKey);
      }
    }
  },
  { deep: true, immediate: true },
);
</script>

<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" style="height:100%;">
  <div class="ajax-tools-iframe-container">
    <TopBar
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
        @rule-move="(key: string, placement: 'up' | 'down' | 'top' | 'bottom') => onRuleMoveCommand(view.index, key, placement)"
        @rule-add-variant="onVariantAdd"
        @rule-remove-variant="onVariantRemove"
        @rule-duplicate-variant="onVariantDuplicate"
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

    <RuleFiltersModal v-model:show="filtersOpen" :rule="filtersRule" @save="onFiltersSave" />
    <ModifyDataModal ref="modifyModalRef" @save="onInterfaceListSave" />
    <VariantEditorModal ref="variantModalRef" @save="onVariantSave" />
    <ImportHarModal ref="harModalRef" :groups="ajaxDataList" @imported="onImported" @imported-into="onImportedInto" />
    <ImportJsonModal ref="importModalRef" :groups="ajaxDataList" @imported="onImported" @imported-into="onImportedInto" @restored="onBackupRestored" @settings-imported="onBackupRestored" />
    <ExportBackupModal ref="backupModalRef" @exported="onBackupExported" />
    <ToastHost />
  </div>
  </n-config-provider>
</template>