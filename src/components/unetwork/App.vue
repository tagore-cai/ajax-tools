<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, onMounted, h, reactive } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import type { NetworkRecord } from './types';
import type { AjaxDataListObject, UpdatePageMessage } from '../../types';
import type { HttpCapture, WsGroup } from './useCapture';
import type { NetObservedRecord } from '../../utils/captureTypes';
import { defaultInterface } from '../../utils/constants';
import { getState, setState } from '../../utils/storage';
import { prettyJsonIfValid } from '../../utils/jsonText';
import { languageOfMime } from '../../utils/har';
import RequestDrawer from './RequestDrawer.vue';
import { t, initLocale } from '../../utils/i18n';
import NetworkCharts from './NetworkCharts.vue';
import AppIcon from '../AppIcon.vue';
import { useCapture } from './useCapture';
import { persistBody } from '../../utils/responseCache';
import { strToRegExp } from '../../utils/match';
import { themeOverrides } from '../../utils/theme';
import { initSkin, isDark } from '../../utils/skin';
import { darkTheme } from 'naive-ui';

const { wsFrames, sseEvents, httpCaptures, netRecords, capabilities, wsGroups, sseGroups, connected, findHttpBody, clearAll: clearCapture, setCapture } = useCapture();
/** 默认展开第一个连接组；新连接自动展开 */
const expandedWs = ref<string[]>([]);
const expandedSse = ref<string[]>([]);
watch(wsGroups, (groups) => {
  if (groups.length && !expandedWs.value.length) expandedWs.value = [groups[0]!.id];
}, { immediate: true });
watch(sseGroups, (groups) => {
  if (groups.length && !expandedSse.value.length) expandedSse.value = [groups[0]!.id];
}, { immediate: true });

/** 过滤后的 WS/SSE 分组（域名/文本/类型过滤；status 过滤对 WS/SSE 无意义） */
const filteredWsGroups = computed(() => {
  if (filterType.value && filterType.value !== 'websocket') return [];
  return wsGroups.value
    .filter(g => matchesUrlAndDomain(g.url))
    .map(g => ({ ...g, frames: g.frames.filter(f => matchesUrlAndDomain(f.url)) }))
    .filter(g => g.frames.length || (filterKey.value === '' && !filterDomain.value));
});
const filteredSseGroups = computed(() => {
  if (filterType.value && filterType.value !== 'sse') return [];
  return sseGroups.value
    .filter(g => matchesUrlAndDomain(g.url))
    .map(g => ({ ...g, events: g.events.filter(e => matchesUrlAndDomain(e.url)) }))
    .filter(g => g.events.length || (filterKey.value === '' && !filterDomain.value));
});
/** 顶部「帧数」按分组里实际展示的帧数算，避免把 open/error 控制事件也计进去 */
const sseEventCount = computed(() => filteredSseGroups.value.reduce((sum, g) => sum + g.events.length, 0));

type Row = NetworkRecord & {
  key: string;
  index: number;
  /** 行的来源：devtools 元数据最全；webRequest 提供计时与请求头；页面捕获提供 body */
  source: 'devtools' | 'webrequest' | 'capture';
  /** 完成时刻，两源合并时用来判断「是不是同一次请求」 */
  at: number;
};

/** 主视图 tab：默认 HTTP（第一个 pane） */
const activeView = ref('http');
const recording = ref(false);
/** devtools 记录（onRequestFinished 推入）与页面捕获合并后的列表 */
const devtoolsRows = ref<Row[]>([]);
/** devtools 预取的响应体：异步到达，放 reactive Map 里才能让合并结果重算 */
const prefetchedBodies = reactive(new Map<string, string>());
const filterKey = ref('');
const filterDomain = ref<string | null>(null);
const filterType = ref<string | null>(null); // 默认全部类型，不过滤
const filterStatus = ref<string | null>(null);
const drawerOpen = ref(false);
const currRecord = ref<NetworkRecord | null>(null);
let seq = 0;

/** 网络元数据来源：auto=devtools>webRequest>捕获；capture=主动关掉 webRequest 观察 */
const metaSource = ref<'auto' | 'capture'>('auto');
/** 多源合并时间窗（ms），设置里可选，默认 1.5s */
const mergeWindow = ref(1500);
const mergeWindowOptions = [
  { label: '0.5s', value: 500 },
  { label: '1.5s', value: 1500 },
  { label: '3s', value: 3000 },
];

const hasFilters = computed(() => Boolean(
  filterKey.value.trim() || filterDomain.value || filterType.value || filterStatus.value,
));

function clearFilters(): void {
  filterKey.value = '';
  filterDomain.value = null;
  filterType.value = null;
  filterStatus.value = null;
}

function onMetaSourceChange(value: 'auto' | 'capture'): void {
  metaSource.value = value;
  void setState({ unetworkMetaSource: value });
}
function onMergeWindowChange(value: number): void {
  mergeWindow.value = value;
  void setState({ unetworkMergeWindow: value });
}

function queryPairsOf(url: string): { name: string; value: string }[] {
  const index = url.indexOf('?');
  if (index < 0) return [];
  const query = url.slice(index + 1).split('#')[0] ?? '';
  return query.split('&').filter(Boolean).map((pair) => {
    const eq = pair.indexOf('=');
    const rawName = eq < 0 ? pair : pair.slice(0, eq);
    const rawValue = eq < 0 ? '' : pair.slice(eq + 1);
    try { return { name: decodeURIComponent(rawName), value: decodeURIComponent(rawValue) }; }
    catch { return { name: rawName, value: rawValue }; }
  });
}

/** 把页面捕获事件适配成和 devtools 记录同构的行 */
function captureToRow(capture: HttpCapture): Row {
  return {
    key: `cap:${capture.timestamp}:${capture.method}:${capture.url}`,
    index: 0,
    source: 'capture',
    at: capture.timestamp,
    request: {
      url: capture.url,
      method: capture.method,
      headers: [],
      queryString: queryPairsOf(capture.url),
    },
    response: {
      status: capture.status || 200,
      headers: capture.mime ? [{ name: 'content-type', value: capture.mime }] : [],
    },
    _resourceType: capture.transport || 'fetch',
    cachedContent: capture.body,
  };
}

const captureRows = computed<Row[]>(() => httpCaptures.value.map((capture) => captureToRow(capture)));

/** webRequest 记录 → 行（面板不在 DevTools 时，元数据就靠它） */
function netToRow(record: NetObservedRecord): Row | null {
  const responseHeaders = record.responseHeaders ?? [];
  // SSE 归 SSE 分组，不进 HTTP 表格（与 devtools 侧的 content-type 过滤口径一致）
  const contentType = responseHeaders.find(([name]) => name === 'content-type')?.[1] ?? '';
  if (contentType.toLowerCase().includes('text/event-stream')) return null;
  // 失败且没有状态码的请求：devtools 也不列，避免表格里出现 status 0 的行
  if (record.error && !record.status) return null;

  const requestHeaders = record.requestHeaders ?? [];
  return {
    key: `net:${record.requestId}`,
    index: 0,
    source: 'webrequest',
    at: record.endAt ?? record.startAt,
    request: {
      url: record.url,
      method: record.method,
      headers: requestHeaders.map(([name, value]) => ({ name, value })),
      queryString: queryPairsOf(record.url),
      postData: record.requestBody
        ? { mimeType: record.requestBodyMime, text: record.requestBody }
        : undefined,
    },
    response: {
      status: record.status ?? 0,
      headers: responseHeaders.map(([name, value]) => ({ name, value })),
    },
    // webRequest 只知道是 xmlhttprequest；与捕获行合并后会替换成 fetch / xhr
    _resourceType: 'fetch/xhr',
    time: record.endAt ? Math.max(0, record.endAt - record.startAt) : undefined,
    serverIPAddress: record.ip,
  };
}

const netRows = computed<Row[]>(() => netRecords.value
  .map((record) => netToRow(record))
  .filter((row): row is Row => row !== null));

/** 两行是否可能是同一次请求：URL + method + 时间窗 */
function sameRequest(a: Row, b: Row): boolean {
  return a.request.url === b.request.url
    && (a.request.method || 'GET').toUpperCase() === (b.request.method || 'GET').toUpperCase()
    && Math.abs(a.at - b.at) <= mergeWindow.value;
}

/**
 * 合并三个来源：
 *   devtools 记录（元数据最全，含计时）> webRequest（计时 + 请求头 + 状态码）> 页面捕获（body / 帧）。
 * 高优先级先入表，后面的只补它没有的请求或字段；每次合并一对一，避免同一 URL 连发两次被并成一行。
 */
const uNetwork = computed<Row[]>(() => {
  const rows: Row[] = [];
  const matchedByNet = new Set<string>();
  const matchedByCapture = new Set<string>();

  // 1) devtools 行（body 取预取缓存）
  for (const row of devtoolsRows.value) {
    const body = prefetchedBodies.get(row.key);
    rows.push(body === undefined ? { ...row } : { ...row, cachedContent: body });
  }

  // 2) webRequest 行：补 devtools 没有的请求；命中则只补空字段
  for (const net of netRows.value) {
    const hit = findMergeTarget(rows, net, matchedByNet, (row) => row.source === 'devtools');
    if (!hit) { rows.push(net); continue; }
    matchedByNet.add(hit.key);
    if (!hit.time && net.time) hit.time = net.time;
    if (!hit.serverIPAddress && net.serverIPAddress) hit.serverIPAddress = net.serverIPAddress;
    if (!hit.request.headers?.length && net.request.headers?.length) hit.request.headers = net.request.headers;
    if (!hit.request.postData && net.request.postData) hit.request.postData = net.request.postData;
    if (!hit.response.status && net.response.status) hit.response.status = net.response.status;
    if (!hit.response.headers?.length && net.response.headers?.length) hit.response.headers = net.response.headers;
  }

  // 3) 捕获行：补 body 与 fetch/xhr 类型；没有对应身份的请求自己成行
  for (const capture of captureRows.value) {
    const hit = findMergeTarget(rows, capture, matchedByCapture, () => true);
    if (!hit) { rows.push(capture); continue; }
    matchedByCapture.add(hit.key);
    if (!hit.cachedContent && capture.cachedContent) hit.cachedContent = capture.cachedContent;
    if (hit._resourceType === 'fetch/xhr' && capture._resourceType) hit._resourceType = capture._resourceType;
  }

  return rows.sort((a, b) => a.at - b.at).map((row, i) => ({ ...row, index: i + 1 }));
});

/** 在已入表的行里找「同一次请求」，取时间最接近且没被同源消费过的那条 */
function findMergeTarget(
  rows: Row[],
  incoming: Row,
  consumed: Set<string>,
  accept: (row: Row) => boolean,
): Row | undefined {
  let best: Row | undefined;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (consumed.has(row.key) || !accept(row) || !sameRequest(row, incoming)) continue;
    const delta = Math.abs(row.at - incoming.at);
    if (delta >= bestDelta) continue;
    best = row;
    bestDelta = delta;
  }
  return best;
}

function onRequestFinished(raw: unknown) {
  const request = raw as NetworkRecord;
  if (!['fetch', 'xhr'].includes(request._resourceType || '')) return;
  // SSE 的拦截/事件内容全由 pageScript 负责；devtools 这里只做显示归类：
  // 靠响应头识别 SSE 请求，不塞进 HTTP 列表（避免和 SSE tab 重复），不尝试拿 body
  const ct = request.response?.headers?.find(h => h.name.toLowerCase() === 'content-type')?.value || '';
  if (ct.toLowerCase().includes('text/event-stream')) return;
  const row: Row = { ...request, key: String(++seq), index: seq, source: 'devtools', at: Date.now() };
  devtoolsRows.value.push(row);
  // 立即预取响应体：DevTools 只短暂保留 body，等点开抽屉时再 getContent 往往已为空
  request.getContent?.((content: string) => {
    prefetchedBodies.set(row.key, content ?? '');
  });
}

// WXT 将 devtools network 请求标注为 DOM Request，实际是 chrome.devtools.network.Request
const devtoolsNetwork = browser.devtools?.network as unknown as {
  onRequestFinished: {
    addListener: (cb: (r: unknown) => void) => void;
    removeListener: (cb: (r: unknown) => void) => void;
  };
} | undefined;

/** 当前环境实际可用的数据源（优雅降级的表现层：谁有数据就用谁，缺什么要能说清楚） */
/** 设置里关掉 webRequest 观察后，它就不再是活跃数据源（能力还在，只是不用） */
const webRequestActive = computed(() => capabilities.value.webRequest && metaSource.value !== 'capture');
const dataSources = computed<string[]>(() => {
  const list: string[] = [];
  if (devtoolsNetwork) list.push(t('capDevtools'));
  if (webRequestActive.value) list.push(t('capWebRequest'));
  if (capabilities.value.capture) list.push(t('capCapture'));
  return list;
});
const sourceLabel = computed(() => dataSources.value.join(' + ') || t('capNone'));
/** 缺了哪些源，以及缺了会少什么 */
const missingSources = computed<string[]>(() => {
  const list: string[] = [];
  if (!capabilities.value.webRequest) list.push(t('capMissingWebRequest'));
  else if (metaSource.value === 'capture') list.push(t('capDisabledBySetting'));
  if (!capabilities.value.capture) list.push(t('capMissingCapture'));
  return list;
});
const sourceTip = computed(() => [`${t('dataSource')}: ${sourceLabel.value}`, ...missingSources.value].join('\n'));

/** 监听器挂载状态：保证 add/remove 幂等，避免重复注册导致关不掉 */
let listenerAttached = false;
function attachListener() {
  if (listenerAttached || !devtoolsNetwork) return;
  devtoolsNetwork.onRequestFinished.addListener(onRequestFinished);
  listenerAttached = true;
}
function detachListener() {
  if (!listenerAttached || !devtoolsNetwork) return;
  devtoolsNetwork.onRequestFinished.removeListener(onRequestFinished);
  listenerAttached = false;
}

onMounted(() => {
  void initLocale();
  void initSkin();
  void getState(['unetworkMetaSource', 'unetworkMergeWindow']).then((state) => {
    metaSource.value = state.unetworkMetaSource === 'capture' ? 'capture' : 'auto';
    mergeWindow.value = Number(state.unetworkMergeWindow) || 1500;
  });
  // 多个面板同时开着时保持一致
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes.unetworkMetaSource) metaSource.value = changes.unetworkMetaSource.newValue === 'capture' ? 'capture' : 'auto';
    if (changes.unetworkMergeWindow) mergeWindow.value = Number(changes.unetworkMergeWindow.newValue) || 1500;
  });
  // 面板打开默认暂停录制，等用户点录制按钮再 attachListener + setCapture
});
onBeforeUnmount(() => {
  detachListener();
  if (sidePanelTimer) clearTimeout(sidePanelTimer);
});

/** 从 URL 提取域名 */
function hostOf(url: string): string {
  try { return new URL(url, location.href).hostname; } catch { return ''; }
}
/** 状态码归类：2xx/3xx/4xx/5xx */
function statusClass(status: string | number): string {
  const n = Number(status);
  return n >= 500 ? '5xx' : n >= 400 ? '4xx' : n >= 300 ? '3xx' : n >= 200 ? '2xx' : 'other';
}
/** 通用 URL/域名过滤（对 HTTP/WS/SSE 都适用） */
function matchesUrlAndDomain(url: string): boolean {
  if (filterKey.value && !url.match(strToRegExp(filterKey.value))) return false;
  if (filterDomain.value && hostOf(url) !== filterDomain.value) return false;
  return true;
}
const filteredRows = () => uNetwork.value.filter(v => {
  if (!matchesUrlAndDomain(v.request.url)) return false;
  if (filterStatus.value && filterStatus.value !== statusClass(v.response.status)) return false;
  if (!filterType.value) return true;
  const type = (v._resourceType || '').toLowerCase();
  // webRequest 行只知道是 xmlhttprequest，按 fetch / xhr 过滤时都应命中
  if (type === 'fetch/xhr' && (filterType.value === 'fetch' || filterType.value === 'xhr')) return true;
  return filterType.value === type;
});

/** 域名选项（从所有来源汇总） */
const domainOptions = computed(() => {
  const set = new Set<string>();
  uNetwork.value.forEach(v => { const h = hostOf(v.request.url); if (h) set.add(h); });
  wsFrames.value.forEach(v => { const h = hostOf(v.url); if (h) set.add(h); });
  sseEvents.value.forEach(v => { const h = hostOf(v.url); if (h) set.add(h); });
  return [...set].sort().map(h => ({ label: h, value: h }));
});
const typeOptions = [
  { label: 'XHR', value: 'xhr' },
  { label: 'Fetch', value: 'fetch' },
  { label: 'WebSocket', value: 'websocket' },
  { label: 'SSE', value: 'sse' },
];
const statusOptions = computed(() => [
  { label: t('status2xx'), value: '2xx' },
  { label: t('status3xx'), value: '3xx' },
  { label: t('status4xx'), value: '4xx' },
  { label: t('status5xx'), value: '5xx' },
]);

/** 表格列依赖 t()，用 computed 才能在切换语言后立即更新 */
const columns = computed<DataTableColumns<Row>>(() => [
  // 批量添加用：勾选多行后一次性生成规则
  { type: 'selection' },
  { title: '#', key: 'index', width: 56, align: 'center' },
  {
    title: t('colName'), key: 'name', minWidth: 280, ellipsis: true,
    render: (row) => h('span', {
      class: 'un-name-cell',
      title: row.request.url,
      'data-testid': 'open-drawer',
      onClick: () => openDrawer(row),
    }, [
      h('span', { class: 'un-name' }, nameOf(row.request.url)),
      h('span', { class: 'un-name-host' }, hostOf(row.request.url)),
    ]),
  },
  {
    title: t('colMethod'), key: 'method', width: 82, align: 'center',
    render: (row) => h('span', { class: `un-method un-method-${String(row.request.method || '').toLowerCase()}` }, row.request.method),
  },
  {
    title: t('colStatus'), key: 'status', width: 84, align: 'center',
    render: (row) => h('span', { class: `un-status un-status-${statusClass(row.response.status)}` }, String(row.response.status)),
  },
  { title: t('colType'), key: 'type', width: 86, align: 'center', render: (row) => row._resourceType || '' },
  {
    title: t('colAction'), key: 'action', width: 72, align: 'center',
    render: (row) => h('span', {
      class: 'ajax-tools-devtools-text-btn un-add-btn',
      title: t('addToIntercept'),
      'data-testid': 'add-rule',
      onClick: () => onAddInterceptorClick(row),
    }, [h(AppIcon, { name: 'plus', size: 14 })]),
  },
]);

function nameOf(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last ? `/${last}` : u.hostname;
  } catch {
    return url;
  }
}

function openDrawer(record: NetworkRecord) {
  currRecord.value = record;
  drawerOpen.value = true;
}
function toggleRecording() {
  recording.value = !recording.value;
  if (recording.value) attachListener();
  else detachListener();
  // HTTP 与 SSE/WS 捕获一起暂停/继续（SSE/WS 经 port → background → content → pageScript）
  setCapture(recording.value);
}
function clearRows() {
  // uNetwork 是 devtools 行 + 捕获行的合并结果，清空要清两个来源
  devtoolsRows.value = [];
  prefetchedBodies.clear();
}

/* ---------------- 批量添加 ---------------- */
const batchKeys = ref<string[]>([]);
const batchOpen = ref(false);
const batchTarget = ref(-1);
const batchNewName = ref('');
const batchGroups = ref<{ label: string; value: number }[]>([]);

/** 从一条记录里取出造规则需要的全部信息（body / mime / 匹配串），单条与批量共用 */
function rulePartsOf(record: NetworkRecord) {
  const requestUrl = record.request.url.split('?')[0];
  const matchUrl = requestUrl.match('(?<=//.*/).+')?.[0] || '';
  let hostname = '';
  try { hostname = new URL(record.request.url).hostname; } catch { /* noop */ }
  let isBase64 = false;
  let mime = '';
  let body = '';
  if (typeof record.cachedContent === 'string') {
    body = record.cachedContent;
  } else {
    const captured = findHttpBody(record.request.url);
    if (captured) { body = captured.body; isBase64 = captured.isBase64; mime = captured.mime; }
  }
  return { matchUrl, hostname, body, isBase64, mime };
}

async function openBatchPicker(): Promise<void> {
  if (!batchKeys.value.length) return;
  const state = await getState(['ajaxDataList']);
  batchGroups.value = (state.ajaxDataList ?? []).map((g, i) => ({ label: g.summaryText || `#${i + 1}`, value: i }));
  batchTarget.value = batchGroups.value.length ? batchGroups.value[0]!.value : -1;
  batchNewName.value = `${t('batchAdd')} ${new Date().toLocaleString()}`;
  batchOpen.value = true;
}

/** 确认批量添加：选中行 → 规则，追加到指定分组或新建分组 */
async function confirmBatchAdd(): Promise<void> {
  const rows = filteredRows().filter((r) => batchKeys.value.includes(r.key));
  batchOpen.value = false;
  if (!rows.length) return;
  const rules = rows.map((record, index) => {
    const parts = rulePartsOf(record);
    return {
      ...defaultInterface(),
      key: `batch-${Date.now()}-${index}`,
      request: parts.matchUrl || record.request.url,
      requestDes: `${record.request.method} ${parts.matchUrl}`.slice(0, 120),
      // 与单条添加一致：合法 JSON 美化后再存
      responseText: prettyJsonIfValid(parts.body),
      language: languageOfMime(parts.mime),
    };
  });
  const state = await getState(['ajaxDataList']);
  const list: AjaxDataListObject[] = state.ajaxDataList ?? [];
  const target = batchTarget.value;
  if (target >= 0 && list[target]) {
    list[target].collapsed = false;
    list[target].interfaceList = [...(list[target].interfaceList ?? []), ...rules];
    list[target].collapseActiveKeys = [...list[target].collapseActiveKeys, ...rules.map((v) => v.key)];
  } else {
    list.push({
      summaryText: batchNewName.value.trim() || t('batchAdd'),
      collapseActiveKeys: rules.map((v) => v.key),
      headerClass: 'ajax-tools-color-blue',
      interfaceList: rules,
    });
  }
  await setState({ ajaxDataList: list });
  batchKeys.value = [];
  setSidePanelTip(t('batchAdded'));
  void applySidePanel(true, false);
}

/* ---------------- 单条添加 ---------------- */

/** 待添加的规则内容 + 目标分组选择（用弹窗替代 window.prompt 的数字输入） */
interface PendingRule {
  request: string;
  responseText: string;
  hostname: string;
  isBase64: boolean;
  mime: string;
  streamKind?: 'ws' | 'sse';
}

const pendingRule = ref<PendingRule | null>(null);
const pickGroupOpen = ref(false);
const pickGroupTarget = ref(0);
const pickGroupOptions = ref<{ label: string; value: number }[]>([]);

function onAddInterceptorClick(record: NetworkRecord) {
  const requestUrl = record.request.url.split('?')[0];
  const matchUrl = requestUrl.match('(?<=//.*/).+')?.[0] || '';
  let hostname = '';
  try { hostname = new URL(record.request.url).hostname; } catch { /* noop */ }
  let isBase64 = false;
  let mime = '';
  // body 优先级：预取缓存 > 页面侧捕获 > getContent
  const captured = findHttpBody(record.request.url);
  let body = '';
  if (typeof record.cachedContent === 'string') {
    body = record.cachedContent;
  } else if (captured) {
    body = captured.body;
    isBase64 = captured.isBase64;
    mime = captured.mime;
  } else if (record.getContent) {
    record.getContent((content) => { void startAddRule({ request: matchUrl, responseText: content, hostname, isBase64, mime }); });
    return;
  }
  void startAddRule({ request: matchUrl, responseText: body, hostname, isBase64, mime });
}

/** 重复检查 → 只有一个分组就直接加，多个分组弹选择器 */
async function startAddRule(payload: PendingRule): Promise<void> {
  const state = await getState(['ajaxDataList']);
  const list: AjaxDataListObject[] = state.ajaxDataList ?? [];
  const allRules = list.flatMap(g => g.interfaceList || []);
  if (allRules.some(v => v.request === payload.request)) {
    // 与原逻辑一致：重复时仍允许添加（弹确认框）
    const ok = window.confirm(t('duplicateConfirm'));
    if (!ok) return;
  }
  if (list.length <= 1) {
    await commitAddRule(payload, 0);
    return;
  }
  pendingRule.value = payload;
  pickGroupOptions.value = list.map((g, i) => ({ label: g.summaryText || `#${i + 1}`, value: i }));
  pickGroupTarget.value = 0;
  pickGroupOpen.value = true;
}

async function confirmAddRule(): Promise<void> {
  const payload = pendingRule.value;
  pickGroupOpen.value = false;
  pendingRule.value = null;
  if (!payload) return;
  await commitAddRule(payload, pickGroupTarget.value);
}

/** 真正写入规则：新建分组（如需要）→ 展开 → 落库 → 打开侧栏 → 通知主面板 */
async function commitAddRule(payload: PendingRule, groupIndex: number): Promise<void> {
  const state = await getState(['ajaxDataList']);
  const list: AjaxDataListObject[] = state.ajaxDataList ?? [];
  if (list.length === 0) {
    list.push({
      summaryText: t('newGroupName'),
      collapseActiveKeys: [],
      headerClass: 'ajax-tools-color-volcano',
      interfaceList: [],
    });
  }
  const gi = Math.min(Math.max(groupIndex, 0), list.length - 1);
  // 加完规则要把侧栏亮出来，否则用户看不到刚复制进去的规则。
  // 这里无条件打开：按「当前是否可见」判断会让复制按钮在收起状态下静默失效。
  void applySidePanel(true, false);
  const key = String(Date.now());
  // 从网络面板添加的规则要能立刻看到：目标分组若折叠着，先展开
  list[gi].collapsed = false;
  list[gi].collapseActiveKeys.push(key);
  // language 与 streamKind 同步写：两者都参与规则类型判定，只写一个会让存储里留下自相矛盾的数据
  const language = payload.streamKind === 'ws' ? 'websocket' : payload.streamKind === 'sse' ? 'sse' : 'json';
  const storedResponse = prettyJsonIfValid(payload.responseText);
  list[gi].interfaceList.push({
    ...defaultInterface(),
    key,
    request: payload.request,
    responseText: storedResponse,
    streamKind: payload.streamKind,
    language,
  });
  // 注册即持久化：把响应体写入 IDB，刷新侧栏后仍可用
  if (storedResponse && payload.hostname) {
    try {
      await persistBody({
        key: `${payload.hostname}::${key}`,
        hostname: payload.hostname,
        ruleKey: key,
        body: storedResponse,
        isBase64: payload.isBase64,
        mime: payload.mime,
        url: payload.request,
      });
    } catch { /* IDB 不可用时静默降级，规则本身仍保存在 storage */ }
  }
  const message: UpdatePageMessage = {
    type: 'ajaxTools_updatePage',
    to: 'mainSettingSidePage',
    ajaxDataList: list,
  };
  browser.runtime.sendMessage(message);
  setSidePanelTip(t('ruleAdded'));
}

/* ---------------- Mock 连接的手动收发 ---------------- */
const mockInput = reactive<Record<string, string>>({});
const mockTip = reactive<Record<string, string>>({});

function setMockTip(id: string, text: string): void {
  mockTip[id] = text;
  setTimeout(() => { if (mockTip[id] === text) mockTip[id] = ''; }, 2500);
}

function driveMock(g: WsGroup, mode: 'send' | 'push'): void {
  const data = (mockInput[g.id] ?? '').trim();
  if (!data) { setMockTip(g.id, t('mockNeedPayload')); return; }
  const evalInPage = (browser.devtools as unknown as {
    inspectedWindow?: { eval?: (code: string, cb: (result: unknown, err?: unknown) => void) => void };
  })?.inspectedWindow?.eval;
  if (!evalInPage) {
    setMockTip(g.id, t('mockUnavailable'));
    return;
  }
  const code = `(() => {
    const b = window.__ajaxToolsMockWs;
    if (!b) return 'NO_BRIDGE';
    return b.${mode}(${JSON.stringify(g.id)}, ${JSON.stringify(data)}) ? 'OK' : 'NOT_MOCK';
  })()`;
  evalInPage(code, (result, err) => {
    if (err) { setMockTip(g.id, t('mockExecFailed') + String((err as { value?: string }).value ?? err)); return; }
    if (result === 'OK') { setMockTip(g.id, mode === 'send' ? t('mockSent') : t('mockPushed')); return; }
    if (result === 'NO_BRIDGE') { setMockTip(g.id, t('mockNoBridge')); return; }
    setMockTip(g.id, t('mockNotMock'));
  });
}

/** 把 WS/SSE 连接添加为拦截规则：URL 作为匹配项，帧/事件序列作为 mock body */
function addStreamInterceptor(url: string, kind: 'ws' | 'sse', connectionId?: string) {
  // 与 HTTP 版 onAddInterceptorClick 完全一致的匹配项提取（去掉查询参数，取 URL 主体）
  const requestUrl = url.split('?')[0];
  const matchUrl = requestUrl.match('(?<=//.*/).+')?.[0] || requestUrl;
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { /* noop */ }
  // 有 connectionId 时只取该连接的帧：同一 URL 的多条连接不该混进同一条规则
  const lines = kind === 'ws'
    ? wsFrames.value
      .filter(f => (connectionId ? f.connectionId === connectionId : f.url === url))
      .map(f => `${f.direction === 'send' ? '>' : '<'} ${f.body}`)
    : sseEvents.value
      .filter(e => (connectionId ? e.connectionId === connectionId : e.url === url))
      .flatMap(e => [`event: ${e.eventName}`, `data: ${e.body}`, '']); // 标准 SSE 格式，空行分隔事件
  void startAddRule({
    request: matchUrl,
    responseText: lines.join('\n'),
    hostname,
    isBase64: false,
    mime: kind === 'ws' ? 'websocket' : 'text/event-stream',
    streamKind: kind,
  });
}

/** 面板里的短提示，2.5s 后自动消失 */
const sidePanelTip = ref('');
let sidePanelTimer: ReturnType<typeof setTimeout> | null = null;
function setSidePanelTip(text: string): void {
  sidePanelTip.value = text;
  if (sidePanelTimer) clearTimeout(sidePanelTimer);
  sidePanelTimer = setTimeout(() => { sidePanelTip.value = ''; }, 2500);
}

/** 在 U-Network 面板里直接打开被检查页右侧的规则侧栏 */
async function openSidePanel(): Promise<void> {
  await applySidePanel(true, true);
}

/**
 * 被检查页的 tabId：
 * - DevTools 面板里只有一个被检查页，用 inspectedWindow.tabId；
 * - 独立打开（PiP / 手动开 unetwork.html）时没有 devtools 对象，回退 URL 的 ?tabId=。
 * 两者都没有就返回 null，由调用方给出提示，而不是让 undefined 抛到控制台。
 */
function inspectedTabId(): number | null {
  const fromDevtools = (browser.devtools as { inspectedWindow?: { tabId?: number } } | undefined)
    ?.inspectedWindow?.tabId;
  if (typeof fromDevtools === 'number') return fromDevtools;
  const fromUrl = Number(new URL(location.href).searchParams.get('tabId'));
  return Number.isInteger(fromUrl) && fromUrl > 0 ? fromUrl : null;
}

/** 侧栏开关的唯一实现：工具栏按钮（带提示）与「复制到侧栏」（静默）都走这里 */
async function applySidePanel(visible: boolean, withTip: boolean): Promise<void> {
  const tabId = inspectedTabId();
  if (tabId === null) {
    if (withTip) setSidePanelTip(t('sidePanelNoTab'));
    return;
  }
  try {
    await browser.tabs.sendMessage(tabId, { type: 'iframeToggle', iframeVisible: visible });
  } catch {
    if (withTip) setSidePanelTip(t('sidePanelFailed'));
    return;
  }
  // 落库与提示分开：storage 写失败不该把「已经打开成功」报成失败
  void setState({ iframeVisible: visible });
  if (withTip) setSidePanelTip(t('sidePanelOpened'));
}
</script>

<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" style="height:100%;">
  <div class="un-panel">
    <div class="ajax-tools-devtools-action-bar">
      <button
        type="button"
        class="un-toolbar-btn"
        :class="{ 'is-record': recording }"
        :title="recording ? t('stopTooltip') : t('recordTooltip')"
        data-testid="record"
        @click="toggleRecording"
      >
        <AppIcon :name="recording ? 'pause' : 'play'" :size="13" />
        <span>{{ recording ? t('stopRecording') : t('startRecording') }}</span>
      </button>
      <button type="button" class="un-toolbar-btn is-icon" :title="t('clear')" :aria-label="t('clear')"
        data-testid="clear" @click="clearRows(); clearCapture()">
        <AppIcon name="trash" :size="14" />
      </button>
      <button type="button" class="un-toolbar-btn is-icon" :title="t('openSidePanel')" :aria-label="t('openSidePanel')"
        data-testid="open-side-panel" @click="openSidePanel">
        <AppIcon name="panel-right" :size="14" />
      </button>
      <button type="button" class="un-toolbar-btn" :disabled="batchKeys.length === 0" :title="t('batchAddTitle')"
        data-testid="batch" @click="openBatchPicker">
        <AppIcon name="layers" :size="13" />
        <span>{{ t('batchAdd') }}{{ batchKeys.length ? ` (${batchKeys.length})` : '' }}</span>
      </button>
      <span v-if="sidePanelTip" class="un-side-tip">{{ sidePanelTip }}</span>
      <div class="un-toolbar-spacer" />
      <span v-if="recording && connected" class="un-capture-badge" :title="t('captureHint')">
        {{ t('capturing') }}
      </span>
      <n-popover trigger="click" placement="bottom-end" :show-arrow="false" style="width: 320px;">
        <template #trigger>
          <button type="button" class="un-toolbar-btn is-icon" :title="t('unetworkSettings')"
            :aria-label="t('unetworkSettings')" data-testid="settings">
            <AppIcon name="settings" :size="14" />
          </button>
        </template>
        <div class="un-settings">
          <div class="un-settings-label">{{ t('metaSourceLabel') }}</div>
          <div class="un-settings-tip">{{ t('metaSourceTip') }}</div>
          <n-radio-group :value="metaSource" size="small" @update:value="onMetaSourceChange">
            <n-radio value="auto">{{ t('metaSourceAuto') }}</n-radio>
            <n-radio value="capture">{{ t('metaSourceCapture') }}</n-radio>
          </n-radio-group>
          <div class="un-settings-sep"></div>
          <div class="un-settings-label">{{ t('mergeWindowLabel') }}</div>
          <div class="un-settings-tip">{{ t('mergeWindowTip') }}</div>
          <n-select :value="mergeWindow" :options="mergeWindowOptions" size="small"
            style="width:120px;" @update:value="onMergeWindowChange" />
        </div>
      </n-popover>
    </div>

    <div class="un-filter-bar">
      <n-input v-model:value="filterKey" size="small" class="un-filter-key"
        :placeholder="t('filterPlaceholder')" clearable>
        <template #prefix><AppIcon name="search" :size="14" /></template>
      </n-input>
      <span class="un-filter-sep"></span>
      <n-select v-model:value="filterDomain" size="small" :options="domainOptions" clearable
        :placeholder="t('filterDomain')" style="width:150px;" />
      <n-select v-model:value="filterType" size="small" :options="typeOptions" clearable
        :placeholder="t('filterType')" style="width:110px;" />
      <n-select v-model:value="filterStatus" size="small" :options="statusOptions" clearable
        :placeholder="t('filterStatus')" style="width:130px;" />
      <button v-if="hasFilters" type="button" class="un-filter-clear" @click="clearFilters">
        <AppIcon name="close" :size="12" />{{ t('clearFilters') }}
      </button>
      <span class="un-cap-badge" :title="sourceTip">{{ sourceLabel }}</span>
      <span class="un-filter-count">{{ t('showing') }} {{ filteredRows().length }} {{ t('of') }} {{ uNetwork.length }}</span>
    </div>

    <n-tabs v-model:value="activeView" type="line" size="small" class="un-tabs">
      <n-tab-pane name="http" :tab="`${t('httpTab')}${uNetwork.length ? ` · ${uNetwork.length}` : ''}`">
        <div class="un-http-pane">
          <div v-if="!uNetwork.length" class="un-empty-guide">
            <div class="un-empty-icon"><AppIcon name="activity" :size="22" /></div>
            <div class="un-empty-title">{{ t('noRequests') }}</div>
            <div class="un-empty-sub">{{ t('emptyNetworkDesc') }}</div>
            <div v-if="missingSources.length" class="un-empty-warn">{{ missingSources.join('；') }}</div>
            <n-button v-if="!recording" size="small" type="primary" @click="toggleRecording">
              <template #icon><AppIcon name="play" :size="14" /></template>
              {{ t('startRecording') }}
            </n-button>
          </div>
          <template v-else>
            <NetworkCharts :records="uNetwork" />
            <div class="un-table-wrap">
              <n-data-table
                :columns="columns"
                :data="filteredRows()"
                :row-key="(row: Row) => row.key"
                v-model:checked-row-keys="batchKeys"
                :bordered="false"
                size="small"
                :scroll-x="760"
                virtual-scroll
                flex-height
                style="height:100%"
                :row-height="28"
              >
                <template #empty>
                  <div class="un-table-empty">
                    <div class="un-empty-title">{{ t('noMatchRequests') }}</div>
                    <div class="un-empty-sub">{{ t('noMatchDesc') }}</div>
                    <n-button v-if="hasFilters" size="small" @click="clearFilters">{{ t('clearFilters') }}</n-button>
                  </div>
                </template>
              </n-data-table>
            </div>
          </template>
        </div>
      </n-tab-pane>

      <n-tab-pane name="websocket" :tab="`${t('websocket')}${wsGroups.length ? ` · ${wsGroups.length}` : ''}`">
        <div class="un-stream-panel">
          <div class="un-stream-hint">{{ t('captureHint') }}</div>
          <div v-if="!wsGroups.length" class="un-stream-empty">
            <AppIcon name="activity" :size="18" />
            <div>{{ t('noFrames') }}</div>
          </div>
          <template v-else>
            <div class="un-stream-meta">{{ t('connections') }}: {{ filteredWsGroups.length }} · {{ t('frames') }}: {{ wsFrames.length }}</div>
            <n-collapse v-model:expanded-names="expandedWs">
              <n-collapse-item v-for="g in filteredWsGroups" :key="g.id" :name="g.id">
                <template #header>
                  <div class="un-group-header">
                    <span class="un-group-status" :class="{ closed: g.closed }"></span>
                    <span class="un-group-url" :title="g.url">{{ g.url }}</span>
                    <span class="un-group-badge">↑{{ g.sent }} ↓{{ g.received }}</span>
                    <span v-if="g.mock" class="un-group-mock" :title="t('mockTagTip')">MOCK</span>
                    <span class="ajax-tools-devtools-text-btn un-group-add" :title="t('addToIntercept')"
                      @click.stop="addStreamInterceptor(g.url, 'ws', g.id)">
                      <AppIcon name="plus" :size="14" />
                    </span>
                  </div>
                </template>
                <div v-if="g.mock" class="un-mock-send" @click.stop>
                  <n-input v-model:value="mockInput[g.id]" size="small" :placeholder="t('mockFramePlaceholder')"
                    @keyup.enter="driveMock(g, 'send')" />
                  <n-button size="small" type="primary" @click="driveMock(g, 'send')">↑ {{ t('mockSend') }}</n-button>
                  <n-button size="small" @click="driveMock(g, 'push')">↓ {{ t('mockPush') }}</n-button>
                </div>
                <div v-if="mockTip[g.id]" class="un-mock-tip">{{ mockTip[g.id] }}</div>
                <n-virtual-list v-if="g.frames.length" :items="g.frames" :item-size="72" style="height:360px;max-width:100%;">
                  <template #default="{ item }">
                    <div class="un-frame" :class="['un-frame-' + item.direction]" style="padding:6px 8px;">
                      <span class="un-frame-dir">{{ item.direction === 'send' ? '↑ ' + t('send') : item.direction === 'recv' ? '↓ ' + t('recv') : item.direction }}</span>
                      <pre class="un-frame-body un-frame-body-virtual">{{ item.isBase64 ? '[' + t('binary') + ' base64] ' + item.body : item.body }}</pre>
                    </div>
                  </template>
                </n-virtual-list>
              </n-collapse-item>
            </n-collapse>
          </template>
        </div>
      </n-tab-pane>

      <n-tab-pane name="sse" :tab="`${t('sse')}${sseGroups.length ? ` · ${sseGroups.length}` : ''}`">
        <div class="un-stream-panel">
          <div class="un-stream-hint">{{ t('captureHint') }}</div>
          <div v-if="!sseGroups.length" class="un-stream-empty">
            <AppIcon name="activity" :size="18" />
            <div>{{ t('noEvents') }}</div>
          </div>
          <template v-else>
            <div class="un-stream-meta">{{ t('connections') }}: {{ filteredSseGroups.length }} · {{ t('frames') }}: {{ sseEventCount }}</div>
            <n-collapse v-model:expanded-names="expandedSse">
              <n-collapse-item v-for="g in filteredSseGroups" :key="g.id" :name="g.id">
                <template #header>
                  <div class="un-group-header">
                    <span class="un-group-status sse"></span>
                    <span class="un-group-url" :title="g.url">{{ g.url }}</span>
                    <span v-if="g.duplicated" class="un-group-conn" :title="t('connectionTip')">#{{ g.ordinal }}</span>
                    <span class="un-group-badge">{{ g.events.length }} {{ t('events') }}</span>
                    <span class="ajax-tools-devtools-text-btn un-group-add" :title="t('addToIntercept')"
                      @click.stop="addStreamInterceptor(g.url, 'sse', g.connectionId)">
                      <AppIcon name="plus" :size="14" />
                    </span>
                  </div>
                </template>
                <n-virtual-list v-if="g.events.length" :items="g.events" :item-size="72" style="height:360px;max-width:100%;">
                  <template #default="{ item }">
                    <div class="un-frame un-frame-recv" style="padding:6px 8px;">
                      <span class="un-frame-dir">{{ item.eventName }}</span>
                      <pre class="un-frame-body un-frame-body-virtual">{{ item.body }}</pre>
                    </div>
                  </template>
                </n-virtual-list>
              </n-collapse-item>
            </n-collapse>
          </template>
        </div>
      </n-tab-pane>
    </n-tabs>

    <RequestDrawer
      :record="currRecord"
      :show="drawerOpen"
      :find-captured-body="findHttpBody"
      @close="drawerOpen = false"
      @add-interceptor="onAddInterceptorClick"
    />

    <n-modal v-model:show="batchOpen" preset="card" :title="t('batchAddTitle')" style="width:440px;">
      <div class="un-batch-row">
        <span>{{ t('chooseGroup') }}</span>
        <n-select v-model:value="batchTarget" size="small" style="flex:1;"
          :options="[{ label: t('groupNew'), value: -1 }, ...batchGroups]" />
      </div>
      <div v-if="batchTarget < 0" class="un-batch-row">
        <span>{{ t('groupName') }}</span>
        <n-input v-model:value="batchNewName" size="small" style="flex:1;" />
      </div>
      <div class="un-batch-hint">{{ batchKeys.length }} {{ t('batchSelected') }}</div>
      <template #footer>
        <div class="ajax-tools-modal-footer">
          <n-button size="small" @click="batchOpen = false">{{ t('cancel') }}</n-button>
          <n-button size="small" type="primary" @click="confirmBatchAdd">{{ t('ok') }}</n-button>
        </div>
      </template>
    </n-modal>

    <n-modal v-model:show="pickGroupOpen" preset="card" :title="t('chooseGroup')" style="width:420px;">
      <p class="at-modal-hint">{{ t('chooseGroupHint') }}</p>
      <n-select v-model:value="pickGroupTarget" size="small" :options="pickGroupOptions" />
      <template #footer>
        <div class="ajax-tools-modal-footer">
          <n-button size="small" @click="pickGroupOpen = false; pendingRule = null">{{ t('cancel') }}</n-button>
          <n-button size="small" type="primary" @click="confirmAddRule">{{ t('addToIntercept') }}</n-button>
        </div>
      </template>
    </n-modal>
  </div>
  </n-config-provider>
</template>
