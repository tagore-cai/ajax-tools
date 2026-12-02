<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed, watch, reactive } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject, UpdatePageMessage } from '../../types';
import { defaultAjaxDataList, defaultInterface, COLOR_MAP, HTTP_METHOD_MAP } from '../../utils/constants';
import { getState, setState, StorageKey, normalizeAjaxDataList } from '../../utils/storage';
import { exportJSON } from '../../utils/exportJson';
import { prettyJsonIfValid } from '../../utils/jsonText';
import { popupWindow } from '../../utils/pictureInPicture';
import { assetUrl } from '../../utils/runtime';
import ModifyDataModal, { type ModifyDataModalOnSave } from '../ModifyDataModal.vue';
import CodeEditor from '../CodeEditor.vue';
import ImportJsonModal from '../ImportJsonModal.vue';
import ImportHarModal from '../ImportHarModal.vue';
import { t, locale, setLocale, initLocale, type Locale } from '../../utils/i18n';
import { removeByRuleKey, removeEntry, getEntry } from '../../utils/responseCache';
import { ruleKindOf, RULE_KIND_LABEL, type RuleKind } from '../../utils/ruleKind';
import { isValidRegex } from '../../utils/match';
import { collectSettings, buildSettingsFile, parseSettingsFile, applySettings } from '../../utils/settingsFile';
import { themeOverrides } from '../../utils/theme';
import { initSkin, skin, isDark } from '../../utils/skin';
import { darkTheme } from 'naive-ui';

const ajaxDataList = ref<AjaxDataListObject[]>(defaultAjaxDataList());
const ajaxToolsSwitchOn = ref(true);
const ajaxToolsSwitchOnNot200 = ref(true);
const ajaxToolsTopLevelOnly = ref(true);
const modifyModalRef = ref<InstanceType<typeof ModifyDataModal> | null>(null);
const importModalRef = ref<InstanceType<typeof ImportJsonModal> | null>(null);
const harModalRef = ref<InstanceType<typeof ImportHarModal> | null>(null);
const settingsFileRef = ref<HTMLInputElement | null>(null);
const searchText = ref('');

const inIframe = computed(() => top?.location !== self.location);

/** 搜索过滤（仅作用于展示，不改变数据索引，避免 index 错位误操作） */
function matchesSearch(item: DefaultInterfaceObject): boolean {
  const keyword = searchText.value.trim().toLowerCase();
  if (!keyword) return true;
  return [item.request, item.requestDes, item.matchMethod, item.responseText]
    .some((v) => String(v ?? '').toLowerCase().includes(keyword));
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
});

function onGroupAdd() {
  const list = ajaxDataList.value;
  ajaxDataList.value = [...list, {
    summaryText: 'Group Name (Editable)',
    collapseActiveKeys: [],
    headerClass: COLOR_MAP[list.length % 9],
    interfaceList: [{ ...defaultInterface() }],
  }];
  persist();
}
function onGroupDelete(index: number) {
  // 删除该组所有规则的持久化 body
  for (const item of ajaxDataList.value[index]?.interfaceList ?? []) {
    void removeByRuleKey(item.key).catch(() => {});
    if (item.binaryKey) void removeEntry(item.binaryKey as string).catch(() => {});
  }
  ajaxDataList.value = ajaxDataList.value.filter((_, i) => i !== index);
  persist();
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
  const key = String(Date.now());
  ajaxDataList.value[index].collapseActiveKeys.push(key);
  ajaxDataList.value[index].interfaceList.push({ ...defaultInterface(), key });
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
  if (added === 0) window.alert(t('allDuplicated'));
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
    window.alert(t('allDuplicated'));
    return;
  }
  group.interfaceList = [...(group.interfaceList ?? []), ...fresh];
  group.collapseActiveKeys = [...group.collapseActiveKeys, ...fresh.map((v) => v.key)];
  persist();
}
function groupDropdownItems(index: number) {
  return [
    { label: t('enableAll'), key: 'enableAll' },
    { label: t('disableAll'), key: 'disableAll' },
    { type: 'divider', key: 'd1' },
    { label: t('moveTop'), key: 'top', disabled: index === 0 },
    { label: t('moveBottom'), key: 'bottom', disabled: index === ajaxDataList.value.length - 1 },
    { label: t('deleteGroup'), key: 'delete' },
  ];
}
function onGroupSelect(index: number, key: string) {
  if (key === 'delete') onGroupDelete(index);
  else if (key === 'enableAll' || key === 'disableAll') onGroupOpenChange(index, key === 'enableAll');
  else if (key === 'top' || key === 'bottom') onGroupMove(index, key);
}
function interfaceDropdownItems(index: number, i: number) {
  const len = ajaxDataList.value[index].interfaceList.length;
  return [
    { label: t('editData'), key: 'edit' },
    { label: t('moveTop'), key: 'top', disabled: i === 0 },
    { label: t('moveBottom'), key: 'bottom', disabled: i === len - 1 },
  ];
}
function onInterfaceSelect(groupIndex: number, interfaceIndex: number, key: string) {
  if (key === 'edit') openEdit(groupIndex, interfaceIndex, ajaxDataList.value[groupIndex].interfaceList[interfaceIndex]);
  else onInterfaceMove(groupIndex, interfaceIndex, key as 'top' | 'bottom');
}
function addDropdownItems() {
  return [
    { label: t('addGroup'), key: 'newGroup' },
    { type: 'divider', key: 'd0' },
    { label: t('import'), key: 'import' },
    { label: t('importHar'), key: 'importHar' },
    { type: 'divider', key: 'd1' },
    { label: t('importSettings'), key: 'importSettings' },
    { label: t('exportSettings'), key: 'exportSettings' },
    { type: 'divider', key: 'd2' },
    { label: t('export'), key: 'export', disabled: ajaxDataList.value.length < 1 },
  ];
}
function onLocaleChange(next: Locale) { setLocale(next); }
function onAddSelect(key: string) {
  if (key === 'newGroup') onGroupAdd();
  else if (key === 'import') importModalRef.value?.open();
  else if (key === 'importHar') harModalRef.value?.open();
  else if (key === 'importSettings') settingsFileRef.value?.click();
  else if (key === 'exportSettings') void exportSettings();
  else exportJSON(`AjaxInterceptorData_${JSON.stringify(new Date())}`, ajaxDataList.value);
}

/** 导出设置：只含偏好，不含规则数据 */
async function exportSettings(): Promise<void> {
  const payload = buildSettingsFile(await collectSettings());
  exportJSON(`AjaxInterceptorSettings_${JSON.stringify(new Date()).replace(/[:"]/g, '-')}`, payload);
}

/** 导入设置：应用后把界面上的开关 / 语言 / 皮肤同步刷新，避免「导入了但界面没变」 */
async function onSettingsFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const { settings, ignored } = parseSettingsFile(JSON.parse(await file.text()));
    if (!Object.keys(settings).length) {
      window.alert(t('settingsNothingToApply'));
      return;
    }
    await applySettings(settings);
    const state = await getState(['ajaxToolsSwitchOn', 'ajaxToolsSwitchOnNot200', 'ajaxToolsTopLevelOnly', 'ajaxToolsSkin']);
    ajaxToolsSwitchOn.value = state.ajaxToolsSwitchOn;
    ajaxToolsSwitchOnNot200.value = state.ajaxToolsSwitchOnNot200;
    ajaxToolsTopLevelOnly.value = state.ajaxToolsTopLevelOnly;
    await initSkin();
    if (settings.locale) setLocale(settings.locale);
    window.alert(ignored.length ? `${t('settingsImported')}\n${t('settingsIgnored')}: ${ignored.join(', ')}` : t('settingsImported'));
  } catch {
    window.alert(t('settingsImportFailed'));
  }
}

function collapseAll(index: number) {
  const group = ajaxDataList.value[index];
  const fold = group.collapseActiveKeys.length < 1;
  onCollapseChange(index, fold ? group.interfaceList.map(v => v.key) : []);
}
function isGroupOpen(group: AjaxDataListObject): boolean {
  return !!group.interfaceList.find(v => v.open);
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
  if (kind === 'sse') {
    return item.sseKeepOpen
      ? 'SSE 规则（发完后保持长连接）— 点击切换为发完即结束'
      : 'SSE 规则（发完即结束，默认）— 点击切换为保持长连接';
  }
  if (kind === 'ws') return 'WebSocket 规则（帧 mock，连接保持到页面 close）— 点击编辑';
  if (kind === 'binary') return '响应体为本地二进制文件（内容不在列表里展示）— 点击替换文件';
  return '普通 HTTP 规则';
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
  binaryMeta[key] = '读取中…';
  try {
    const entry = await getEntry('blob', key);
    const blob = entry?.blob as Blob | undefined;
    if (!blob) {
      binaryMeta[key] = '文件已失效，请重新选择';
      return;
    }
    const name = (blob as File).name || '未命名文件';
    binaryMeta[key] = [name, formatBytes(blob.size), entry?.mime || blob.type].filter(Boolean).join(' · ');
  } catch {
    binaryMeta[key] = '文件信息读取失败';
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
      <div class="ajax-tools-action-primary">
        <span class="ajax-tools-action-brand">
          <span class="brand-dot" :class="{ 'is-off': !ajaxToolsSwitchOn }"></span>{{ t('brand') }}
        </span>
        <n-select size="tiny" :value="locale" :options="[{label:'EN',value:'en'},{label:'中文',value:'zh'}]"
          style="width:72px;" @update:value="(v:Locale) => onLocaleChange(v)" />
        <n-dropdown trigger="click" :options="addDropdownItems()" @select="onAddSelect">
          <n-button size="small" type="primary">＋ {{ t('addGroup') }} ▾</n-button>
        </n-dropdown>
      </div>
      <div class="ajax-tools-action-settings">
        <n-input v-model:value="searchText" size="small" class="ajax-tools-search" :placeholder="t('searchRules')" clearable />
        <span class="ajax-tools-action-sep"></span>
        <n-checkbox v-model:checked="ajaxToolsTopLevelOnly" @update:checked="(v:boolean) => setState({ ajaxToolsTopLevelOnly: v })">
          <span :title="t('topLevelOnlyTip')">{{ t('topLevelOnly') }}</span>
        </n-checkbox>
        <n-checkbox v-model:checked="ajaxToolsSwitchOnNot200" @update:checked="(v:boolean) => setState({ ajaxToolsSwitchOnNot200: v })">
          <span :title="t('non200Tip')">{{ t('non200') }}</span>
        </n-checkbox>
        <n-switch v-model:value="ajaxToolsSwitchOn" :checked-children="t('turnOn')" :un-checked-children="t('turnOff')"
          @update:value="(v:boolean) => setState({ ajaxToolsSwitchOn: v })" />
        <i v-if="!inIframe" class="c-iconfont c-icon-zoomout" title="Picture in picture"
          style="margin-left:auto;cursor:pointer;" @click="popupWindow(assetUrl('main.html'))" />
      </div>
    </nav>

    <main class="ajax-tools-iframe-body" :style="{ opacity: ajaxToolsSwitchOn ? undefined : 0.5 }">
      <div v-for="(group, index) in ajaxDataList" :key="index" class="ajax-tools-group">
        <div class="ajax-tools-iframe-body-header" :class="group.headerClass">
          <n-button size="small" quaternary circle class="ajax-tools-collapse-btn"
            :title="group.collapseActiveKeys.length < 1 ? t('expandAll') : t('collapseAll')"
            @click="collapseAll(index)">›</n-button>
          <n-input v-model:value="group.summaryText" size="small" class="ajax-tools-iframe-body-header-input"
            :placeholder="t('groupName')" @update:value="(v:string) => onGroupSummaryTextChange(index, v)" />
          <n-input size="small" class="ajax-tools-group-filter" :value="group.pageUrlFilter ?? ''"
            :placeholder="t('pageFilterPlaceholder')" :title="t('pageFilterTip')"
            :status="group.pageUrlFilter && !isValidRegex(group.pageUrlFilter) ? 'error' : undefined"
            @update:value="(v:string) => onGroupPageFilterChange(index, v)" />
          <span class="ajax-tools-group-count" :title="`${group.interfaceList.length} ${t('rulesUnit')}`">
            {{ group.interfaceList.length }} {{ t('rulesUnit') }}
          </span>
          <n-switch size="small" :value="isGroupOpen(group)"
            @update:value="(v:boolean) => onGroupOpenChange(index, v)" />
          <n-dropdown trigger="click" :options="groupDropdownItems(index)" @select="(k:string) => onGroupSelect(index, k)">
            <n-button size="small" quaternary circle :title="t('more')">⋯</n-button>
          </n-dropdown>
        </div>

        <n-collapse :key="index" :expanded-names="group.collapseActiveKeys"
          @update:expanded-names="(names:string[]) => onCollapseChange(index, names)">
          <template v-for="(item, i) in group.interfaceList" :key="item.key">
          <n-collapse-item v-if="matchesSearch(item)" :name="item.key">
            <template #header>
              <div class="ajax-tools-rule-header" @click.stop>
                <div class="ajax-tools-rule-row1">
                  <n-select size="small" style="width:90px;" :value="item.matchType"
                    :options="[{label:t('normal'),value:'normal'},{label:t('regex'),value:'regex'}]"
                    @update:value="(v:string) => onRuleFieldChange(item.key, index, i, 'matchType', v)" />
                  <n-select size="small" style="width:92px;" :value="item.matchMethod"
                    :class="['ajax-tools-method', `method-${(item.matchMethod || 'any').toLowerCase()}`]"
                    :options="[{label:t('anyMethod'),value:''}, ...HTTP_METHOD_MAP.map(m => ({label:m,value:m}))]"
                    @update:value="(v:string) => onRuleFieldChange(item.key, index, i, 'matchMethod', v)" />
                  <n-input size="small" class="ajax-tools-rule-url" :value="item.request"
                    :placeholder="t('matchingUrl')"
                    @update:value="(v:string) => onRuleFieldChange(item.key, index, i, 'request', v)" />
                </div>
                <div class="ajax-tools-rule-row2">
                  <n-input size="small" class="ajax-tools-rule-page-filter" :value="item.pageUrlFilter ?? ''"
                    :placeholder="t('pageFilterPlaceholder')" :title="t('pageFilterTip')"
                    :status="item.pageUrlFilter && !isValidRegex(item.pageUrlFilter) ? 'error' : undefined"
                    @update:value="(v:string) => onRuleFieldChange(item.key, index, i, 'pageUrlFilter', v)" />
                  <n-input size="small" class="ajax-tools-iframe-request-des-input" :value="item.requestDes"
                    :placeholder="t('remark')"
                    @update:value="(v:string) => onRuleFieldChange(item.key, index, i, 'requestDes', v)" />
                </div>
              </div>
            </template>
            <template #header-extra>
              <div style="display:flex;align-items:center;gap:4px;" @click.stop>
                <button v-if="ruleKind(item) !== 'http'" type="button"
                  class="ajax-tools-rule-kind" :class="`kind-${ruleKind(item)}`"
                  :title="ruleKindTitle(item)"
                  @click="onRuleKindClick(index, i, item)">
                  {{ RULE_KIND_LABEL[ruleKind(item)] }}{{ ruleKind(item) === 'sse' ? (item.sseKeepOpen ? ' · 长连接' : ' · 发完结束') : '' }}
                </button>
                <n-switch size="small" :value="item.open"
                  @update:value="(v:boolean) => onRuleFieldChange(item.key, index, i, 'open', v)" />
                <n-button size="small" circle :title="t('deleteInterface')" class="ajax-tools-rule-delete"
                  @click="onInterfaceListDelete(index, item.key)">−</n-button>
                <n-dropdown trigger="click" :options="interfaceDropdownItems(index, i)"
                  @select="(k:string) => onInterfaceSelect(index, i, k)">
                  <n-button size="small" quaternary circle :title="t('more')">⋯</n-button>
                </n-dropdown>
              </div>
            </template>
            <div style="position:relative;">
              <!-- 二进制规则的响应体在 IDB 里，textarea 展示不出来（之前是一块空框，像“忘了填”） -->
              <div v-if="ruleKind(item) === 'binary'" class="ajax-tools-binary-card">
                <span class="ajax-tools-binary-icon">🗂</span>
                <div class="ajax-tools-binary-meta">
                  <div class="ajax-tools-binary-title">响应体：本地二进制文件</div>
                  <div class="ajax-tools-binary-sub">{{ binaryMeta[item.binaryKey as string] ?? '本地文件' }}</div>
                </div>
                <n-button size="tiny" @click="openEdit(index, i, item)">替换文件</n-button>
              </div>
              <template v-else>
                <CodeEditor :model-value="item.responseText" :language="item.language === 'json' ? 'json' : 'text'"
                  :height="112" :placeholder="t('responsePlaceholder')"
                  :formatable="item.language === 'json'"
                  @update:model-value="(v:string) => onRuleFieldChangeRaw(item.key, index, i, 'responseText', v)"
                  @format="onRuleResponseFormat(item.key, index, i)" />
                <span class="ajax-tools-textarea-edit" title="Edit" @click="openEdit(index, i, item)">✎</span>
              </template>
            </div>
          </n-collapse-item>
          </template>
        </n-collapse>

        <div class="ajax-tools-iframe-body-footer">
          <button type="button" class="ajax-tools-add-rule" @click="onInterfaceListAdd(index)">
            ＋ {{ t('addInterface') }}
          </button>
        </div>
      </div>

      <n-empty v-if="ajaxDataList.length < 1" :description="t('emptyTitle')">
        <template #extra>
          <div class="ajax-tools-empty-hint">
            {{ t('emptyCreate') }} <n-button size="small" type="primary" @click="onGroupAdd">{{ t('addGroup') }}</n-button><br/>
            {{ t('emptyOrImport') }} <strong>.json</strong> <n-button size="small" @click="importModalRef?.open()">{{ t('import') }}</n-button><br/>
            {{ t('emptyOrDevtools') }}
          </div>
        </template>
      </n-empty>
    </main>

    <footer class="ajax-tools-iframe-footer">
      Copyright © 2022-{{ new Date().getFullYear() }}
      <a href="https://github.com/PengChen96/ajax-tools" target="_blank" rel="noreferrer" style="color:#666;">&nbsp;Ajax Interceptor Tools&nbsp;</a>
      ( 🌟 if helpful, star on
      <a href="https://github.com/PengChen96/ajax-tools" target="_blank" rel="noreferrer" style="margin:0 4px;">GitHub</a>
      )
    </footer>

    <ModifyDataModal ref="modifyModalRef" @save="onInterfaceListSave" />
    <ImportJsonModal ref="importModalRef" @imported="onImported" />
    <ImportHarModal ref="harModalRef" :groups="ajaxDataList" @imported="onImported" @imported-into="onImportedInto" />
    <input ref="settingsFileRef" class="at-settings-file" type="file" accept="application/json,.json" style="display:none;" @change="onSettingsFileChange" />
  </div>
  </n-config-provider>
</template>
