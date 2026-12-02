<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed, watch, reactive, h } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject, UpdatePageMessage } from '../../types';
import { defaultAjaxDataList, defaultInterface, COLOR_MAP, HTTP_METHOD_MAP } from '../../utils/constants';
import { getState, setState, StorageKey, normalizeAjaxDataList } from '../../utils/storage';
import { prettyJsonIfValid } from '../../utils/jsonText';
import { assetUrl } from '../../utils/runtime';
import { popupWindow } from '../../utils/pictureInPicture';
import ModifyDataModal, { type ModifyDataModalOnSave } from '../ModifyDataModal.vue';
import CodeEditor from '../CodeEditor.vue';
import ImportJsonModal from '../ImportJsonModal.vue';
import ImportHarModal from '../ImportHarModal.vue';
import { t, locale, setLocale, initLocale, type Locale } from '../../utils/i18n';
import { removeByRuleKey, removeEntry, getEntry } from '../../utils/responseCache';
import { ruleKindOf, RULE_KIND_LABEL, type RuleKind } from '../../utils/ruleKind';
import { isValidRegex } from '../../utils/match';
import ExportBackupModal from '../ExportBackupModal.vue';
import AppIcon from '../AppIcon.vue';
import ToastHost from '../ToastHost.vue';
import { showToast } from '../../utils/toast';
import { themeOverrides } from '../../utils/theme';
import { initSkin, setSkin, isDark } from '../../utils/skin';
import { collectSettings, buildSettingsFile } from '../../utils/settingsFile';
import { exportJSON } from '../../utils/exportJson';
import { darkTheme } from 'naive-ui';

const ajaxDataList = ref<AjaxDataListObject[]>(defaultAjaxDataList());
const ajaxToolsSwitchOn = ref(true);
const ajaxToolsSwitchOnNot200 = ref(true);
const ajaxToolsTopLevelOnly = ref(true);
const modifyModalRef = ref<InstanceType<typeof ModifyDataModal> | null>(null);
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
    if (namespace !== 'local' || localPersistCount > 0) return;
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
  const pretty = prettyJsonIfValid(item.responseText);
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
  if (rule?.binaryKey) void removeEntry(rule.binaryKey as string).catch(() => {});
  const group = ajaxDataList.value[index];
  group.collapseActiveKeys = group.collapseActiveKeys.filter(k => k !== key);
  group.interfaceList = group.interfaceList.filter(v => v.key !== key);
  persist();
  showToast(t('ruleDeleted'), 'info');
}
function onInterfaceListSave(p: ModifyDataModalOnSave) {
  // 优先用 key 定位；旧数据没有 key 时才退回数字下标（并做越界保护）
  const found = p.ruleKey ? findRuleByKey(p.ruleKey) : undefined;
  const item = found?.item ?? ajaxDataList.value[p.groupIndex]?.interfaceList?.[p.interfaceIndex];
  if (!item) return;
  const map: Partial<Record<keyof ModifyDataModalOnSave, string | boolean>> = {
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
function openEdit(groupIndex: number, interfaceIndex: number, v: DefaultInterfaceObject) {
  modifyModalRef.value?.openModal({
    groupIndex, interfaceIndex, ruleKey: v.key, activeTab: 'Response',
    request: v.request,
    replacementMethod: v.replacementMethod,
    replacementUrl: v.replacementUrl,
    replacementStatusCode: v.replacementStatusCode,
    headersText: v.headers,
    requestPayloadText: v.requestPayloadText,
    responseLanguage: v.language,
    responseText: v.responseText,
    binaryKey: v.binaryKey,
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
/** HAR 导入到现有分组：按 key/URL 去重后追加，避免重复点两次导入出两条一样的规则 */
function onImportedInto(payload: { groupIndex: number; rules: DefaultInterfaceObject[] }): void {
  const group = ajaxDataList.value[payload.groupIndex];
  if (!group) return;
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
    <nav class="ajax-tools-iframe-action">
      <div class="at-topbar">
        <div v-if="!embedded" class="at-brand">
          <span class="at-brand-mark" :class="{ 'is-off': !ajaxToolsSwitchOn }">
            <AppIcon name="zap" :size="15" />
          </span>
          <span class="at-brand-name">{{ t('brand') }}</span>
        </div>

        <button
          v-if="!embedded"
          type="button"
          class="at-status-pill"
          :class="{ 'is-off': !ajaxToolsSwitchOn }"
          :title="t('interceptToggleTip')"
          :aria-label="t('interceptToggleTip')"
          @click="toggleMaster"
        >
          <span class="at-status-dot" />
          <span>{{ ajaxToolsSwitchOn ? t('interceptOn') : t('interceptOff') }}</span>
        </button>

        <div class="at-search" :class="{ 'is-active': hasSearch }">
          <AppIcon name="search" :size="15" class="at-search-icon" />
          <input
            ref="searchRef"
            v-model="searchText"
            class="at-search-input"
            type="text"
            spellcheck="false"
            autocomplete="off"
            :placeholder="t('searchRules')"
            :aria-label="t('searchRules')"
          />
          <span v-if="hasSearch" class="at-search-count" :title="`${matchedRuleCount} / ${totalRuleCount}`">
            {{ matchedRuleCount }}/{{ totalRuleCount }}
          </span>
          <button v-if="hasSearch" type="button" class="at-search-clear" :title="t('clear')" @click="searchText = ''">
            <AppIcon name="close" :size="13" />
          </button>
          <kbd v-else class="at-kbd">{{ isMac ? '⌘K' : 'Ctrl K' }}</kbd>
        </div>

        <div class="at-topbar-actions">
          <n-popover trigger="click" placement="bottom-end" :show-arrow="false" style="width: 312px;">
            <template #trigger>
              <button type="button" class="at-icon-btn" :title="t('settings')" :aria-label="t('settings')">
                <AppIcon name="settings" />
              </button>
            </template>
            <div class="at-settings">
              <div class="at-settings-title">{{ t('settingsInterception') }}</div>
              <label class="at-setting-row">
                <span class="at-setting-text">
                  <span class="at-setting-name">{{ t('topLevelOnly') }}</span>
                  <span class="at-setting-desc">{{ t('topLevelOnlyTip') }}</span>
                </span>
                <n-switch size="small" :value="ajaxToolsTopLevelOnly" @update:value="onTopLevelOnlyChange" />
              </label>
              <label class="at-setting-row">
                <span class="at-setting-text">
                  <span class="at-setting-name">{{ t('non200') }}</span>
                  <span class="at-setting-desc">{{ t('non200Tip') }}</span>
                </span>
                <n-switch size="small" :value="ajaxToolsSwitchOnNot200" @update:value="onNon200Change" />
              </label>
              <div class="at-settings-sep" />
              <div class="at-settings-title">{{ t('language') }}</div>
              <n-radio-group :value="locale" size="small" class="at-lang-group" @update:value="(v: Locale) => onLocaleChange(v)">
                <n-radio value="zh">中文</n-radio>
                <n-radio value="en">English</n-radio>
              </n-radio-group>
              <div class="at-settings-sep" />
              <div class="at-settings-about">
                <span class="at-settings-version">{{ t('version') }} {{ version }}</span>
                <a href="https://github.com/PengChen96/ajax-tools" target="_blank" rel="noreferrer">
                  <AppIcon name="github" :size="14" /> GitHub
                </a>
                <a href="https://github.com/PengChen96/ajax-tools/discussions" target="_blank" rel="noreferrer">
                  {{ t('discussions') }}
                </a>
              </div>
            </div>
          </n-popover>

          <button
            v-if="!embedded"
            type="button"
            class="at-icon-btn"
            :title="isDark ? t('themeLight') : t('themeDark')"
            :aria-label="isDark ? t('themeLight') : t('themeDark')"
            @click="toggleSkin"
          >
            <AppIcon :name="isDark ? 'sun' : 'moon'" />
          </button>

          <button
            v-if="!inIframe"
            type="button"
            class="at-icon-btn at-pip-btn"
            :title="t('pictureInPicture')"
            :aria-label="t('pictureInPicture')"
            @click="popupWindow(assetUrl('main.html'))"
          >
            <AppIcon name="pip" />
          </button>

          <button type="button" class="at-primary-btn" :title="t('addGroup')" @click="onGroupAdd">
            <AppIcon name="plus" :size="15" />
            <span>{{ t('addGroup') }}</span>
          </button>

          <n-dropdown trigger="click" :options="mainMenuItems()" @select="runMenu">
            <button type="button" class="at-icon-btn" :title="t('moreActions')" :aria-label="t('moreActions')" data-testid="main-menu">
              <AppIcon name="more" />
            </button>
          </n-dropdown>
        </div>
      </div>
    </nav>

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

      <div v-for="(group, index) in ajaxDataList" v-show="groupHasMatches(group)" :key="index"
        class="ajax-tools-group" :class="{ 'is-collapsed': isGroupCollapsed(group) }">
        <div class="ajax-tools-iframe-body-header" :class="group.headerClass">
          <button
            type="button"
            class="at-group-toggle"
            :class="{ 'is-open': !isGroupCollapsed(group) }"
            :title="hasSearch ? t('collapseWhileSearching') : isGroupCollapsed(group) ? t('expandGroup') : t('collapseGroup')"
            :aria-label="hasSearch ? t('collapseWhileSearching') : isGroupCollapsed(group) ? t('expandGroup') : t('collapseGroup')"
            :aria-expanded="!isGroupCollapsed(group)"
            :disabled="hasSearch"
            @click="onGroupCollapseToggle(index)"
          >
            <AppIcon name="chevron-right" :size="15" />
          </button>

          <n-input
            v-model:value="group.summaryText"
            size="small"
            class="ajax-tools-iframe-body-header-input at-group-name"
            :placeholder="t('groupName')"
            @update:value="(v: string) => onGroupSummaryTextChange(index, v)"
          />

          <span class="ajax-tools-group-count"
            :title="hasSearch ? `${matchedCountOf(group)} / ${group.interfaceList.length} ${t('rulesUnit')}` : `${group.interfaceList.length} ${t('rulesUnit')}`">
            <strong>{{ hasSearch ? matchedCountOf(group) : group.interfaceList.length }}</strong><span class="at-count-label"> {{ t('rulesUnit') }}</span>
          </span>
          <span v-if="enabledCountOf(group) < group.interfaceList.length" class="at-group-disabled-count"
            :title="t('enabledRules')">
            {{ enabledCountOf(group) }}/{{ group.interfaceList.length }}
          </span>

          <n-popover trigger="click" placement="bottom-end" :show-arrow="false" style="width: 320px;">
            <template #trigger>
              <button
                type="button"
                class="at-scope-chip"
                :class="{ 'is-on': !!group.pageUrlFilter, 'is-invalid': !!group.pageUrlFilter && !isValidRegex(group.pageUrlFilter) }"
                :title="group.pageUrlFilter || t('pageFilterTip')"
                :aria-label="t('pageScope')"
              >
                <AppIcon name="filter" :size="13" />
                <span v-if="group.pageUrlFilter" class="at-scope-label">{{ t('pageScopeOn') }}</span>
              </button>
            </template>
            <div class="at-scope-panel">
              <div class="at-scope-head">
                <AppIcon name="scope" :size="14" />
                <strong>{{ t('pageScope') }}</strong>
              </div>
              <p class="at-scope-hint">{{ t('pageFilterTip') }}</p>
              <n-input
                size="small"
                :value="group.pageUrlFilter ?? ''"
                :placeholder="t('pageFilterPlaceholder')"
                :status="group.pageUrlFilter && !isValidRegex(group.pageUrlFilter) ? 'error' : undefined"
                @update:value="(v: string) => onGroupPageFilterChange(index, v)"
              />
              <div class="at-scope-footer">
                <span v-if="group.pageUrlFilter && !isValidRegex(group.pageUrlFilter)" class="at-scope-error">{{ t('scopeInvalid') }}</span>
                <button v-if="group.pageUrlFilter" type="button" class="at-link-btn" @click="onGroupPageFilterChange(index, '')">
                  {{ t('clear') }}
                </button>
              </div>
            </div>
          </n-popover>

          <n-switch size="small" :value="isGroupEnabled(group)" :title="t('groupEnableToggle')"
            @update:value="(v: boolean) => onGroupOpenChange(index, v)" />
          <n-dropdown trigger="click" :options="groupDropdownItems(index)" @select="(k: string) => onGroupSelect(index, k)">
            <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
              <AppIcon name="more" />
            </button>
          </n-dropdown>
        </div>

        <div v-if="!isGroupCollapsed(group) || hasSearch" class="at-group-content">
        <n-collapse :key="index" :expanded-names="expandedOf(group)" @update:expanded-names="(names: string[]) => onCollapseChangeGuarded(index, names)">
          <template v-for="(item, i) in group.interfaceList" :key="item.key">
          <n-collapse-item v-if="matchesSearch(item)" :name="item.key">
            <template #header>
              <div class="ajax-tools-rule-header" @click.stop>
                <div class="ajax-tools-rule-row1">
                  <n-select size="small" class="at-match-method ajax-tools-method"
                    :class="`method-${(item.matchMethod || 'any').toLowerCase()}`"
                    :value="item.matchMethod"
                    :options="[{label:t('anyMethod'),value:''}, ...HTTP_METHOD_MAP.map(m => ({label:m,value:m}))]"
                    :title="t('methodLabel')"
                    @update:value="(v: string) => onRuleFieldChange(item.key, index, i, 'matchMethod', v)" />
                  <n-input size="small" class="ajax-tools-rule-url" :value="item.request"
                    :placeholder="t('matchingUrl')" spellcheck="false"
                    @update:value="(v: string) => onRuleFieldChange(item.key, index, i, 'request', v)" />
                </div>
                <div class="ajax-tools-rule-row2">
                  <n-select size="small" class="at-match-type" :value="item.matchType"
                    :options="[{label:t('normal'),value:'normal'},{label:t('regex'),value:'regex'}]"
                    :title="t('matchTypeLabel')"
                    @update:value="(v: string) => onRuleFieldChange(item.key, index, i, 'matchType', v)" />
                  <n-popover trigger="click" placement="bottom-start" :show-arrow="false" style="width: 320px;">
                    <template #trigger>
                      <button
                        type="button"
                        class="at-scope-chip at-scope-chip-sm"
                        :class="{ 'is-on': !!item.pageUrlFilter, 'is-invalid': !!item.pageUrlFilter && !isValidRegex(item.pageUrlFilter) }"
                        :title="item.pageUrlFilter || t('pageFilterTip')"
                        @click.stop
                      >
                        <AppIcon name="filter" :size="12" />
                        <span v-if="item.pageUrlFilter" class="at-scope-label">{{ t('pageScopeOn') }}</span>
                      </button>
                    </template>
                    <div class="at-scope-panel">
                      <div class="at-scope-head">
                        <AppIcon name="scope" :size="14" />
                        <strong>{{ t('pageScope') }}</strong>
                      </div>
                      <p class="at-scope-hint">{{ t('pageFilterTip') }}</p>
                      <n-input
                        size="small"
                        :value="item.pageUrlFilter ?? ''"
                        :placeholder="t('pageFilterPlaceholder')"
                        :status="item.pageUrlFilter && !isValidRegex(item.pageUrlFilter) ? 'error' : undefined"
                        @update:value="(v: string) => onRuleFieldChange(item.key, index, i, 'pageUrlFilter', v)"
                      />
                      <div class="at-scope-footer">
                        <span v-if="item.pageUrlFilter && !isValidRegex(item.pageUrlFilter)" class="at-scope-error">{{ t('scopeInvalid') }}</span>
                        <button v-if="item.pageUrlFilter" type="button" class="at-link-btn"
                          @click="onRuleFieldChange(item.key, index, i, 'pageUrlFilter', '')">{{ t('clear') }}</button>
                      </div>
                    </div>
                  </n-popover>
                  <n-input size="small" class="ajax-tools-iframe-request-des-input" :value="item.requestDes"
                    :placeholder="t('remark')"
                    @update:value="(v: string) => onRuleFieldChange(item.key, index, i, 'requestDes', v)" />
                </div>
              </div>
            </template>
            <template #header-extra>
              <div class="at-rule-actions" @click.stop>
                <button v-if="ruleKind(item) !== 'http'" type="button"
                  class="at-kind-badge" :class="`kind-${ruleKind(item)}`"
                  :title="ruleKindTitle(item)"
                  @click="onRuleKindClick(index, i, item)">
                  {{ RULE_KIND_LABEL[ruleKind(item)] }}<span v-if="ruleKindSub(item)" class="at-kind-sub"> · {{ ruleKindSub(item) }}</span>
                </button>
                <n-switch size="small" :value="item.open" :title="t('enableRule')"
                  @update:value="(v: boolean) => onRuleFieldChange(item.key, index, i, 'open', v)" />
                <n-dropdown trigger="click" :options="interfaceDropdownItems(index, i)"
                  @select="(k: string) => onInterfaceSelect(index, i, k)">
                  <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
                    <AppIcon name="more" />
                  </button>
                </n-dropdown>
              </div>
            </template>
            <div class="at-rule-body">
              <!-- 二进制规则的响应体在 IDB 里，textarea 展示不出来（之前是一块空框，像“忘了填”） -->
              <div v-if="ruleKind(item) === 'binary'" class="ajax-tools-binary-card">
                <span class="at-binary-icon"><AppIcon name="file" :size="18" /></span>
                <div class="ajax-tools-binary-meta">
                  <div class="ajax-tools-binary-title">{{ t('binaryBodyTitle') }}</div>
                  <div class="ajax-tools-binary-sub">{{ binaryMeta[item.binaryKey as string] ?? t('localFile') }}</div>
                </div>
                <n-button size="tiny" @click="openEdit(index, i, item)">{{ t('replaceFile') }}</n-button>
              </div>
              <template v-else>
                <CodeEditor :model-value="item.responseText" :language="item.language === 'json' ? 'json' : 'text'"
                  :height="112" :placeholder="t('responsePlaceholder')"
                  :formatable="item.language === 'json'"
                  @update:model-value="(v: string) => onRuleFieldChangeRaw(item.key, index, i, 'responseText', v)"
                  @format="onRuleResponseFormat(item.key, index, i)" />
                <div v-if="!item.responseText" class="at-rule-empty">{{ t('emptyResponseBody') }}</div>
                <button type="button" class="ajax-tools-textarea-edit" :title="t('editRule')" :aria-label="t('editRule')"
                  @click="openEdit(index, i, item)">
                  <AppIcon name="pencil" :size="13" />
                </button>
              </template>
            </div>
          </n-collapse-item>
          </template>
        </n-collapse>

        <div class="ajax-tools-iframe-body-footer">
          <button type="button" class="ajax-tools-add-rule" @click="onInterfaceListAdd(index)">
            <AppIcon name="plus" :size="14" />
            <span>{{ t('addInterface') }}</span>
          </button>
        </div>
        </div>
      </div>
    </main>

    <ModifyDataModal ref="modifyModalRef" @save="onInterfaceListSave" />
    <ImportJsonModal ref="importModalRef" @imported="onImported" @restored="onBackupRestored" @settings-imported="onBackupRestored" />
    <ExportBackupModal ref="backupModalRef" @exported="onBackupExported" />
    <ImportHarModal ref="harModalRef" :groups="ajaxDataList" @imported="onImported" @imported-into="onImportedInto" />
    <ToastHost />
  </div>
  </n-config-provider>
</template>
