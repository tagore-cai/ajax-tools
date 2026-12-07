<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :theme-overrides="themeOverrides" style="height:100%;">
    <div class="un-panel">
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
        :shown-count="filteredRows().length"
        :total-count="uNetwork.length"
        :meta-source="metaSource"
        :merge-window="mergeWindow"
        :merge-window-options="mergeWindowOptions"
        @toggle-recording="toggleRecording"
        @clear="clearRows(); clearCapture()"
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

      <n-alert v-if="addError && !batchOpen && !pickGroupOpen" type="error" closable @close="addError = ''">{{ addError }}</n-alert>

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
                            @click.stop="addStreamInterceptor(g.url, 'ws', g.id, g.pageUrl)"
                      >
                        <AppIcon name="plus" :size="14" />
                      </span>
                    </div>
                  </template>
                  <div v-if="g.mock" class="un-mock-send" @click.stop>
                    <n-input v-model:value="mockInput[g.id]" size="small" :placeholder="t('mockFramePlaceholder')"
                             @keyup.enter="driveMock(g, 'send')"
                    />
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
                      <span class="un-group-status sse" :class="g.state"></span>
                      <span class="un-group-url" :title="g.url">{{ g.url }}</span>
                      <span v-if="g.duplicated" class="un-group-conn" :title="t('connectionTip')">#{{ g.ordinal }}</span>
                      <span class="un-group-badge">{{ g.events.length }} {{ t('events') }}</span>
                      <span class="un-group-badge">{{ t(g.state === 'connecting' ? 'sseConnecting' : g.state === 'open' ? 'sseOpen' : g.state === 'closed' ? 'sseClosed' : g.state === 'error' ? 'sseError' : 'sseObserved') }}</span>
                      <span v-if="g.events.length" class="ajax-tools-devtools-text-btn un-group-add" :title="t('addToIntercept')"
                            @click.stop="addStreamInterceptor(g.url, 'sse', g.connectionId, g.pageUrl)"
                      >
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
                  <div v-if="!g.events.length" class="un-stream-hint">{{ g.totalEvents ? t('sseHistoryTrimmed') : t('sseWaiting') }}</div>
                  <div v-else-if="g.totalEvents > g.events.length" class="un-stream-hint">{{ t('sseHistoryTrimmed') }}</div>
                </n-collapse-item>
              </n-collapse>
            </template>
          </div>
        </n-tab-pane>
      </n-tabs>

      <RequestDrawer
        :record="currRecord"
        :show="drawerOpen"
        @close="drawerOpen = false"
        @add-interceptor="onAddInterceptorClick"
      />

      <CapturedAddModal
        :show="batchOpen || pickGroupOpen"
        :snapshots="batchOpen ? batchSnapshots : pendingRule ? [pendingRule] : []"
        :groups="batchOpen ? batchGroups : pickGroups"
        :retryable-capture-ids="retryableCaptureIds"
        :retrying-capture-id="retryingCaptureId"
        :busy="addSubmitting || capturePreparing"
        :error="addError"
        @close="batchOpen = false; pickGroupOpen = false; pendingRule = null"
        @retry="retryCaptureBody"
        @confirm="confirmCapturedAdd"
      />
    </div>
  </n-config-provider>
</template>

<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, onMounted, h, reactive } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import type { NetworkRecord } from './types';
import { mergeNetworkRows, type NetworkRow } from './networkRows';
import { readCapturedResponse, snapshotCapturedExchange } from './capturedExchange';
import type { AjaxDataListObject } from '../../types';
import type { CapturedAddDestination } from '../../utils/rules/capturedAddPlan';
import { captureReadiness, readinessLabel, readinessDescription, readinessNeedsAction } from './captureReadiness';
import CapturedAddModal from './CapturedAddModal.vue';
import type { HttpCapture, WsGroup } from './useCapture';
import type { NetObservedRecord } from '../../utils/capture/types';
import { getState, setState } from '../../utils/storage';
import { nextIframeVisible } from '../../utils/ui/sidePanel';
import RequestDrawer from './RequestDrawer.vue';
import { t, initLocale } from '../../utils/i18n';
import NetworkCharts from './NetworkCharts.vue';
import CaptureToolbar from './CaptureToolbar.vue';
import {
  commitCapturedDestinations,
  type PendingRule,
} from './useRuleBuilder';
import AppIcon from '../ui/AppIcon.vue';
import { useCapture } from './useCapture';
import { strToRegExp } from '../../utils/rules/match';
import { themeOverrides } from '../../utils/ui/theme';
import { initSkin, isDark } from '../../utils/ui/skin';
import { darkTheme } from 'naive-ui';

const { wsFrames, sseEvents, httpCaptures, netRecords, capabilities, wsGroups, sseGroups, connected, captureState, clearAll: clearCapture, setCapture } = useCapture();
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
    .filter((g) => matchesUrlAndDomain(g.url))
    .map((g) => ({ ...g, frames: g.frames.filter((f) => matchesUrlAndDomain(f.url)) }))
    .filter((g) => g.frames.length || (filterKey.value === '' && !filterDomain.value));
});
const filteredSseGroups = computed(() => {
  if (filterType.value && filterType.value !== 'sse') return [];
  return sseGroups.value
    .filter((g) => matchesUrlAndDomain(g.url))
    .map((g) => ({ ...g, events: g.events.filter((e) => matchesUrlAndDomain(e.url)) }));
});
/** 顶部「帧数」按分组里实际展示的帧数算，避免把 open/error 控制事件也计进去 */
const sseEventCount = computed(() => filteredSseGroups.value.reduce((sum, g) => sum + g.events.length, 0));

type Row = NetworkRow;

/** 主视图 tab：默认 HTTP（第一个 pane） */
const activeView = ref('http');
const recording = ref(false);
/** 被检查页右侧栏当前是否可见：由 storage.iframeVisible 驱动（content 每次开合都会写） */
const sidePanelVisible = ref(false);
const inspectedPageUrl = ref('');
/** devtools 记录（onRequestFinished 推入）与页面捕获合并后的列表 */
const devtoolsRows = ref<Row[]>([]);
/** devtools 预取的响应体：异步到达，放 reactive Map 里才能让合并结果重算 */
const prefetchedBodies = reactive(new Map<string, { text: string; encoding?: string }>());
const filterKey = ref('');
const filterDomain = ref<string | null>(null);
const filterType = ref<string | null>(null); // 默认全部类型，不过滤
const filterStatus = ref<string | null>(null);
const filterReadiness = ref<string | null>(null);
const readinessOptions = computed(() => [
  { label: t('captureFilterUsable'), value: 'usable' },
  { label: t('captureFilterProblems'), value: 'problems' },
  ...(['empty', 'bodyless', 'cache-validation', 'reading', 'unavailable', 'truncated', 'ambiguous', 'unsupported-encoding', 'stream', 'informational'] as const).map((state) => ({ label: readinessLabel(state), value: state })),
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

const hasFilters = computed(() => Boolean(
  filterKey.value.trim() || filterDomain.value || filterType.value || filterStatus.value || filterReadiness.value,
));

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
  try { return Array.from(new URL(url).searchParams, ([name, value]) => ({ name, value })); } catch { return []; }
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
    cachedContent: capture.bodyAvailability === 'unavailable' ? undefined : capture.body,
    cachedEncoding: capture.isBase64 ? 'base64' : undefined,
    responseBodyAvailability: capture.bodyAvailability,
    requestHeadersKnown: false,
    requestBodyAvailability: 'unavailable',
    responseBodySource: 'capture',
    bodyAssociation: 'own',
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
      postData: record.requestBody !== undefined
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
    requestHeadersKnown: record.requestHeaders !== undefined,
    requestBodyAvailability: record.requestBody !== undefined ? (record.requestBody.length ? 'available' : 'empty') : 'unavailable',
  };
}

const netRows = computed<Row[]>(() => netRecords.value
  .map((record) => netToRow(record))
  .filter((row): row is Row => row !== null));

const uNetwork = computed<Row[]>(() => {
  const rows = devtoolsRows.value.map((row) => {
    const body = prefetchedBodies.get(row.key);
    return body === undefined ? row : { ...row, cachedContent: body.text, cachedEncoding: body.encoding, responseBodySource: 'devtools' as const };
  });
  return mergeNetworkRows(rows, netRows.value, captureRows.value, mergeWindow.value);
});

function onRequestFinished(raw: unknown) {
  const request = raw as NetworkRecord;
  if (!['fetch', 'xhr'].includes(request._resourceType || '')) return;
  // SSE 的拦截/事件内容全由 pageScript 负责；devtools 这里只做显示归类：
  // 靠响应头识别 SSE 请求，不塞进 HTTP 列表（避免和 SSE tab 重复），不尝试拿 body
  const ct = request.response?.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value || '';
  if (ct.toLowerCase().includes('text/event-stream')) return;
  const row: Row = { ...request, key: String(++seq), index: seq, source: 'devtools', at: Date.now() };
  devtoolsRows.value.push(row);
  // 立即预取响应体：DevTools 只短暂保留 body，等点开抽屉时再 getContent 往往已为空
  void readCapturedResponse(request).then((body) => {
    if (typeof body.text === 'string' && devtoolsRows.value.some((entry) => entry.key === row.key)) {
      prefetchedBodies.set(row.key, { text: body.text, encoding: body.isBase64 ? 'base64' : undefined });
    }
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

watch(captureState, (on) => {
  if (on === undefined) return;
  recording.value = on;
  if (on) attachListener();
  else detachListener();
});

onMounted(() => {
  void initLocale();
  void initSkin();
  void getState(['unetworkMetaSource', 'unetworkMergeWindow', 'ajaxToolsCaptureOn']).then(async (state) => {
    metaSource.value = state.unetworkMetaSource === 'capture' ? 'capture' : 'auto';
    mergeWindow.value = Number.isFinite(state.unetworkMergeWindow) && state.unetworkMergeWindow >= 0 ? state.unetworkMergeWindow : 1500;
    // 录制状态跨面板重开保持：上次在录 → 直接恢复监听与捕获，不用再点一次
    if (state.ajaxToolsCaptureOn === true) {
      recording.value = true;
      attachListener();
      setCapture(true);
    }
    const tabId = inspectedTabId();
    if (tabId !== null) {
      const context = await browser.runtime.sendMessage({ type: 'ajaxTools_panel_context', action: 'get', tabId }) as { visible?: boolean; pageUrl?: string } | undefined;
      sidePanelVisible.value = context?.visible === true;
      inspectedPageUrl.value = context?.pageUrl ?? '';
    }
  });
  // 多个面板同时开着时保持一致
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    if (changes.unetworkMetaSource) metaSource.value = changes.unetworkMetaSource.newValue === 'capture' ? 'capture' : 'auto';
    if (changes.unetworkMergeWindow) {
      const value = changes.unetworkMergeWindow.newValue;
      mergeWindow.value = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 1500;
    }
  });
  browser.runtime.onMessage.addListener((message: unknown) => {
    const data = message as { type?: string; context?: { tabId?: number; visible?: boolean; pageUrl?: string } };
    if (data.type === 'ajaxTools_panel_context_changed' && data.context?.tabId === inspectedTabId()) {
      sidePanelVisible.value = data.context.visible === true;
      inspectedPageUrl.value = data.context.pageUrl ?? '';
    }
  });
  // 录制状态不在打开面板时自动开启；但上次已录制会恢复（见 getState 分支）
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
const filteredRows = () => uNetwork.value.filter((v) => {
  if (!matchesUrlAndDomain(v.request.url)) return false;
  const readiness = captureReadiness(v);
  if (filterReadiness.value === 'usable' && readinessNeedsAction(readiness)) return false;
  if (filterReadiness.value === 'problems' && !readinessNeedsAction(readiness)) return false;
  if (filterReadiness.value && !['usable', 'problems'].includes(filterReadiness.value) && filterReadiness.value !== readiness) return false;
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
  uNetwork.value.forEach((v) => { const h = hostOf(v.request.url); if (h) set.add(h); });
  wsFrames.value.forEach((v) => { const h = hostOf(v.url); if (h) set.add(h); });
  sseEvents.value.forEach((v) => { const h = hostOf(v.url); if (h) set.add(h); });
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
    title: t('captureReadinessColumn'), key: 'readiness', width: 142,
    render: (row) => {
      const state = captureReadiness(row);
      return h('span', { class: ['un-readiness', `is-${state}`, { 'needs-action': readinessNeedsAction(state) }], title: readinessDescription(state), 'data-readiness': state }, `${readinessNeedsAction(state) ? '△' : '✓'} ${readinessLabel(state)}`);
    },
  },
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
  void setState({ ajaxToolsCaptureOn: recording.value });
}
function clearRows() {
  // uNetwork 是 devtools 行 + 捕获行的合并结果，清空要清两个来源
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
const retryableCaptureIds = computed(() => uNetwork.value.filter((row) => typeof row.getContent === 'function').map((row) => row.key));

function reportAddError(error: unknown): void {
  addError.value = error instanceof Error && error.message === 'stale-target' ? t('captureTargetChanged') : t('captureAddFailed');
}

async function openBatchPicker(): Promise<void> {
  if (!batchKeys.value.length || capturePreparing.value || addSubmitting.value) return;
  capturePreparing.value = true;
  addError.value = '';
  try {
    const rows = uNetwork.value.filter((row) => batchKeys.value.includes(row.key));
    const snapshots = await Promise.all(rows.map((row) => snapshotCapturedExchange(row, { captureId: row.key, pageUrl: row.pageUrl ?? inspectedPageUrl.value })));
    if (!snapshots.length) return;
    const state = await getState(['ajaxDataList']);
    batchSnapshots.value = snapshots;
    batchGroups.value = state.ajaxDataList;
    batchOpen.value = true;
  } catch (error) { reportAddError(error); } finally { capturePreparing.value = false; }
}

/** 确认批量添加：选中行 → 规则，追加到指定分组或新建分组 */
async function confirmCapturedAdd(destinations: CapturedAddDestination[]): Promise<void> {
  const snapshots = batchOpen.value ? batchSnapshots.value : pendingRule.value ? [pendingRule.value] : [];
  if (!snapshots.length || addSubmitting.value) return;
  addSubmitting.value = true;
  addError.value = '';
  try {
    const results = await commitCapturedDestinations(snapshots, destinations, batchOpen.value ? batchGroups.value : pickGroups.value);
    batchOpen.value = false;
    batchSnapshots.value = [];
    batchKeys.value = [];
    pickGroupOpen.value = false;
    pendingRule.value = null;
    setSidePanelTip(`${t('captureResult')} · ${results.filter((item) => item.action === 'created').length} ${t('captureCreated')} · ${results.filter((item) => item.action === 'added').length} ${t('captureAdded')} · ${results.filter((item) => item.action === 'updated').length} ${t('captureUpdatedCount')} · ${results.filter((item) => item.action === 'duplicate').length} ${t('captureDuplicateCount')} · ${results.filter((item) => item.action === 'skipped').length} ${t('captureSkippedCount')}`);
    void applySidePanel(true, false);
  } catch (error) { reportAddError(error); } finally { addSubmitting.value = false; }
}

async function retryCaptureBody(captureId: string): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  const row = uNetwork.value.find((entry) => entry.key === captureId && typeof entry.getContent === 'function');
  if (!row) return;
  capturePreparing.value = true;
  retryingCaptureId.value = captureId;
  try {
    const snapshot = await snapshotCapturedExchange(row, { captureId, pageUrl: row.pageUrl ?? inspectedPageUrl.value });
    if (batchOpen.value) batchSnapshots.value = batchSnapshots.value.map((entry) => entry.captureId === captureId ? snapshot : entry);
    else if (pendingRule.value?.captureId === captureId) pendingRule.value = snapshot;
  } catch (error) { reportAddError(error); } finally { capturePreparing.value = false; retryingCaptureId.value = ''; }
}

const pendingRule = ref<PendingRule | null>(null);
const pickGroupOpen = ref(false);
const pickGroups = ref<AjaxDataListObject[]>([]);

async function onAddInterceptorClick(record: NetworkRecord): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  capturePreparing.value = true;
  addError.value = '';
  const captureId = 'key' in record && typeof record.key === 'string' ? record.key : undefined;
  try { await startAddRule(await snapshotCapturedExchange(record, { captureId, pageUrl: record.pageUrl ?? inspectedPageUrl.value })); } catch (error) { reportAddError(error); } finally { capturePreparing.value = false; }
}

async function startAddRule(payload: PendingRule): Promise<void> {
  const state = await getState(['ajaxDataList']);
  const list: AjaxDataListObject[] = state.ajaxDataList ?? [];
  pendingRule.value = payload;
  pickGroups.value = list;
  pickGroupOpen.value = true;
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
async function addStreamInterceptor(url: string, kind: 'ws' | 'sse', connectionId?: string, pageUrl?: string): Promise<void> {
  if (capturePreparing.value || addSubmitting.value) return;
  // 有 connectionId 时只取该连接的帧：同一 URL 的多条连接不该混进同一条规则
  const lines = kind === 'ws'
    ? wsFrames.value
      .filter((f) => (connectionId ? f.connectionId === connectionId : f.url === url))
      .map((f) => `${f.direction === 'send' ? '>' : '<'} ${f.body}`)
    : sseEvents.value
      .filter((e) => (connectionId ? e.connectionId === connectionId : e.url === url))
      .flatMap((e) => [`event: ${e.eventName}`, ...e.body.split('\n').map((line) => `data: ${line}`), '', '']);
  capturePreparing.value = true;
  addError.value = '';
  try {
    const snapshot = await snapshotCapturedExchange({ request: { url, method: '', headers: [], queryString: [] }, response: { status: '', headers: [{ name: 'content-type', value: kind === 'ws' ? 'websocket' : 'text/event-stream' }] }, cachedContent: lines.join('\n'), requestHeadersKnown: false, requestBodyAvailability: 'unavailable' }, { family: kind, captureId: connectionId, pageUrl: pageUrl ?? inspectedPageUrl.value });
    await startAddRule(snapshot);
  } catch (error) { reportAddError(error); } finally { capturePreparing.value = false; }
}

/** 面板里的短提示，2.5s 后自动消失 */
const sidePanelTip = ref('');
let sidePanelTimer: ReturnType<typeof setTimeout> | null = null;
function setSidePanelTip(text: string): void {
  sidePanelTip.value = text;
  if (sidePanelTimer) clearTimeout(sidePanelTimer);
  sidePanelTimer = setTimeout(() => { sidePanelTip.value = ''; }, 2500);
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
  sidePanelVisible.value = visible;
  if (withTip) setSidePanelTip(visible ? t('sidePanelOpened') : t('sidePanelClosed'));
}
</script>

<style lang="scss">
.un-capture-summary { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 0 12px; padding: 10px 12px; border: 1px solid var(--at-border); border-radius: 8px; background: var(--at-surface-2); }
.un-capture-summary code { min-width: 0; overflow-wrap: anywhere; }
.un-capture-summary small { flex-basis: 100%; }
.un-capture-label { display: block; margin-top: 14px; }
.un-capture-label > span { display: block; margin-bottom: 6px; }
.un-capture-conditions { margin-top: 16px; padding: 12px; border: 1px solid var(--at-border); border-radius: 8px; }
.un-capture-section-head { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.un-capture-section-head small, .un-capture-candidate small { color: var(--at-text-2); font-size: 12px; }
.un-capture-candidate { display: flex; align-items: flex-start; gap: 8px; padding: 7px 0; cursor: pointer; }
.un-capture-candidate input, .un-capture-ack input { margin-top: 3px; accent-color: var(--at-accent); }
.un-capture-candidate code { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.un-capture-conflict { margin-top: 14px; padding: 12px; border: 1px solid var(--at-warning); border-radius: 8px; background: var(--at-surface-2); }
.un-capture-ack { display: flex; align-items: flex-start; gap: 8px; margin-top: 8px; }
.un-capture-resolutions { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
</style>
