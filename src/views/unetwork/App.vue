<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" style="height: 100%">
    <div class="un-panel" @pointerdown.capture="rememberModalFocusOrigin" @focusin.capture="rememberModalFocusOrigin">
      <CaptureToolbar
        :recording="recording"
        :connected="connected"
        :side-panel-visible="sidePanelVisible"
        :side-panel-tip="sidePanelTip"
        :batch-count="batchKeys.length"
        :filter-key="filterKey"
        :filter-domain="filterDomain"
        :filter-type="filterType"
        :filter-status="filterStatus"
        :filter-readiness="filterReadiness"
        :readiness-options="readinessOptions"
        :domain-options="domainOptions"
        :type-options="typeOptions"
        :status-options="statusOptions"
        :has-filters="hasFilters"
        :source-label="sourceLabel"
        :source-tip="sourceTip"
        :shown-count="shownHttpCount"
        :total-count="uNetwork.length"
        :meta-source="metaSource"
        :merge-window="mergeWindow"
        :merge-window-options="mergeWindowOptions"
        :rule-failures="ruleFailures"
        @clear-rule-failures="clearRuleFailures"
        @toggle-recording="toggleRecording"
        @clear="
          clearRows();
          clearCapture();
        "
        @toggle-side-panel="openSidePanel"
        @batch="openBatchPicker"
        @update:filter-key="(v: string) => (filterKey = v)"
        @update:filter-domain="(v: string | null) => (filterDomain = v)"
        @update:filter-type="(v: string | null) => (filterType = v)"
        @update:filter-status="(v: string | null) => (filterStatus = v)"
        @update:filter-readiness="(v: string | null) => (filterReadiness = v)"
        @clear-filters="clearFilters"
        @update:meta-source="onMetaSourceChange"
        @update:merge-window="onMergeWindowChange"
      />

      <n-alert v-if="addError && !batchOpen && !pickGroupOpen" type="error" closable @close="addError = ''">{{
        addError
      }}</n-alert>

      <n-tabs v-model:value="activeView" type="line" size="small" class="un-tabs">
        <n-tab-pane
          name="http"
          display-directive="show"
          :tab="`${t('httpTab')}${uNetwork.length ? ` · ${uNetwork.length}` : ''}`"
        >
          <HttpTabPane
            :total-count="uNetwork.length"
            :rows="uNetwork"
            :checked-row-keys="batchKeys"
            :recording="recording"
            :missing-sources="missingSources"
            :filter-key="filterKey"
            :filter-domain="filterDomain"
            :filter-type="filterType"
            :filter-status="filterStatus"
            :filter-readiness="filterReadiness"
            @update:checked-row-keys="(keys: string[]) => (batchKeys = keys)"
            @shown-count="shownHttpCount = $event"
            @open-drawer="openDrawer"
            @add-interceptor="onAddInterceptorClick"
            @add-request-rewrite="onAddRequestRewriteClick"
            @toggle-recording="toggleRecording"
            @clear-filters="clearFilters"
          />
        </n-tab-pane>

        <n-tab-pane
          name="websocket"
          display-directive="show"
          :tab="`${t('websocket')}${wsGroups.length ? ` · ${wsGroups.length}` : ''}`"
        >
          <WebSocketTabPane
            :groups="wsGroups"
            :filter-key="filterKey"
            :filter-domain="filterDomain"
            :filter-type="filterType"
            @add="(group: WsGroup) => addStreamInterceptor(group.url, 'ws', group.id, group.pageUrl)"
          />
        </n-tab-pane>

        <n-tab-pane
          name="sse"
          display-directive="show"
          :tab="`${t('sse')}${sseGroups.length ? ` · ${sseGroups.length}` : ''}`"
        >
          <SseTabPane
            :groups="sseGroups"
            :filter-key="filterKey"
            :filter-domain="filterDomain"
            :filter-type="filterType"
            @add="(group: SseGroup) => addStreamInterceptor(group.url, 'sse', group.connectionId, group.pageUrl)"
          />
        </n-tab-pane>
      </n-tabs>

      <RequestDrawer
        :record="currRecord"
        :show="drawerOpen"
        @close="drawerOpen = false"
        @focus-origin="modalFocusOrigin = $event"
        @add-interceptor="onAddInterceptorClick"
        @add-request-rewrite="onAddRequestRewriteClick"
      />

      <RequestRewriteModal
        :show="rewriteOpen"
        :focus-origin="modalFocusOrigin"
        :snapshot="rewriteSnapshot"
        :groups="rewriteGroups"
        :busy="addSubmitting || capturePreparing"
        :error="addError"
        @close="
          rewriteOpen = false;
          rewriteSnapshot = null;
        "
        @saved="onRequestRewriteSaved"
      />

      <CapturedAddModal
        :show="batchOpen || pickGroupOpen"
        :focus-origin="modalFocusOrigin"
        :snapshots="batchOpen ? batchSnapshots : pendingRule ? [pendingRule] : []"
        :groups="batchOpen ? batchGroups : pickGroups"
        :retryable-capture-ids="retryableCaptureIds"
        :retrying-capture-id="retryingCaptureId"
        :busy="addSubmitting || capturePreparing"
        :error="addError"
        @close="
          batchOpen = false;
          pickGroupOpen = false;
          pendingRule = null;
        "
        @retry="retryCaptureBody"
        @refresh="refreshCapturedTargets"
        @confirm="confirmCapturedAdd"
      />
    </div>
  </n-config-provider>
</template>

<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, onMounted, reactive } from 'vue';
import type { NetworkRecord } from '../../utils/capture/types';
import { mergeNetworkRows, type NetworkRow } from './lib/networkRows';
import { readCapturedResponse, snapshotCapturedExchange } from '../../utils/capture/capturedExchange';
import type { AjaxDataListObject } from '../../types';
import type { CapturedAddDestination } from '../../utils/rules/capturedAddPlan';
import { readinessLabel } from './lib/captureReadiness';
import CapturedAddModal from './modals/CapturedAddModal.vue';
import type { HttpCapture, SseGroup, WsGroup } from './composables/useCapture';
import type { NetObservedRecord } from '../../utils/capture/types';
import { getState, setState } from '../../utils/storage';
import { isEventStreamMime, isSseNetworkRequest } from '@ajax-tools/interceptor-core';
import { nextIframeVisible } from '../../utils/ui/sidePanel';
import RequestDrawer from './components/RequestDrawer.vue';
import RequestRewriteModal from './modals/RequestRewriteModal.vue';
import HttpTabPane from './components/HttpTabPane.vue';
import WebSocketTabPane from './components/WebSocketTabPane.vue';
import SseTabPane from './components/SseTabPane.vue';
import { t, initLocale } from '../../utils/i18n';
import CaptureToolbar from './components/CaptureToolbar.vue';
import { commitCapturedDestinations, type PendingRule } from './lib/ruleBuilder';
import { useCapture } from './composables/useCapture';
import { themeOverrides } from '../../utils/ui/theme';
import { initSkin, isDark } from '../../utils/ui/skin';
import { darkTheme } from 'naive-ui';

const {
  sseGroups,
  httpCaptures,
  netRecords,
  ruleFailures,
  capabilities,
  wsGroups,
  connected,
  captureState,
  clearAll: clearCapture,
  clearRuleFailures,
  setCapture,
} = useCapture();

type Row = NetworkRow;

/** 主视图 tab：默认 HTTP（第一个 pane） */
const activeView = ref('http');
const recording = ref(false);
/** 被检查页右侧栏当前是否可见：由 storage.iframeVisible 驱动（content 每次开合都会写） */
const sidePanelVisible = ref(false);
/**
 * devtools 记录保留上限。此前完全无上限：长时间录制会让 uNetwork 的全量合并
 * 累计到 O(n³)（2000 条实测主线程 40s），且内存持续增长。
 */
const DEVTOOLS_ROW_LIMIT = 1000;

/** devtools 记录（onRequestFinished 推入）与页面捕获合并后的列表 */
const devtoolsRows = ref<Row[]>([]);
/** devtools 预取的响应体：异步到达，放 reactive Map 里才能让合并结果重算 */
const prefetchedBodies = reactive(new Map<string, { text: string; encoding?: string }>());

/**
 * 批量 flush：把同一时间窗内到达的记录攒起来，一次性推进响应式容器。
 *
 * 病因：每个捕获事件都是独立宏任务，Vue 在每个任务后各 flush 一次，
 * 而 `uNetwork` 是全量合并（cloneRow 全量 + associate + sort），
 * 于是「每来一条记录 → 一次全量重算」→ 累计 O(n²)~O(n³)。
 * 实测 1000 条逐条重算累计 1894ms，16ms 合批后 112ms。
 *
 * 不用 requestAnimationFrame：DevTools 面板不可见时 rAF 不触发，捕获会无限期停摆。
 */
const FLUSH_DELAY_MS = 16;
/** 待 flush 记录数超过它就立即 flush，防止定时器被节流时内存无限增长 */
const FLUSH_BATCH_LIMIT = 200;
const pendingRows: Row[] = [];
const pendingBodies = new Map<string, { text: string; encoding?: string }>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function flushPending(): void {
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
  if (pendingRows.length) {
    for (const row of pendingRows) devtoolsRows.value.push(row);
    pendingRows.length = 0;
    if (devtoolsRows.value.length > DEVTOOLS_ROW_LIMIT) {
      const dropped = devtoolsRows.value.splice(0, devtoolsRows.value.length - DEVTOOLS_ROW_LIMIT);
      for (const entry of dropped) prefetchedBodies.delete(entry.key);
    }
  }
  if (pendingBodies.size) {
    // 行已在上方裁剪过，这里按实际存活的 key 落库，丢掉已被裁掉的 body。
    // 用 Set 判存活：逐个 body 做 some() 会退化成 O(n²)。
    const alive = new Set(devtoolsRows.value.map((entry) => entry.key));
    for (const [key, body] of pendingBodies) {
      if (alive.has(key)) {
        prefetchedBodies.set(key, body);
      }
    }
    pendingBodies.clear();
  }
}

function scheduleFlush(): void {
  if (pendingRows.length + pendingBodies.size >= FLUSH_BATCH_LIMIT) {
    flushPending();
    return;
  }
  if (flushTimer !== undefined) return;
  flushTimer = setTimeout(flushPending, FLUSH_DELAY_MS);
}
const filterKey = ref('');
const filterDomain = ref<string | null>(null);
const filterType = ref<string | null>(null); // 默认全部类型，不过滤
const filterStatus = ref<string | null>(null);
const filterReadiness = ref<string | null>(null);
const shownHttpCount = ref(0);
const readinessOptions = computed(() => [
  { label: t('captureFilterUsable'), value: 'usable' },
  { label: t('captureFilterProblems'), value: 'problems' },
  ...(
    [
      'empty',
      'bodyless',
      'cache-validation',
      'reading',
      'unavailable',
      'truncated',
      'ambiguous',
      'unsupported-encoding',
      'stream',
      'informational',
    ] as const
  ).map((state) => ({ label: readinessLabel(state), value: state })),
]);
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

const hasFilters = computed(() =>
  Boolean(
    filterKey.value.trim() || filterDomain.value || filterType.value || filterStatus.value || filterReadiness.value,
  ),
);

function clearFilters(): void {
  filterKey.value = '';
  filterDomain.value = null;
  filterType.value = null;
  filterStatus.value = null;
  filterReadiness.value = null;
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
  try {
    return Array.from(new URL(url).searchParams, ([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

/** 把页面捕获事件适配成和 devtools 记录同构的行 */
function captureToRow(capture: HttpCapture): Row {
  return {
    key: capture.id,
    index: 0,
    source: 'capture',
    at: capture.timestamp,
    pageUrl: capture.pageUrl,
    request: {
      url: capture.url,
      method: capture.method,
      headers: [],
      queryString: queryPairsOf(capture.url),
    },
    response: {
      status: capture.status,
      headers: capture.mime ? [{ name: 'content-type', value: capture.mime }] : [],
    },
    _resourceType: capture.transport || 'fetch',
    mock: capture.mock === true,
    cachedContent: capture.bodyAvailability === 'unavailable' ? undefined : capture.body,
    cachedEncoding: capture.isBase64 ? 'base64' : undefined,
    responseBodyAvailability: capture.bodyAvailability,
    requestHeadersKnown: false,
    requestBodyAvailability: 'unavailable',
    responseBodySource: 'capture',
    bodyAssociation: 'own',
  };
}

const captureRows = computed<Row[]>(() =>
  httpCaptures.value.filter((capture) => !isEventStreamMime(capture.mime)).map((capture) => captureToRow(capture)),
);

/** webRequest 记录 → 行（面板不在 DevTools 时，元数据就靠它） */
function netToRow(record: NetObservedRecord): Row | null {
  const responseHeaders = record.responseHeaders ?? [];
  // webRequest 把 EventSource 也报告为 xmlhttprequest；优先看响应 MIME，缺失时看请求 Accept。
  if (isSseNetworkRequest({ resourceType: record.type, requestHeaders: record.requestHeaders, responseHeaders })) {
    return null;
  }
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
      postData:
        record.requestBody !== undefined ? { mimeType: record.requestBodyMime, text: record.requestBody } : undefined,
    },
    response: {
      status: record.status ?? 0,
      headers: responseHeaders.map(([name, value]) => ({ name, value })),
    },
    // webRequest 只知道是 xmlhttprequest；与捕获行合并后会替换成 fetch / xhr
    _resourceType: 'fetch/xhr',
    time: record.endAt ? Math.max(0, record.endAt - record.startAt) : undefined,
    serverIPAddress: record.ip,
    requestHeadersKnown: record.requestHeaders !== undefined,
    requestBodyAvailability:
      record.requestBody !== undefined ? (record.requestBody.length ? 'available' : 'empty') : 'unavailable',
  };
}

const netRows = computed<Row[]>(() =>
  netRecords.value.map((record) => netToRow(record)).filter((row): row is Row => row !== null),
);

const uNetwork = computed<Row[]>(() => {
  const rows = devtoolsRows.value.map((row) => {
    const body = prefetchedBodies.get(row.key);
    return body === undefined
      ? row
      : { ...row, cachedContent: body.text, cachedEncoding: body.encoding, responseBodySource: 'devtools' as const };
  });
  return mergeNetworkRows(rows, netRows.value, captureRows.value, mergeWindow.value);
});

function onRequestFinished(raw: unknown) {
  const request = raw as NetworkRecord;
  if (
    isSseNetworkRequest({
      resourceType: request._resourceType,
      requestHeaders: request.request.headers,
      responseHeaders: request.response?.headers,
    })
  ) {
    return;
  }
  if (!['fetch', 'xhr'].includes(request._resourceType || '')) return;
  // SSE 的拦截/事件内容全由 pageScript 负责；devtools 这里只做显示归类：
  // 靠响应头识别 SSE 请求，不塞进 HTTP 列表（避免和 SSE tab 重复），不尝试拿 body
  const row: Row = { ...request, key: String(++seq), index: seq, source: 'devtools', at: Date.now() };
  pendingRows.push(row);
  scheduleFlush();
  // 立即预取响应体：DevTools 只短暂保留 body，等点开抽屉时再 getContent 往往已为空
  void readCapturedResponse(request).then((body) => {
    if (typeof body.text !== 'string') return;
    // 行可能还在 pending 队列里，也可能已被裁掉；flush 时统一按存活情况落库
    if (
      pendingRows.some((entry) => entry.key === row.key) ||
      devtoolsRows.value.some((entry) => entry.key === row.key)
    ) {
      pendingBodies.set(row.key, { text: body.text, encoding: body.isBase64 ? 'base64' : undefined });
      scheduleFlush();
    }
  });
}

// WXT 将 devtools network 请求标注为 DOM Request，实际是 chrome.devtools.network.Request
const devtoolsNetwork = browser.devtools?.network as unknown as
  | {
      onRequestFinished: {
        addListener: (cb: (r: unknown) => void) => void;
        removeListener: (cb: (r: unknown) => void) => void;
      };
    }
  | undefined;

/** 当前环境实际可用的数据源（优雅降级的表现层：谁有数据就用谁，缺什么要能说清楚） */
/** 设置里关掉 webRequest 观察后，它就不再是活跃数据源（能力还在，只是不用） */
const webRequestActive = computed(() => capabilities.value.webRequest && metaSource.value !== 'capture');
const dataSources = computed<string[]>(() => {
  const list: string[] = [];
  if (devtoolsNetwork) {
    list.push(t('capDevtools'));
  }
  if (webRequestActive.value) {
    list.push(t('capWebRequest'));
  }
  if (capabilities.value.capture) {
    list.push(t('capCapture'));
  }
  return list;
});
const sourceLabel = computed(() => dataSources.value.join(' + ') || t('capNone'));
/** 缺了哪些源，以及缺了会少什么 */
const missingSources = computed<string[]>(() => {
  const list: string[] = [];
  if (!capabilities.value.webRequest) {
    list.push(t('capMissingWebRequest'));
  } else if (metaSource.value === 'capture') {
    list.push(t('capDisabledBySetting'));
  }
  if (!capabilities.value.capture) {
    list.push(t('capMissingCapture'));
  }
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

watch(captureState, (on) => {
  if (on === undefined) return;
  recording.value = on;
  if (on) {
    attachListener();
  } else {
    detachListener();
  }
});

onMounted(() => {
  void initLocale();
  void initSkin();
  void getState(['unetworkMetaSource', 'unetworkMergeWindow', 'ajaxToolsCaptureOn']).then(async (state) => {
    metaSource.value = state.unetworkMetaSource === 'capture' ? 'capture' : 'auto';
    mergeWindow.value =
      Number.isFinite(state.unetworkMergeWindow) && state.unetworkMergeWindow >= 0 ? state.unetworkMergeWindow : 1500;
    // 录制状态跨面板重开保持：上次在录 → 直接恢复监听与捕获，不用再点一次
    if (state.ajaxToolsCaptureOn === true) {
      recording.value = true;
      attachListener();
      setCapture(true);
    }
    const tabId = inspectedTabId();
    if (tabId !== null) {
      const context = (await browser.runtime.sendMessage({ type: 'ajaxTools_panel_context', action: 'get', tabId })) as
        { visible?: boolean } | undefined;
      sidePanelVisible.value = context?.visible === true;
    }
  });
  // 多个面板同时开着时保持一致
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes.unetworkMetaSource) {
      metaSource.value = changes.unetworkMetaSource.newValue === 'capture' ? 'capture' : 'auto';
    }
    if (changes.unetworkMergeWindow) {
      const value = changes.unetworkMergeWindow.newValue;
      mergeWindow.value = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 1500;
    }
  });
  browser.runtime.onMessage.addListener((message: unknown) => {
    const data = message as { type?: string; context?: { tabId?: number; visible?: boolean } };
    if (data.type === 'ajaxTools_panel_context_changed' && data.context?.tabId === inspectedTabId()) {
      sidePanelVisible.value = data.context.visible === true;
    }
  });
  // 录制状态不在打开面板时自动开启；但上次已录制会恢复（见 getState 分支）
});
onBeforeUnmount(() => {
  detachListener();
  if (sidePanelTimer) {
    clearTimeout(sidePanelTimer);
  }
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
});

/** 从 URL 提取域名 */
function hostOf(url: string): string {
  try {
    return new URL(url, location.href).hostname;
  } catch {
    return '';
  }
}
/** 域名选项（从所有来源汇总） */
const domainOptions = computed(() => {
  const set = new Set<string>();
  uNetwork.value.forEach((v) => {
    const h = hostOf(v.request.url);
    if (h) {
      set.add(h);
    }
  });
  // WS 按连接取域名即可：组内所有帧 URL 相同，无需遍历帧
  wsGroups.value.forEach((g) => {
    const h = hostOf(g.url);
    if (h) {
      set.add(h);
    }
  });
  // SSE 按连接取域名即可：组内所有事件 URL 相同，无需遍历事件
  sseGroups.value.forEach((g) => {
    const h = hostOf(g.url);
    if (h) {
      set.add(h);
    }
  });
  return [...set].sort().map((h) => ({ label: h, value: h }));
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

function openDrawer(record: NetworkRecord) {
  currRecord.value = record;
  drawerOpen.value = true;
}
function toggleRecording() {
  recording.value = !recording.value;
  if (recording.value) {
    attachListener();
  } else {
    detachListener();
  }
  // HTTP 与 SSE/WS 捕获一起暂停/继续（SSE/WS 经 port → background → content → pageScript）
  setCapture(recording.value);
  void setState({ ajaxToolsCaptureOn: recording.value });
}
function clearRows() {
  // uNetwork 是 devtools 行 + 捕获行的合并结果，清空要清两个来源
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
  pendingRows.length = 0;
  pendingBodies.clear();
  devtoolsRows.value = [];
  prefetchedBodies.clear();
}

/* ---------------- 批量添加 / 单条添加 ---------------- */

const batchKeys = ref<string[]>([]);
const batchOpen = ref(false);
const batchGroups = ref<AjaxDataListObject[]>([]);
const batchSnapshots = ref<PendingRule[]>([]);
const addSubmitting = ref(false);
const capturePreparing = ref(false);
const retryingCaptureId = ref('');
const addError = ref('');
const modalFocusOrigin = ref<HTMLElement | null>(null);
function rememberModalFocusOrigin(event?: Event): void {
  if (event) {
    const eventTarget = event.target;
    const trigger =
      eventTarget instanceof Element
        ? eventTarget.closest<HTMLElement>(
            '[data-testid="add-rule"], [data-testid="add-rule-menu"], [data-testid="batch"]',
          )
        : null;
    if (trigger) {
      modalFocusOrigin.value = trigger;
    }
    return;
  }
  if (modalFocusOrigin.value?.isConnected) return;
  const active = document.activeElement;
  modalFocusOrigin.value = active instanceof HTMLElement && active !== document.body ? active : null;
}
const retryableCaptureIds = computed(() =>
  uNetwork.value.filter((row) => typeof row.getContent === 'function').map((row) => row.key),
);

function reportAddError(error: unknown): void {
  addError.value =
    error instanceof Error && error.message === 'stale-target' ? t('captureTargetChanged') : t('captureAddFailed');
}

/** Re-read destinations without replacing modal drafts or silently selecting another rule. */
async function refreshCapturedTargets(): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  capturePreparing.value = true;
  try {
    const state = await getState(['ajaxDataList']);
    if (batchOpen.value) {
      batchGroups.value = state.ajaxDataList;
    } else {
      pickGroups.value = state.ajaxDataList;
    }
    addError.value = '';
  } catch (error) {
    reportAddError(error);
  } finally {
    capturePreparing.value = false;
  }
}

async function openBatchPicker(): Promise<void> {
  if (!batchKeys.value.length || capturePreparing.value || addSubmitting.value) return;
  rememberModalFocusOrigin();
  capturePreparing.value = true;
  addError.value = '';
  try {
    const rows = uNetwork.value.filter((row) => batchKeys.value.includes(row.key));
    const snapshots = await Promise.all(rows.map((row) => snapshotCapturedExchange(row, { captureId: row.key })));
    if (!snapshots.length) return;
    const state = await getState(['ajaxDataList']);
    batchSnapshots.value = snapshots;
    batchGroups.value = state.ajaxDataList;
    batchOpen.value = true;
  } catch (error) {
    reportAddError(error);
  } finally {
    capturePreparing.value = false;
  }
}

/** 确认批量添加：选中行 → 规则，追加到指定分组或新建分组 */
async function confirmCapturedAdd(destinations: CapturedAddDestination[]): Promise<void> {
  const snapshots = batchOpen.value ? batchSnapshots.value : pendingRule.value ? [pendingRule.value] : [];
  if (!snapshots.length || addSubmitting.value) return;
  addSubmitting.value = true;
  addError.value = '';
  try {
    const results = await commitCapturedDestinations(
      snapshots,
      destinations,
      batchOpen.value ? batchGroups.value : pickGroups.value,
    );
    batchOpen.value = false;
    batchSnapshots.value = [];
    batchKeys.value = [];
    pickGroupOpen.value = false;
    pendingRule.value = null;
    setSidePanelTip(
      `${t('captureResult')} · ${results.filter((item) => item.action === 'created').length} ${t('captureCreated')} · ${results.filter((item) => item.action === 'added').length} ${t('captureAdded')} · ${results.filter((item) => item.action === 'updated').length} ${t('captureUpdatedCount')} · ${results.filter((item) => item.action === 'duplicate').length} ${t('captureDuplicateCount')} · ${results.filter((item) => item.action === 'skipped').length} ${t('captureSkippedCount')}`,
    );
    void applySidePanel(true, false);
  } catch (error) {
    reportAddError(error);
  } finally {
    addSubmitting.value = false;
  }
}

async function retryCaptureBody(captureId: string): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  const row = uNetwork.value.find((entry) => entry.key === captureId && typeof entry.getContent === 'function');
  if (!row) return;
  capturePreparing.value = true;
  retryingCaptureId.value = captureId;
  try {
    const snapshot = await snapshotCapturedExchange(row, { captureId });
    if (batchOpen.value) {
      batchSnapshots.value = batchSnapshots.value.map((entry) => (entry.captureId === captureId ? snapshot : entry));
    } else if (pendingRule.value?.captureId === captureId) {
      pendingRule.value = snapshot;
    }
  } catch (error) {
    reportAddError(error);
  } finally {
    capturePreparing.value = false;
    retryingCaptureId.value = '';
  }
}

const pendingRule = ref<PendingRule | null>(null);
const pickGroupOpen = ref(false);
const pickGroups = ref<AjaxDataListObject[]>([]);

async function onAddInterceptorClick(record: NetworkRecord): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  rememberModalFocusOrigin();
  capturePreparing.value = true;
  addError.value = '';
  const captureId = 'key' in record && typeof record.key === 'string' ? record.key : undefined;
  try {
    await startAddRule(await snapshotCapturedExchange(record, { captureId }));
  } catch (error) {
    reportAddError(error);
  } finally {
    capturePreparing.value = false;
  }
}

/* ---------------- 从捕获创建请求改写方案 ---------------- */

const rewriteOpen = ref(false);
const rewriteSnapshot = ref<PendingRule | null>(null);
const rewriteGroups = ref<AjaxDataListObject[]>([]);

/** 详情抽屉「添加规则 → 请求改写」：带着这条捕获样本打开方案编辑器 */
async function onAddRequestRewriteClick(record: NetworkRecord): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  rememberModalFocusOrigin();
  capturePreparing.value = true;
  addError.value = '';
  const captureId = 'key' in record && typeof record.key === 'string' ? record.key : undefined;
  try {
    const snapshot = await snapshotCapturedExchange(record, { captureId });
    const state = await getState(['ajaxDataList']);
    rewriteSnapshot.value = snapshot;
    rewriteGroups.value = state.ajaxDataList ?? [];
    rewriteOpen.value = true;
  } catch (error) {
    reportAddError(error);
  } finally {
    capturePreparing.value = false;
  }
}

function onRequestRewriteSaved(result: { created: boolean; groupName: string; summary: string }): void {
  rewriteSnapshot.value = null;
  setSidePanelTip(`${t('rwSaved')} · ${result.groupName} · ${result.summary}`);
  void applySidePanel(true, false);
}

async function startAddRule(payload: PendingRule): Promise<void> {
  const state = await getState(['ajaxDataList']);
  const list: AjaxDataListObject[] = state.ajaxDataList ?? [];
  pendingRule.value = payload;
  pickGroups.value = list;
  pickGroupOpen.value = true;
}
/** 把 WS/SSE 连接添加为拦截规则：URL 作为匹配项，帧/事件序列作为 mock body */
async function addStreamInterceptor(
  url: string,
  kind: 'ws' | 'sse',
  connectionId?: string,
  pageUrl?: string,
): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  rememberModalFocusOrigin();
  // 有 connectionId 时只取该连接的帧：同一 URL 的多条连接不该混进同一条规则
  const lines =
    kind === 'ws'
      ? wsGroups.value
          .filter((g) => (connectionId ? g.id === connectionId : g.url === url))
          .flatMap((g) => g.frames.map((f) => `${f.direction === 'send' ? '>' : '<'} ${f.body}`))
      : sseGroups.value
          .filter((g) => (connectionId ? g.connectionId === connectionId : g.url === url))
          .flatMap((g) =>
            g.events.flatMap((e) => [
              `event: ${e.eventName}`,
              ...e.body.split('\n').map((line) => `data: ${line}`),
              '',
              '',
            ]),
          );
  capturePreparing.value = true;
  addError.value = '';
  try {
    const snapshot = await snapshotCapturedExchange(
      {
        request: { url, method: '', headers: [], queryString: [] },
        response: {
          status: '',
          headers: [{ name: 'content-type', value: kind === 'ws' ? 'websocket' : 'text/event-stream' }],
        },
        cachedContent: lines.join('\n'),
        requestHeadersKnown: false,
        requestBodyAvailability: 'unavailable',
        pageUrl,
      },
      { family: kind, captureId: connectionId },
    );
    await startAddRule(snapshot);
  } catch (error) {
    reportAddError(error);
  } finally {
    capturePreparing.value = false;
  }
}

/** 面板里的短提示，2.5s 后自动消失 */
const sidePanelTip = ref('');
let sidePanelTimer: ReturnType<typeof setTimeout> | null = null;
function setSidePanelTip(text: string): void {
  sidePanelTip.value = text;
  if (sidePanelTimer) {
    clearTimeout(sidePanelTimer);
  }
  sidePanelTimer = setTimeout(() => {
    sidePanelTip.value = '';
  }, 2500);
}

/** 在 U-Network 面板里切换被检查页右侧的规则侧栏（需求 #3：点开、再点关） */
async function openSidePanel(): Promise<void> {
  await applySidePanel(nextIframeVisible(sidePanelVisible.value), true);
}

/**
 * 被检查页的 tabId：
 * - DevTools 面板里只有一个被检查页，用 inspectedWindow.tabId；
 * - 独立打开（PiP / 手动开 unetwork.html）时没有 devtools 对象，回退 URL 的 ?tabId=。
 * 两者都没有就返回 null，由调用方给出提示，而不是让 undefined 抛到控制台。
 */
function inspectedTabId(): number | null {
  const fromDevtools = (browser.devtools as { inspectedWindow?: { tabId?: number } } | undefined)?.inspectedWindow
    ?.tabId;
  if (typeof fromDevtools === 'number') return fromDevtools;
  const fromUrl = Number(new URL(location.href).searchParams.get('tabId'));
  return Number.isInteger(fromUrl) && fromUrl > 0 ? fromUrl : null;
}

/** 侧栏开关的唯一实现：工具栏按钮（带提示）与「复制到侧栏」（静默）都走这里 */
async function applySidePanel(visible: boolean, withTip: boolean): Promise<void> {
  const tabId = inspectedTabId();
  if (tabId === null) {
    if (withTip) {
      setSidePanelTip(t('sidePanelNoTab'));
    }
    return;
  }
  try {
    await browser.tabs.sendMessage(tabId, { type: 'iframeToggle', iframeVisible: visible });
  } catch {
    if (withTip) {
      setSidePanelTip(t('sidePanelFailed'));
    }
    return;
  }
  // 落库与提示分开：storage 写失败不该把「已经打开成功」报成失败
  sidePanelVisible.value = visible;
  if (withTip) {
    setSidePanelTip(visible ? t('sidePanelOpened') : t('sidePanelClosed'));
  }
}
</script>

<style lang="scss">
.un-capture-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--at-border);
  border-radius: 8px;
  background: var(--at-surface-2);
}
.un-capture-summary code {
  min-width: 0;
  overflow-wrap: anywhere;
}
.un-capture-summary small {
  flex-basis: 100%;
}
.un-capture-label {
  display: block;
  margin-top: 14px;
}
.un-capture-label > span {
  display: block;
  margin-bottom: 6px;
}
.un-capture-conditions {
  margin-top: 16px;
  padding: 12px;
  border: 1px solid var(--at-border);
  border-radius: 8px;
}
.un-capture-section-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.un-capture-section-head small,
.un-capture-candidate small {
  color: var(--at-text-2);
  font-size: 12px;
}
.un-capture-candidate {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 0;
  cursor: pointer;
}
.un-capture-candidate input,
.un-capture-ack input {
  margin-top: 3px;
  accent-color: var(--at-accent);
}
.un-capture-candidate code {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}
.un-capture-conflict {
  margin-top: 14px;
  padding: 12px;
  border: 1px solid var(--at-warning);
  border-radius: 8px;
  background: var(--at-surface-2);
}
.un-capture-ack {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 8px;
}
.un-capture-resolutions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
</style>
