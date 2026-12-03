/**
 * 注入到页面 MAIN world 的拦截引擎。
 * 底层使用 vendored 的 AjaxInterceptor（lib/ajaxInterceptor），
 * 扩展特有的规则语义集中在一个拦截器里：URL 匹配、字符串函数执行（含 Mock.js）、
 * 请求改写、status 改写、非 200 强制 200。
 *
 * 该脚本以 unlisted script 由 content script 手动注入，不使用任何扩展 API。
 */

import {
  AjaxInterceptor,
  bytesToBase64,
  looksLikeStreamText,
  parseSseEvents,
  parseUrlParams,
  toText,
  type AjaxRequest,
  type AjaxResponse,
  type Interceptor,
  type MockConnectionController,
} from '../lib/ajaxInterceptor';
import type { AjaxDataListObject, DefaultInterfaceObject } from '../types';
import { base64ToBlob } from '../lib/ajaxInterceptor/utils/encoding';
import { captureInterceptor, captureStreamingSse, emit as emitCapture, startNetworkCapture, stopNetworkCapture } from '../lib/networkCapture';
import { matchPageUrl, matchRuleUrl } from '../utils/rules/match';
import { matchFilters, queryOf, splitFilters, type FilterSubject } from '../utils/rules/filter';
import { groupMatchesPage } from '../utils/rules/groupScope';
import { ruleKindOf, type RuleKind } from '../utils/rules/kind';
import { normalizeRule } from '../utils/rules/variant';
import { pickVariant } from '../utils/rules/variantPick';

interface FuncArgs {
  method?: string;
  /** 被拦截请求的完整 URL（含查询串）：mock 数据常按 id 之类生成，必须能拿到 */
  url?: string;
  /** 请求头（大小写保留原样，另提供小写查找函数） */
  headers?: Record<string, string>;
  payload?: {
    queryStringParameters: Record<string, string>;
    requestPayload: unknown;
  };
  /** 真实响应原文（改写前），可用于「在真实数据上加工」 */
  originalResponse?: string;
  [key: string]: unknown;
}

interface RuleContext {
  matched?: DefaultInterfaceObject;
  replacementStatusCode?: string;
  /** 传输层类型：fetch / xhr / eventsource / websocket（由引擎写入，拦截器只读） */
  transport?: string;
}

const state = {
  ajaxToolsSwitchOn: true,
  ajaxToolsSwitchOnNot200: true,
  ajaxToolsCaptureOn: false,
  ajaxDataList: [] as AjaxDataListObject[],
};

/**
 * mock 流连接注册表：引擎在 mock 连接建立时把控制句柄交过来。
 * U-Network 面板通过 `window.__ajaxToolsMockWs` 桥接进来，手动发送 / 推送帧。
 * 真实连接不在表里 —— 外部驱动真实 socket 没有语义。
 */
const mockConnections = new Map<string, MockConnectionController>();

/** 流捕获上报：由 ajaxInterceptor 的 EventSource/WebSocket 引擎调用（真实连接与 mock 都走这里） */
const ajaxInterceptor = AjaxInterceptor.create({
  onStreamEvent: (event) => emitCapture(event),
  onMockConnection: (connectionId, controller) => { mockConnections.set(connectionId, controller); },
  // fetch 的流式 SSE 不经过改写链，必须单独挂回去，否则捕获面板里看不到这类请求
  onStreamResponse: (info) => captureStreamingSse(info.response, info.url),
});

/**
 * 页面桥：面板用 devtools.inspectedWindow.eval 调到这里。
 * 只做转发，不含业务逻辑；返回值必须是可序列化的简单类型。
 *
 * 注意：**必须在 bootstrap 里挂到 window**（不能写在模块顶层）。
 * 模块顶层赋值会在重复注入时被第二份脚本覆盖 —— 那一刻第二份的注册表是空的，
 * 而真正在跑的是第一份的拦截器，桥接就会指向一张永远空着的表。
 */
const mockWsBridge = {
  list: () => [...mockConnections.keys()],
  has: (connectionId: string) => mockConnections.has(connectionId),
  send: (connectionId: string, data: string) => mockConnections.get(connectionId)?.send(data) ?? false,
  push: (connectionId: string, data: string) => mockConnections.get(connectionId)?.push(data) ?? false,
  close: (connectionId: string) => {
    const controller = mockConnections.get(connectionId);
    if (!controller) return false;
    controller.close();
    mockConnections.delete(connectionId);
    return true;
  },
};

/* ---------------- 工具函数（带缓存，避免每次请求重复编译） ---------------- */

/** 缓存函数编译结果：规则文本在两次 storage 更新之间不变，重复 new Function 是纯浪费 */
const fnCache = new Map<string, (args: any) => unknown>();
function compileFn(code: string): (args: any) => unknown {
  let fn = fnCache.get(code);
  if (!fn) {
    fn = new Function('args', code) as (args: any) => unknown;
    fnCache.set(code, fn);
  }
  return fn;
}

/** 若文本是合法 JSON 则原样返回；否则当作 JS 函数体执行（支持 Mock.js、args） */
function getOverrideText(responseText: string, args: FuncArgs, toJson = false): string | Record<string, unknown> {
  let overrideText: string | Record<string, unknown> = responseText;
  try {
    JSON.parse(responseText);
  } catch {
    try {
      const returnText = compileFn(responseText)(args);
      // 用 undefined 判断而不是真假值：return null / return 0 / return '' 都是合法返回值，
      // 用 if (returnText) 会把它们当成「没返回」，静默回落成函数源码字符串。
      if (returnText !== undefined) {
        overrideText = typeof returnText === 'object'
          ? JSON.stringify(returnText)
          : String(returnText);
      }
    } catch (e) {
      console.error('[Ajax Tools] Executing your function reports an error\n', e);
    }
  }
  if (toJson) {
    try {
      overrideText = JSON.parse(overrideText as string);
    } catch {
      overrideText = {};
    }
  }
  return overrideText;
}

function executeStringFunction(stringFunction: string, args: unknown): unknown {
  try {
    return compileFn(stringFunction)(args);
  } catch {
    return stringFunction;
  }
}

/** 二进制 Blob 获取：经 content → background 从 IDB 读，结构化克隆回传 */
let blobReqSeq = 0;
const blobPending = new Map<number, (blob: Blob | null) => void>();
/**
 * 二进制文件缓存：规则命中时需**同步**拿到 Blob（请求拦截链是同步的），
 * 所以规则变更时预取到内存。以前是“用后即删”，同一条规则第二次请求就取不到文件了。
 */
const blobCache = new Map<string, { blob: Blob; at: number }>();
const blobInflight = new Set<string>();
const BLOB_TTL = 5 * 60 * 1000;

/** 读缓存（不消费），过期视为未命中 */
function peekBlob(key: string): Blob | null {
  const entry = blobCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > BLOB_TTL) {
    blobCache.delete(key);
    return null;
  }
  return entry.blob;
}
/** 清理过期缓存 + 已不在规则里的 key */
function pruneBlobCache(keep?: Set<string>): void {
  const now = Date.now();
  for (const [key, entry] of blobCache) {
    if (now - entry.at > BLOB_TTL || (keep && !keep.has(key))) blobCache.delete(key);
  }
}

function getBlob(key: string): Promise<Blob | null> {
  const cached = peekBlob(key);
  if (cached) return Promise.resolve(cached);
  const requestId = ++blobReqSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { blobPending.delete(requestId); resolve(null); }, 5000);
    blobPending.set(requestId, (blob) => { clearTimeout(timer); resolve(blob); });
    window.postMessage({ type: 'ajaxTools_blob_request', key, requestId }, '*');
  });
}

/** 后台补缓存（幂等）：命中规则但缓存未就绪时调用，下一次请求即可用 mock */
function ensureBlob(key: string): void {
  if (peekBlob(key) || blobInflight.has(key)) return;
  blobInflight.add(key);
  void getBlob(key).then((blob) => {
    blobInflight.delete(key);
    if (blob) blobCache.set(key, { blob, at: Date.now() });
  });
}

window.addEventListener('message', (event: MessageEvent) => {
  const data = event.data;
  if (data?.type !== 'ajaxTools_blob_response') return;
  const resolve = blobPending.get(data.requestId);
  if (!resolve) return;
  blobPending.delete(data.requestId);
  // content 传的是 base64 字符串（二进制跨 world 会丢类型），这里解码重建 Blob
  resolve(typeof data.base64 === 'string' ? base64ToBlob(data.base64, data.mime) : null);
});

/** 归一化规则列表：外部数据/旧版本可能不是数组，避免 .flatMap 抛错导致所有拦截失效 */
function normalizeList(value: unknown): AjaxDataListObject[] {
  return Array.isArray(value) ? value as AjaxDataListObject[] : [];
}

/** 扁平化后的规则带上所属分组：组规则（页面范围 / 页面筛选）要与引擎共用同一份判定 */
interface FlatRule {
  rule: DefaultInterfaceObject;
  group: AjaxDataListObject;
}

/** 分组 → 扁平规则列表（预取与匹配共用，避免两处各写一遍 flatMap） */
function flattenRules(value: unknown): FlatRule[] {
  return normalizeList(value).flatMap((group) => (
    Array.isArray(group?.interfaceList)
      ? group.interfaceList.map((rule) => ({ rule, group }))
      : []
  ));
}

/** 预取规则里所有 binaryKey 到内存：请求拦截链是同步的，取不到就只能等下一次请求 */
function prefetchBinaryRules(input: unknown): void {
  const keys = flattenRules(input)
    .map(({ rule }) => rule.binaryKey)
    .filter((key): key is string => !!key);
  pruneBlobCache(new Set(keys));
  for (const key of keys) ensureBlob(key);
}

/** 规则列表缓存：仅当 ajaxDataList 被替换时重建（引用变化即失效） */
let cachedListRef: AjaxDataListObject[] | null = null;
let cachedFlatList: FlatRule[] = [];

function getFlatRules(): FlatRule[] {
  if (cachedListRef !== state.ajaxDataList) {
    cachedListRef = state.ajaxDataList;
    cachedFlatList = flattenRules(state.ajaxDataList);
  }
  return cachedFlatList;
}

/** 传输层 → 筛选条件里的「协议」值 */
function protocolOf(request: AjaxRequest): string {
  const transport = (request.meta as RuleContext | undefined)?.transport;
  if (transport === 'websocket') return 'ws';
  if (transport === 'eventsource') return 'sse';
  if (transport === 'xhr') return 'xhr';
  if (transport === 'fetch') return 'fetch';
  return 'http';
}

/** 请求上下文 → 筛选求值 subject */
function subjectOfRequest(request: AjaxRequest): FilterSubject {
  return {
    url: request.url,
    method: request.method,
    protocol: protocolOf(request),
    headers: request.headers,
    body: request.body,
    query: (request.params as Record<string, unknown> | undefined) ?? queryOf(request.url),
  };
}

/**
 * 统一的规则匹配：HTTP 规则与 sse/ws 流规则走同一份匹配逻辑。
 * 生效条件（缺一不可）：
 *   全局开关（上游已判）
 *   → 组页面正则 + 组级筛选（页面 URL）
 *   → 条目页面正则
 *   → request 命中被拦截的 URL
 *   → 方法命中
 *   → 条目筛选条件（请求侧；status 条件在响应阶段判）
 */
function getMatchedInterface(request: AjaxRequest): DefaultInterfaceObject | undefined {
  try {
    const pageUrl = location.href;
    const subject = subjectOfRequest(request);
    const hit = getFlatRules().find(({ rule, group }) => {
      if (rule.open === false) return false;
      // 组规则：页面正则 + 组级筛选（与主面板「未匹配分组」共用 groupMatchesPage）
      if (!groupMatchesPage(group, pageUrl)) return false;
      if (!matchPageUrl(rule.pageUrlFilter, pageUrl)) return false;
      if (!matchRuleUrl(rule, request.url)) return false;
      const requestFilters = splitFilters(rule.filters).request;
      if (requestFilters.length && !matchFilters(requestFilters, subject, rule.filterMode)) return false;
      // 流规则（sse/ws）没有 method 语义，不参与 matchMethod 过滤（二进制规则仍按 method 过滤）。
      // 判定统一走 ruleKindOf，和弹窗/徽标显示的类型永远一致。
      const kind = ruleKindOf(rule);
      if (kind === 'sse' || kind === 'ws') return true;
      return !rule.matchMethod || rule.matchMethod === request.method.toUpperCase();
    });
    if (!hit) return undefined;
    return applyVariant(hit.rule, subject);
  } catch (error) {
    console.error('[Ajax Tools] getMatchedInterface error:', error, request.url, request.method);
    return undefined;
  }
}

/**
 * 把选中的响应变体铺回规则对象。
 *
 * 为什么不改造下游：下游（流 mock / 二进制 / 响应体 / 状态码）都读规则的扁平字段，
 * 在这里一次性覆盖成变体的值，下游一行都不用动，也就不会漏改某条链路。
 * 变体全部不命中时返回 undefined，等价于「这条规则这次不生效」。
 */
function applyVariant(
  rule: DefaultInterfaceObject,
  subject: ReturnType<typeof subjectOfRequest>,
): DefaultInterfaceObject | undefined {
  const normalized = normalizeRule(rule);
  const variant = pickVariant(normalized.responses, subject);
  if (!variant) return undefined;
  return {
    ...rule,
    responseText: variant.responseText,
    language: variant.language,
    streamKind: variant.streamKind,
    sseKeepOpen: variant.sseKeepOpen,
    binaryKey: variant.binaryKey,
    binaryMeta: variant.binaryMeta,
    // 变体级状态码优先，未设置则沿用规则级（兼容老数据）
    replacementStatusCode: variant.statusCode || rule.replacementStatusCode,
    // 响应头覆写：变体没写就沿用规则级
    headers: variant.responseHeaders || rule.headers,
  };
}

/**
 * 解析 "k: v" 多行文本为对象。
 * 用换行分隔（不是逗号）：header 值里可能含逗号（Accept、Cookie）。
 */
function parseHeaderText(text: string | undefined): Record<string, string> | null {
  if (!text || !text.trim()) return null;
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (key) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 请求头归一化：引擎里 headers 可能是对象、数组或 Headers 实例，统一成小写键的对象。
 * 函数体里写 args.headers['x-token'] 必须稳定可用，不能因大小写不同取不到。
 */
function normalizeHeaders(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry)) out[String(entry[0]).toLowerCase()] = String(entry[1] ?? '');
      else if (entry && typeof entry === 'object') {
        const name = (entry as { name?: string }).name;
        if (name) out[name.toLowerCase()] = String((entry as { value?: unknown }).value ?? '');
      }
    }
    return out;
  }
  if (typeof (headers as Headers).forEach === 'function') {
    try {
      (headers as Headers).forEach((value, key) => { out[String(key).toLowerCase()] = String(value); });
      return out;
    } catch { /* 非 Headers，按普通对象处理 */ }
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    out[key.toLowerCase()] = String(value ?? '');
  }
  return out;
}

function kindToMethod(direction?: 'send' | 'recv'): string {
  return direction === 'send' ? 'SEND' : 'GET';
}

/**
 * 渲染流规则的响应文本。
 * SSE 帧（data:/event:）与 WS 帧（< / >）是协议文本，不能当 JS 函数体执行；
 * 其它情况沿用统一规则：合法 JSON 原样返回，否则按函数体执行（支持 Mock.js / args）。
 */
function renderStreamText(
  rule: DefaultInterfaceObject,
  url: string,
  direction: 'send' | 'recv' = 'recv',
  payload?: string,
): string {
  const text = rule.responseText || '';
  if (!text) return '';
  if (looksLikeStreamText(text)) return text;
  const args: FuncArgs = {
    method: kindToMethod(direction),
    payload: { queryStringParameters: parseUrlParams(url), requestPayload: direction === 'send' ? (payload ?? null) : null },
    originalResponse: text,
    requestUrl: url,
  };
  return String(getOverrideText(text, args));
}

/** 流规则 → 声明式 mock（引擎据此物化事件流，不发真实连接） */
function buildStreamMock(rule: DefaultInterfaceObject, kind: 'sse' | 'ws', url: string) {
  return {
    kind,
    data: renderStreamText(rule, url),
    status: Number(rule.replacementStatusCode) || 200,
    // SSE：默认发完即结束（避免页面一直 loading）；WS 连接保持到页面主动 close
    keepOpen: kind === 'sse' ? rule.sseKeepOpen === true : true,
    headers: kind === 'sse' ? { 'content-type': 'text/event-stream' } : undefined,
    onSend: kind === 'ws' ? (payload: string) => renderStreamText(rule, url, 'send', payload) : undefined,
  } as const;
}

/** mock SSE 落到 fetch/XHR 时的连接序号：一次请求一条流，帧按它归组 */
let mockSseSeq = 0;

/**
 * mock 命中后补一条捕获事件：mock 不走真实网络，捕获链看不到它，
 * 面板会出现“规则生效了但抓包列表是空的”。EventSource / WebSocket 由库内引擎自行上报，这里跳过。
 */
function reportMockToCapture(request: AjaxRequest, mock: NonNullable<AjaxRequest['mock']>): void {
  const transport = (request.meta as RuleContext | undefined)?.transport;
  if (transport === 'eventsource' || transport === 'websocket') return;
  if (mock.kind === 'sse') {
    const connectionId = `sse-mock-${++mockSseSeq}`;
    for (const frame of parseSseEvents(toText(mock.data))) {
      emitCapture({ kind: 'sse', url: request.url, connectionId, eventName: frame.event, body: frame.data });
    }
    return;
  }
  if (mock.kind === 'binary' && mock.data instanceof Blob) {
    const blob = mock.data;
    void blob.arrayBuffer().then((buffer) => {
      emitCapture({
        kind: 'http',
        url: request.url,
        method: request.method,
        status: mock.status ?? 200,
        mime: blob.type,
        body: bytesToBase64(buffer),
        isBase64: true,
      });
    }).catch(() => { /* 读取失败就不上报 */ });
  }
}

/* ---------------- 核心拦截器：承载扩展全部语义 ---------------- */

const rulesInterceptor: Interceptor = {
  id: 'ajax-tools-rules',
  priority: 0,

  request(request: AjaxRequest): AjaxRequest {
    if (!state.ajaxToolsSwitchOn) return request;

    // 保留引擎写入的 transport（fetch/xhr/eventsource/websocket），规则上下文叠加在其上
    const context: RuleContext = { ...(request.meta as RuleContext), matched: undefined };
    request.meta = context;

    const matched = getMatchedInterface(request);
    if (!matched) return request;
    context.matched = matched;

    // 规则类型只判定一次，下面各分支复用（视图层徽标用的是同一份 ruleKindOf）
    const kind: RuleKind = ruleKindOf(matched);

    // 流规则（sse/ws）：声明式 mock，引擎按各自协议物化，不发真实连接。
    // 这是唯一给流规则打补丁的地方 —— fetch / XHR / EventSource / WebSocket 四条链路共用。
    if (kind === 'sse' || kind === 'ws') {
      const transport = context.transport;
      const compatible = kind === 'ws'
        ? transport === 'websocket'
        : transport !== 'websocket';
      if (!compatible) {
        context.matched = undefined;
        return request;
      }
      request.mock = buildStreamMock(matched, kind, request.url);
      reportMockToCapture(request, request.mock);
      // mock 是最终结果，response() 会直接放行，无需再记 status
      return request;
    }

    // 二进制文件规则：命中后直接把 IDB 里的文件当响应体（声明式 mock，四条链路通用）
    const binaryKey = matched.binaryKey;
    if (kind === 'binary' && binaryKey) {
      const blob = peekBlob(binaryKey);
      context.replacementStatusCode = matched.replacementStatusCode;
      if (blob) {
        request.mock = {
          kind: 'binary',
          data: blob,
          status: Number(matched.replacementStatusCode) || 200,
          headers: { 'content-type': blob.type || 'application/octet-stream' },
        };
        reportMockToCapture(request, request.mock);
        return request;
      }
      // 缓存未就绪（刚加规则 / 已过期）：本次放行真实请求，后台补缓存，下次命中
      ensureBlob(binaryKey);
      return request;
    }

    const { replacementUrl, replacementMethod, headers, requestPayloadText, replacementStatusCode } = matched;

    if (replacementUrl) request.url = replacementUrl;
    if (replacementMethod) request.method = replacementMethod;

    if (headers) {
      const override = getOverrideText(headers, {
        method: request.method,
        payload: { queryStringParameters: request.params ?? parseUrlParams(request.url), requestPayload: request.body },
      } as FuncArgs, true) as Record<string, string>;
      request.headers = { ...request.headers, ...override };
    }

    if (requestPayloadText) {
      const method = String(request.method).toUpperCase();
      if (['GET', 'HEAD'].includes(method)) {
        const newUrl = executeStringFunction(requestPayloadText, {
          requestUrl: request.url,
          queryStringParameters: parseUrlParams(request.url),
        });
        if (typeof newUrl === 'string') request.url = newUrl;
      } else {
        request.body = executeStringFunction(requestPayloadText, request.body);
      }
    }

    if (replacementStatusCode) context.replacementStatusCode = replacementStatusCode;
    return request;
  },

  response(response: AjaxResponse): AjaxResponse {
    const originRequest = response.meta?.request as AjaxRequest | undefined;
    // mock 响应已是最终结果（流规则、或拦截器直接声明的 mock），不再二次改写
    if (originRequest?.mock) return response;

    const requestMeta = originRequest?.meta as RuleContext | undefined;
    const matched = requestMeta?.matched;
    const replacementStatusCode = requestMeta?.replacementStatusCode;

    if (!matched) return response;

    // status 筛选只能在拿到响应后判定：不满足则整条规则放行（不改状态码也不改 body）
    const statusFilters = splitFilters(matched.filters).response;
    if (statusFilters.length && !matchFilters(statusFilters, {
      url: response.url,
      method: originRequest?.method,
      status: Number(response.status),
      protocol: 'http',
    }, matched.filterMode)) {
      return response;
    }

    // 状态码改写独立于响应体：即使 responseText 为空（纯改 status / Non-200 场景）也要生效
    if (state.ajaxToolsSwitchOnNot200 && response.status !== 200) {
      response.status = 200;
    }
    if (replacementStatusCode) {
      response.status = Number(replacementStatusCode);
    }

    // 二进制规则命中时已在请求阶段声明 mock，这里走不到；缓存未命中则放行真实响应，只改状态码
    if (matched.binaryKey) return response;

    // 响应头覆写：变体的 responseHeaders 形如 "content-type: application/json"
    const overrideHeaders = parseHeaderText(matched.headers);
    if (overrideHeaders) {
      response.headers = { ...response.headers, ...overrideHeaders };
    }

    // 没有响应体内容时，只改状态码，不动 body
    if (!matched.responseText) return response;

    const originalResponse = typeof response.data === 'string'
      ? response.data
      : JSON.stringify(response.data ?? '');
    const funcArgs: FuncArgs = {
      method: originRequest?.method,
      // 函数体里没有 location 语义：把被拦截的请求 URL 明确传进去
      url: response.url || originRequest?.url,
      headers: normalizeHeaders(originRequest?.headers),
      payload: {
        queryStringParameters: originRequest?.params ?? parseUrlParams(response.url),
        requestPayload: originRequest?.body,
      },
      originalResponse,
    };

    const overrideText = getOverrideText(matched.responseText, funcArgs) as string;
    response.data = overrideText;

    console.groupCollapsed(
      `%cMatched Response modified：${matched.request}`,
      'background-color: #108ee9; color: white; padding: 4px',
    );
    console.info('%cOriginal Request Url：', 'background-color: #ff8040; color: white;', response.url);
    try {
      console.info('%cModified Response Payload：', 'background-color: #ff5500; color: white;', JSON.parse(overrideText));
    } catch {
      console.info('%cModified Response Payload：', 'background-color: #ff5500; color: white;', overrideText);
    }
    console.groupEnd();

    return response;
  },
};

// 捕获拦截器 priority=100，先于规则拦截器执行，拿到的是 mock 改写前的原始响应
ajaxInterceptor.addInterceptor(captureInterceptor);
ajaxInterceptor.addInterceptor(rulesInterceptor);

/* ---------------- 生命周期 ---------------- */

function applyHook(): void {
  // 一个开关统一控制四条链路：fetch / XHR / EventSource / WebSocket。
  // 关键：U-Network 录制与「拦截开关」解耦 —— 只要任一开启就保持引擎运行，
  // 否则关掉拦截后录制会一起失效（U-Network 里表现为“点了录制却抓不到”）。
  const captureOn = state.ajaxToolsCaptureOn === true;
  if (state.ajaxToolsSwitchOn || captureOn) {
    if (!ajaxInterceptor.isStarted()) ajaxInterceptor.start();
  } else if (ajaxInterceptor.isStarted()) {
    ajaxInterceptor.stop();
  }
}

function onPageMessage(event: MessageEvent): void {
  const data = event.data;
  if (data?.type === 'ajaxTools' && data?.to === 'pageScript') {
    (state as unknown as Record<string, unknown>)[data.key] = data.value;
    if (data.key === 'ajaxDataList') {
      prefetchBinaryRules(data.value as AjaxDataListObject[]);
    }
    if (data.key === 'ajaxToolsCaptureOn') {
      const on = data.value === true;
      if (on) startNetworkCapture(location.hostname);
      else stopNetworkCapture();
      // 捕获开关也可能独立于拦截开关切换：同步引擎启停
      applyHook();
    }
  }
  applyHook();
}

/** 所有副作用集中在 bootstrap：幂等闸门在这个函数外围，第二份脚本连监听都挂不上 */
function bootstrap(): void {
  // 只有「活着的那一份」才暴露桥接，重复注入的副本不会覆盖它
  (window as unknown as { __ajaxToolsMockWs?: typeof mockWsBridge }).__ajaxToolsMockWs = mockWsBridge;
  window.addEventListener('message', onPageMessage);
  applyHook();
  // 主动报就绪：content 收到后同步初始规则/开关状态，避免 load 事件竞态导致规则丢失
  window.postMessage({ type: 'ajaxTools', to: 'content', action: 'ready' }, '*');
}

export default defineUnlistedScript(() => {
  // 幂等保护：同一页面只允许一个拦截引擎。
  // 重复注入会叠出多层 patch（互相覆盖构造器、mock 走两遍、捕获重复上报、开关关不干净），
  // 历史上一大半“链路时好时坏”都源于此，这里从入口一次性堵死。
  const guard = window as unknown as { __ajaxToolsPageScript?: boolean };
  if (guard.__ajaxToolsPageScript) {
    console.warn('[Ajax Tools] pageScript 已注入，跳过重复初始化');
    return;
  }
  guard.__ajaxToolsPageScript = true;
  bootstrap();
});
