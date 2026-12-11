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
import type { AjaxDataListObject, DefaultInterfaceObject, ResponseStrategy } from '../types';
import { base64ToBlob } from '../lib/ajaxInterceptor/utils/encoding';
import { captureConnectionId, captureInterceptor, captureStreamingSse, emit as emitCapture, startNetworkCapture, stopNetworkCapture } from '../lib/networkCapture';
import { queryOf, splitFilters, type FilterSubject } from '../utils/rules/filter';
import { type RuleMatchContext, filtersPassAtResponse, selectRuleAtResponse, selectRuleVerdict } from '../utils/rules/select';
import { ruleKindOf, type RuleKind } from '../utils/rules/kind';
import { binaryKeysOf, inferResponseStrategy, normalizeRule } from '../utils/rules/variant';
import { pickRequestVariant, pickVariant } from '../utils/rules/variantPick';
import type { RequestVariant } from '../types';
import { parseStatusCode } from '../utils/rules/status';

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
  bodyUnavailable?: boolean;
  /**
   * 请求阶段做选择用的完整上下文。
   * 推迟判定的规则最终没命中时，要用它按「请求侧 + status」重新选一次，
   * 找回本来就该生效的那条规则。现场重建会偏离当时的真相：
   * URL 可能被别的规则改写过，pageUrl 也可能已经变了。
   * 其中的 subject 同样用于**重放请求侧条件**：拦截器改写过 headers 之后，
   * 现场重建出来的 subject 与判定当时用的不是同一份。
   */
  matchContext?: RuleMatchContext;
  /**
   * true = 请求侧条件没过、但 any 模式下 status 还可能翻盘，规则要等响应才能定夺。
   * 此时请求阶段不做任何改写（URL / 方法 / 请求头 / 请求体 / mock 全部跳过）。
   */
  deferred?: boolean;
  /** 双通道：本次请求通道是否生效（总开关开 + 有开启且命中的请求变体） */
  requestChannelOn?: boolean;
  /** 双通道：本次响应通道是否生效（总开关开 + 有开启的响应变体） */
  responseChannelOn?: boolean;
  /** 双通道：本次选中的响应变体策略（决定短路 / 发真实加工） */
  responseStrategy?: ResponseStrategy;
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
  onMockConnection: (connectionId, controller) => { mockConnections.set(captureConnectionId(connectionId), controller); },
  // fetch 的流式 SSE 不经过改写链，必须单独挂回去，否则捕获面板里看不到这类请求
  onStreamResponse: (info) => {
    if (info.isSse) captureStreamingSse(info.response, info.url, true);
  },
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

/**
 * 预取规则里所有 binaryKey 到内存：请求拦截链是同步的，取不到就只能等下一次请求。
 * 必须走 binaryKeysOf：二进制引用现在挂在**变体**上，只读规则的扁平字段会漏掉全部新数据。
 */
function prefetchBinaryRules(input: unknown): void {
  const keys = flattenRules(input).flatMap(({ rule }) => binaryKeysOf(rule));
  const keep = new Set(keys);
  pruneBlobCache(keep);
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
    bodyUnavailable: (request.meta as RuleContext | undefined)?.bodyUnavailable,
    query: (request.params as Record<string, unknown> | undefined) ?? queryOf(request.url),
  };
}

/**
 * 统一的规则匹配：HTTP 规则与 sse/ws 流规则走同一份匹配逻辑，并把
 * 「本次判定是否推迟到响应阶段」一并写进 context。
 *
 * 生效条件与「命中多条时选哪条」全部在 `utils/rules/select.ts`（纯函数、可在 Node 里测）：
 *   全局开关（上游已判）
 *   → 组页面正则 + 组级筛选（页面 URL）
 *   → 条目页面正则
 *   → request 命中被拦截的 URL
 *   → 方法命中
 *   → 条目筛选条件（请求侧；status 条件在响应阶段判）
 *   → 多条命中时：URL 匹配方式越精确越优先，同精确度下已确定命中的先于待定的
 *
 * deferred=true 时 request() 必须原样放行：真实请求一旦按规则改过 URL / 方法 / 请求体，
 * 拿回来的响应就不再是「服务端真正会返回那个状态码的响应」，而 status 条件要判的正是它。
 */
function getMatchedInterface(request: AjaxRequest, context: RuleContext): DefaultInterfaceObject | undefined {
  try {
    const subject = subjectOfRequest(request);
    const matchContext: RuleMatchContext = {
      pageUrl: location.href,
      requestUrl: request.url,
      method: String(request.method ?? '').toUpperCase(),
      subject,
    };
    const hit = selectRuleVerdict(getFlatRules(), matchContext);
    if (!hit) return undefined;
    context.matchContext = matchContext;
    // deferred 直接取自选择过程：与「为什么选中它」同源，不会再出现选择器认为要推迟、
    // 而执行侧算出不推迟（或反过来）的漂移。
    context.deferred = hit.deferred;
    return applyVariant(hit.candidate.rule, subject);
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
 *
 * 注意两个方向不能混：
 * - `headers` 仍是**请求头**覆写（request() 阶段读），响应头单独走 `responseHeaders`。
 *   早期两者共用一个字段，导致「配了变体响应头，结果作为请求头发给服务端」。
 * - 状态码只认变体的 `statusCode`；老数据的规则级 replacementStatusCode 已由
 *   normalizeRule() 搬进兜底变体，这里不再回退，避免又一个隐形字段。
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
    bodyMode: variant.bodyMode,
    language: variant.language,
    streamKind: variant.streamKind,
    sseKeepOpen: variant.sseKeepOpen,
    binaryKey: variant.binaryKey,
    binaryMeta: variant.binaryMeta,
    // 执行策略必须跟着变体走：漏了它，request() 只能按响应体内容推断，
    // 用户手动选的「脚本短路 / 脚本基于真实」就会被推断结果覆盖。
    strategy: variant.strategy,
    replacementStatusCode: variant.statusCode ?? '',
    // 响应头：只给 response() 用，绝不混进 request() 读的 headers
    responseHeaders: variant.responseHeaders ?? '',
  } as DefaultInterfaceObject;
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
    // 状态码非法（空 / abc / 半截的 1）时回落 200，而不是把 NaN 交给引擎
    status: parseStatusCode(rule.replacementStatusCode) ?? 200,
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

/**
 * 把一条请求变体的改写应用到 request 上（原地修改）。
 * URL / 方法 / 请求头 / body 四类，与改造前规则级扁平字段的逻辑完全一致，
 * 只是现在数据来源从「规则」换成「选中的请求变体」。
 */
function applyRequestRewrites(request: AjaxRequest, variant: RequestVariant): void {
  const { replacementUrl, replacementMethod, headers, requestPayloadText } = variant;
  const urlBefore = request.url;
  if (replacementUrl) request.url = replacementUrl;
  if (replacementMethod) request.method = replacementMethod;

  if (headers) {
    const override = getOverrideText(headers, {
      method: request.method,
      payload: { queryStringParameters: request.params ?? parseUrlParams(request.url), requestPayload: request.body },
    } as FuncArgs, true) as Record<string, string>;
    request.headers = { ...normalizeHeaders(request.headers), ...normalizeHeaders(override) };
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

  // URL 变了就重算 query：否则 `request.params` 还是改前的值，
  // 后续「按改后请求选响应变体」会看到旧参数，链式场景（改 userId → 按新 userId 分流）失效。
  if (request.url !== urlBefore) request.params = parseUrlParams(request.url);
}

/**
 * 响应变体 -> 声明式 mock（请求阶段短路，不发真实请求）。
 * static：响应体是数据，原样物化；script：无 originalResponse，执行脚本生成数据。
 * 状态码 / 响应头都在这里一并写入，因为 mock 响应不经过 response()。
 */
function buildResponseMock(
  matched: DefaultInterfaceObject,
  strategy: 'static' | 'script',
  url: string,
): NonNullable<AjaxRequest['mock']> {
  const args: FuncArgs = {
    method: matched.replacementMethod || undefined,
    url,
    headers: {},
    payload: {
      queryStringParameters: parseUrlParams(url),
      requestPayload: undefined,
    },
  };
  // script 短路：执行函数体，但 originalResponse 不存在（不传）
  const data = strategy === 'script'
    ? String(getOverrideText(matched.responseText ?? '', args))
    : String(getOverrideText(matched.responseText ?? '', args));
  const headers = parseHeaderText((matched as { responseHeaders?: string }).responseHeaders) ?? {};
  // 短路物化没有真实响应可继承 content-type：显式配置优先，否则按内容推断。
  // 不推断的话静态 JSON 会被浏览器当 text/plain，调用方读 response.json() 仍可用但
  // 依赖 content-type 的逻辑（下载、日志、某些库）会判错。
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
    headers['content-type'] = inferContentType(data);
  }
  return {
    kind: 'text',
    data,
    status: parseStatusCode(matched.replacementStatusCode) ?? 200,
    headers,
  };
}

/** 按响应体内容推断 content-type（短路物化时用） */
function inferContentType(data: string): string {
  const text = data.trim();
  if (!text) return 'text/plain; charset=utf-8';
  if (/^[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return 'application/json; charset=utf-8';
    } catch {
      /* 不是合法 JSON，落回文本 */
    }
  }
  return 'text/plain; charset=utf-8';
}

const rulesInterceptor: Interceptor = {
  id: 'ajax-tools-rules',
  priority: 0,

  request(request: AjaxRequest): AjaxRequest {
    if (!state.ajaxToolsSwitchOn) return request;

    // 保留引擎写入的 transport（fetch/xhr/eventsource/websocket），规则上下文叠加在其上
    const context: RuleContext = { ...(request.meta as RuleContext), matched: undefined };
    request.meta = context;

    const matched = getMatchedInterface(request, context);
    if (!matched) return request;
    context.matched = matched;

    // 双通道判定：老数据由 normalizeRule 补齐（有请求改写字段→请求通道开，响应通道默认开）。
    // 必须先归一化再读开关与请求变体：老规则这两个字段根本不存在。
    const normalizedMatched = normalizeRule(matched);
    const responseChannelOn = normalizedMatched.responseModifyOn !== false;
    const requestChannelOn = normalizedMatched.requestModifyOn === true && !!normalizedMatched.requestVariants?.length;
    context.responseChannelOn = responseChannelOn;
    context.requestChannelOn = requestChannelOn;

    // 推迟判定：本阶段一条改写都不做，等 response() 用真实状态码定夺。
    // 状态码改写属于响应阶段的数据，照常记下，否则「只把 404 伪造成 200」的规则会落空。
    if (context.deferred) {
      context.replacementStatusCode = matched.replacementStatusCode;
      return request;
    }

    // ── 请求通道：按原始请求选请求变体并改写 ──
    // 选变体必须在任何改写之前（subjectOfRequest 取当前 url/method/headers/body）。
    if (requestChannelOn) {
      const originalSubject = subjectOfRequest(request);
      // 取归一化后的请求变体：老数据没有这个数组，靠 normalizeRule 从扁平字段补出来
      const requestVariant = pickRequestVariant(normalizeRule(matched).requestVariants, originalSubject);
      if (requestVariant) applyRequestRewrites(request, requestVariant);
    }

    // 规则类型只判定一次，下面各分支复用（视图层徽标用的是同一份 ruleKindOf）
    const kind: RuleKind = ruleKindOf(matched);

    // 响应通道关：流/二进制也不再物化，放行真实连接（「全关即透传」）
    if (!responseChannelOn) {
      context.replacementStatusCode = undefined;
      return request;
    }

    // 流规则（sse/ws）：声明式 mock，引擎按各自协议物化，不发真实连接。
    // 这是唯一给流规则打补丁的地方 —— fetch / XHR / EventSource / WebSocket 四条链路共用。
    if (kind === 'sse' || kind === 'ws') {
      const transport = context.transport;
      const compatible = kind === 'ws'
        ? transport === 'websocket'
        : transport !== 'websocket';
      if (!compatible) {
        context.matched = undefined;
        context.responseChannelOn = false;
        return request;
      }
      request.mock = buildStreamMock(matched, kind, request.url);
      reportMockToCapture(request, request.mock);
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
          status: parseStatusCode(matched.replacementStatusCode) ?? 200,
          headers: { 'content-type': blob.type || 'application/octet-stream' },
        };
        reportMockToCapture(request, request.mock);
        return request;
      }
      // 缓存未就绪（刚加规则 / 已过期）：本次放行真实请求，后台补缓存，下次命中
      ensureBlob(binaryKey);
      return request;
    }

    // ── 响应通道：按「改后请求」重新选响应变体（链式语义）──
    // getMatchedInterface 里那次 applyVariant 用原始 subject 选的，仅用于规则命中判定；
    // 请求改写后条件可能变化，这里用改后请求重选，作为真正生效的变体。
    const rewritten = applyVariant(matched, subjectOfRequest(request));
    if (!rewritten) {
      context.responseChannelOn = false;
      return request;
    }
    context.matched = rewritten;

    const declaredStrategy = rewritten.strategy as ResponseStrategy | undefined;
    const strategy: ResponseStrategy | undefined = declaredStrategy ?? inferResponseStrategy(rewritten.responseText);
    context.responseStrategy = strategy;

    // 规则级 status 条件：必须拿到真实响应才能判，强制走真实（忽略短路策略）。
    const hasStatusFilter = splitFilters(matched.filters).response.length > 0;

    // 短路档（static / script）：声明 mock，引擎不发真实请求；response() 会放行 mock。
    // 但带 status 条件的规则不能短路 —— 短路拿不到真实状态码，条件会永远按预期外的方式判。
    if ((strategy === 'static' || strategy === 'script') && !hasStatusFilter) {
      request.mock = buildResponseMock(rewritten, strategy, request.url);
      reportMockToCapture(request, request.mock);
      return request;
    }

    // script-real 或无策略（空响应体）：发真实请求，状态码由 response() 处理。
    if (rewritten.replacementStatusCode) context.replacementStatusCode = rewritten.replacementStatusCode;
    return request;
  },

  response(response: AjaxResponse): AjaxResponse {
    const originRequest = response.meta?.request as AjaxRequest | undefined;
    // mock 响应已是最终结果（流规则、或拦截器直接声明的 mock），不再二次改写
    if (originRequest?.mock) return response;

    const requestMeta = originRequest?.meta as RuleContext | undefined;

    // 响应通道未开（规则只改请求，或两通道全关）：真实响应一个字节都不碰，
    // 连全局「非 200 强制改 200」也豁免 —— 这是「返回真实」的核心保证。
    if (requestMeta?.responseChannelOn === false) return response;

    let matched = requestMeta?.matched;
    let replacementStatusCode = requestMeta?.replacementStatusCode;

    if (!matched) return response;

    // 条件判定收尾：请求侧条件用请求阶段存下的上下文重放，status 对着真实状态码判，
    // 两边再按 filterMode 合成一个布尔。分开各判各的是错的 —— `any` 里的 status 行
    // 永远救不回规则（选择阶段已被请求侧否掉），`all` 里则会漏判请求侧被改写后的漂移。
    const responseSubject: FilterSubject = {
      url: response.url,
      method: originRequest?.method,
      status: Number(response.status),
      protocol: 'http',
    };
    const requestSubject = requestMeta?.matchContext?.subject
      ?? (originRequest ? subjectOfRequest(originRequest) : responseSubject);
    if (!filtersPassAtResponse(matched, requestSubject, responseSubject)) {
      // 只有请求阶段被标记为「推迟判定」的规则才有资格走到这里：
      // 它的条件当时判不出结果，现在状态码已知了。
      const context = requestMeta?.deferred ? requestMeta.matchContext : undefined;
      if (!context) return response;
      // 重新选一次。推迟意味着真实请求原样发出、请求阶段什么都没改，
      // 若就此放行，另一条本该命中（条件里没有 status）的规则会整条静默失效。
      const hit = selectRuleAtResponse(getFlatRules(), context, responseSubject);
      if (!hit) return response;
      const next = applyVariant(hit.rule, context.subject);
      if (!next) return response;
      matched = next;
      replacementStatusCode = next.replacementStatusCode;
    }

    // 状态码改写独立于响应体：即使 responseText 为空（纯改 status / Non-200 场景）也要生效
    if (state.ajaxToolsSwitchOnNot200 && response.status > 0 && response.status !== 200) {
      response.status = 200;
    }
    // 只接受 200–599：Fetch Response 禁止构造 1xx；非法状态会让页面 fetch 直接抛错
    // （fetch 直接抛错 / 页面白屏），而面板里完全看不出异常。非法值按「不改」处理。
    const nextStatus = parseStatusCode(replacementStatusCode);
    if (nextStatus !== undefined) {
      response.status = nextStatus;
    }

    // 二进制规则命中时已在请求阶段声明 mock，这里走不到；缓存未命中则放行真实响应，只改状态码
    if (matched.binaryKey) return response;

    // 响应头覆写：只读变体的 responseHeaders（形如 "content-type: application/json"）。
    // 不能再回退到 matched.headers —— 那是请求头，混用会把响应头发给真实服务端。
    const overrideHeaders = parseHeaderText(
      (matched as { responseHeaders?: string }).responseHeaders,
    );
    if (overrideHeaders) {
      response.headers = { ...response.headers, ...overrideHeaders };
    }

    // 没有响应体内容时，只改状态码，不动 body
    if (matched.bodyMode === 'passthrough' || !matched.responseText && matched.bodyMode !== 'replace') return response;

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
    response.meta = { ...response.meta, bodyReplaced: true };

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
