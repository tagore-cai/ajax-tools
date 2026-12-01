<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, onMounted, h, reactive } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import type { NetworkRecord } from './types';
import type { AjaxDataListObject, UpdatePageMessage } from '../../types';
import type { HttpCapture, WsGroup } from './useCapture';
import { defaultInterface } from '../../utils/constants';
import { getState, setState } from '../../utils/storage';
import RequestDrawer from './RequestDrawer.vue';
import { t, initLocale } from '../../utils/i18n';
import NetworkCharts from './NetworkCharts.vue';
import { useCapture } from './useCapture';
import { persistBody } from '../../utils/responseCache';
import { strToRegExp } from '../../utils/match';
import { themeOverrides } from '../../utils/theme';
import { initSkin, isDark } from '../../utils/skin';
import { darkTheme } from 'naive-ui';

const { wsFrames, sseEvents, httpCaptures, wsGroups, sseGroups, connected, findHttpBody, clearAll: clearCapture, setCapture } = useCapture();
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
  /** 行的来源：devtools 记录元数据全；页面捕获有 body，且面板不在 DevTools 时也能提供数据 */
  source: 'devtools' | 'capture';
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

/** 两源判定「同一次请求」的时间窗 */
const MERGE_WINDOW_MS = 1500;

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

/**
 * 合并两个来源：devtools 记录优先（元数据全、有计时），捕获行只补它没有的请求。
 * 以前只认 devtools，面板不在 DevTools 上下文时表格恒空，且「捕获到但 devtools 没认领」的请求会丢失。
 */
const uNetwork = computed<Row[]>(() => {
  const merged = devtoolsRows.value.map((row) => {
    const body = prefetchedBodies.get(row.key);
    return body === undefined ? { ...row } : { ...row, cachedContent: body };
  });
  const consumed = new Set<string>();

  for (const capture of captureRows.value) {
    let best: Row | undefined;
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const row of merged) {
      if (row.source !== 'devtools' || consumed.has(row.key)) continue;
      if (row.request.url !== capture.request.url) continue;
      if ((row.request.method || 'GET').toUpperCase() !== capture.request.method) continue;
      const delta = Math.abs(row.at - capture.at);
      if (delta > MERGE_WINDOW_MS || delta >= bestDelta) continue;
      best = row;
      bestDelta = delta;
    }
    if (best) {
      // 同一次请求：元数据用 devtools 的，body 优先用捕获的（devtools 常拿不到）
      consumed.add(best.key);
      if (!best.cachedContent && capture.cachedContent) best.cachedContent = capture.cachedContent;
      if (!best.response.status) best.response.status = capture.response.status;
      continue;
    }
    merged.push(capture);
  }

  return merged.sort((a, b) => a.at - b.at).map((row, i) => ({ ...row, index: i + 1 }));
});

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
  // 面板打开默认暂停录制，等用户点录制按钮再 attachListener + setCapture
});
onBeforeUnmount(() => {
  detachListener();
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
const filteredRows = () => uNetwork.value.filter(v =>
  matchesUrlAndDomain(v.request.url)
  && (!filterType.value || filterType.value === (v._resourceType || '').toLowerCase())
  && (!filterStatus.value || filterStatus.value === statusClass(v.response.status)),
);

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

const columns: DataTableColumns<Row> = [
  { title: '#', key: 'index', width: 60, align: 'center' },
  {
    title: 'Name', key: 'name', width: 200, ellipsis: true,
    render: (row) => h('span', {
      class: 'ajax-tools-devtools-text-btn',
      title: row.request.url,
      onClick: () => openDrawer(row),
    }, row.request.url.match('[^/]+(?!.*/)')?.[0] || ''),
  },
  {
    title: 'Method', key: 'method', width: 76, align: 'center',
    render: (row) => h('span', { class: `un-method un-method-${String(row.request.method || '').toLowerCase()}` }, row.request.method),
  },
  {
    title: 'Status', key: 'status', width: 70, align: 'center',
    render: (row) => h('span', { class: `un-status un-status-${statusClass(row.response.status)}` }, String(row.response.status)),
  },
  { title: 'Type', key: 'type', width: 70, align: 'center', render: (row) => row._resourceType || '' },
  {
    title: 'Action', key: 'action', width: 70, align: 'center',
    render: (row) => h('span', {
      class: 'ajax-tools-devtools-text-btn',
      title: 'Add request to be intercepted',
      onClick: () => onAddInterceptorClick(row),
    }, '⧉'),
  },
];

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
    record.getContent((content) => handleAddInterceptor(matchUrl, content, hostname));
    return;
  }
  void handleAddInterceptor(matchUrl, body, hostname, isBase64, mime);
}

/**
 * 手动驱动 mock 连接：面板 → 页面 MAIN world。
 * 走 devtools.inspectedWindow.eval —— mock 句柄只存在于页面上下文，
 * 没必要为一次点击新建 postMessage / port 通道。
 */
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
    if (err) { setMockTip(g.id, '执行失败：' + String((err as { value?: string }).value ?? err)); return; }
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
  void handleAddInterceptor(
    matchUrl,
    lines.join('\n'),
    hostname,
    false,
    kind === 'ws' ? 'websocket' : 'text/event-stream',
    kind,
  );
}

async function handleAddInterceptor(
  request: string,
  responseText: string,
  hostname: string,
  isBase64 = false,
  mime = '',
  streamKind?: 'ws' | 'sse',
) {
  const state = await getState(['ajaxDataList', 'iframeVisible']);
  const list: AjaxDataListObject[] = state.ajaxDataList;
  const allInterfaces = list.flatMap(g => g.interfaceList || []);
  if (allInterfaces.some(v => v.request === request)) {
    // 与原逻辑一致：重复时仍允许添加（弹确认框）
    const ok = window.confirm(t('duplicateConfirm'));
    if (!ok) return;
  }
  if (list.length === 0) {
    list.push({
      summaryText: 'Group Name（Editable）',
      collapseActiveKeys: [],
      headerClass: 'ajax-tools-color-volcano',
      interfaceList: [],
    });
  }
  const groupIndex = list.length > 1
    ? Number(window.prompt(t('selectGroup'), '1')) - 1
    : 0;
  const gi = Math.min(Math.max(groupIndex, 0), list.length - 1);
  showSidePage(state.iframeVisible);
  const key = String(Date.now());
  list[gi].collapseActiveKeys.push(key);
  // language 与 streamKind 同步写：两者都参与规则类型判定，只写一个会让存储里留下自相矛盾的数据
  const language = streamKind === 'ws' ? 'websocket' : streamKind === 'sse' ? 'sse' : 'json';
  list[gi].interfaceList.push({ ...defaultInterface(), key, request, responseText, streamKind, language });
  // 注册即持久化：把响应体写入 IDB，刷新侧栏后仍可用
  if (responseText && hostname) {
    try {
      await persistBody({
        key: `${hostname}::${key}`,
        hostname,
        ruleKey: key,
        body: responseText,
        isBase64,
        mime,
        url: request,
      });
    } catch { /* IDB 不可用时静默降级，规则本身仍保存在 storage */ }
  }
  const message: UpdatePageMessage = {
    type: 'ajaxTools_updatePage',
    to: 'mainSettingSidePage',
    ajaxDataList: list,
  };
  browser.runtime.sendMessage(message);
}

function showSidePage(visible: boolean) {
  if (!visible) return;
  browser.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
    const tabId = tabs[0]?.id;
    if (tabId !== undefined) {
      browser.tabs.sendMessage(tabId, { type: 'iframeToggle', iframeVisible: visible }).then((resp) => {
        setState({ iframeVisible: resp?.nextIframeVisible ?? !visible });
      });
    }
  });
}
</script>

<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" style="height:100%;">
  <div class="un-panel">
    <div class="ajax-tools-devtools-action-bar">
      <n-button quaternary circle :type="recording ? 'error' : 'default'"
        :title="recording ? t('stopTooltip') : t('recordTooltip')"
        @click="toggleRecording">{{ recording ? '⏸' : '▶' }}</n-button>
      <span class="un-recording-status" :class="{ active: recording }">
        {{ recording ? t('recording') : t('paused') }}
      </span>
      <n-button quaternary circle :title="t('clear')" @click="clearRows(); clearCapture()">⏹</n-button>
      <span v-if="recording && connected" class="un-capture-badge" :title="t('captureHint')">
        {{ t('capturing') }}
      </span>
    </div>
    <div class="un-filter-bar">
      <n-input v-model:value="filterKey" size="small" class="un-filter-key"
        :placeholder="t('filterPlaceholder')" clearable />
      <span class="un-filter-sep"></span>
      <n-select v-model:value="filterDomain" size="small" :options="domainOptions" clearable
        :placeholder="t('filterDomain')" style="width:150px;" />
      <n-select v-model:value="filterType" size="small" :options="typeOptions" clearable
        :placeholder="t('filterType')" style="width:110px;" />
      <n-select v-model:value="filterStatus" size="small" :options="statusOptions" clearable
        :placeholder="t('filterStatus')" style="width:130px;" />
      <span class="un-filter-count">{{ t('showing') }} {{ filteredRows().length }} {{ t('of') }} {{ uNetwork.length }}</span>
    </div>
    <n-tabs v-model:value="activeView" type="line" size="small" class="un-tabs">
      <n-tab-pane name="http" :tab="t('httpTab')">
    <div class="un-http-pane">
    <div v-if="!uNetwork.length" class="un-empty-guide">
      <div class="un-empty-icon">🛰️</div>
      <div class="un-empty-title">{{ t('noRequests') }}</div>
      <div class="un-empty-sub">{{ t('emptyOrDevtools') }}</div>
      <n-button v-if="!recording" size="small" type="primary" @click="toggleRecording">
        ▶ {{ t('recordTooltip') }}
      </n-button>
    </div>
    <template v-else>
    <NetworkCharts :records="uNetwork" />
    <div class="un-table-wrap">
    <n-data-table
      :columns="columns"
      :data="filteredRows()"
      :row-key="(row: Row) => row.key"
      :bordered="false"
      size="small"
      :scroll-x="620"
      virtual-scroll
      flex-height
      style="height:100%"
      :row-height="24"
    >
      <template #empty>
        <div style="text-align:center;padding:16px;">
          <p>{{ t('recordTooltip') }}... </p>
          <p>{{ t('emptyOrDevtools') }}</p>
        </div>
      </template>
    </n-data-table>
    </div>
    </template>
    </div>
      </n-tab-pane>

      <n-tab-pane name="websocket" :tab="t('websocket')">
        <div class="un-stream-panel">
          <div class="un-stream-hint">{{ t('captureHint') }}</div>
          <div v-if="!wsGroups.length" class="un-stream-empty">{{ t('noFrames') }}</div>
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
                    <span class="ajax-tools-devtools-text-btn un-group-add" title="Add to intercept"
                      @click.stop="addStreamInterceptor(g.url, 'ws', g.id)">⧉</span>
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

      <n-tab-pane name="sse" :tab="t('sse')">
        <div class="un-stream-panel">
          <div class="un-stream-hint">{{ t('captureHint') }}</div>
          <div v-if="!sseGroups.length" class="un-stream-empty">{{ t('noEvents') }}</div>
          <template v-else>
            <div class="un-stream-meta">{{ t('connections') }}: {{ filteredSseGroups.length }} · {{ t('frames') }}: {{ sseEventCount }}</div>
            <n-collapse v-model:expanded-names="expandedSse">
              <n-collapse-item v-for="g in filteredSseGroups" :key="g.id" :name="g.id">
                <template #header>
                  <div class="un-group-header">
                    <span class="un-group-status sse"></span>
                    <span class="un-group-url" :title="g.url">{{ g.url }}</span>
                    <span v-if="g.duplicated" class="un-group-conn" :title="t('connectionTip')">#{{ g.ordinal }}</span>
                    <span class="un-group-badge">{{ g.events.length }} events</span>
                    <span class="ajax-tools-devtools-text-btn un-group-add" title="Add to intercept"
                      @click.stop="addStreamInterceptor(g.url, 'sse', g.connectionId)">⧉</span>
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
  </div>
  </n-config-provider>
</template>
