/**
 * 注入到页面 MAIN world 的拦截引擎。
 * 底层使用 vendored 的 AjaxInterceptor（@ajax-tools/interceptor-core），
 * 扩展特有的规则语义集中在一个拦截器里：
 *   请求阶段：全局顺序选父规则 → 选请求改写方案 → 选静态 Mock；
 *             Mock 命中直接短路，否则应用请求改写后发送；
 *   响应阶段：真实响应返回后选 JS 真实响应转换方案。
 *
 * 该脚本以 unlisted script 由 content script 手动注入，不使用任何扩展 API。
 */

import {
  AjaxInterceptor,
  bytesToBase64,
  looksLikeStreamText,
  parseSseEvents,
  toText,
  type AjaxRequest,
  type AjaxResponse,
  type Interceptor,
  type MockConnectionController,
  type MockResponse,
} from '@ajax-tools/interceptor-core';
import type {
  AjaxDataListObject,
  DefaultInterfaceObject,
  RequestScheme,
  RequestScriptActions,
  ResponseVariant,
} from '../types';
import { base64ToBlob } from '@ajax-tools/interceptor-core';
import {
  captureConnectionId,
  captureInterceptor,
  captureStreamingSse,
  emit as emitCapture,
  startNetworkCapture,
  stopNetworkCapture,
} from '../utils/capture/networkCapture';
import { queryOf } from '@ajax-tools/common-utils';
import type { FilterSubject } from '@ajax-tools/rule-engine';
import {
  pickRequestScheme,
  pickStaticMock,
  pickTransform,
  selectParent,
  type RuleMatchContext,
} from '@ajax-tools/rule-engine';
import { variantKindOf } from '@ajax-tools/rule-engine';
import { binaryKeysOf } from '@ajax-tools/rule-engine';
import { hasScriptActions, isCurrentRule } from '@ajax-tools/rule-engine';
import { applyRequestActions } from '@ajax-tools/rule-engine';
import { parseStatusCode } from '@ajax-tools/rule-engine';

interface FuncArgs {
  method?: string;
  /** 原始请求的完整 URL（含查询串）：mock 数据常按 id 之类生成，必须能拿到 */
  url?: string;
  /** 实际发出的请求 URL（请求改写之后） */
  effectiveUrl?: string;
  /** 原始请求头（大小写保留原样，另提供小写查找函数） */
  headers?: Record<string, string>;
  payload?: {
    queryStringParameters: Record<string, unknown>;
    requestPayload: unknown;
  };
  /** 真实响应原文（改写前），可用于「在真实数据上加工」 */
  originalResponse?: string;
  [key: string]: unknown;
}

/**
 * 一次请求在请求阶段定下来的执行计划。
 * 请求发出时保存选中的父规则与方案：规则更新会整体替换列表，不会原地改这里的引用，
 * 所以响应阶段沿用这份引用，就是沿用“请求发出时”的规则版本。
 */
interface RulePlan {
  rule: DefaultInterfaceObject;
  /** 选中的请求改写方案（静态 Mock 命中时不执行） */
  requestScheme?: RequestScheme;
  /** 命中的静态 Mock 方案 */
  mock?: ResponseVariant;
  /** 原始出站请求快照：请求方案、静态 Mock、JS 转换的条件都对它求值 */
  subject: FilterSubject;
  /** 原始请求字段（请求改写前） */
  original: { url: string; method: string; headers: Record<string, string>; body?: unknown };
}

interface RuleContext {
  /** 传输层类型：fetch / xhr / eventsource / websocket（由引擎写入，拦截器只读） */
  transport?: string;
  bodyUnavailable?: boolean;
  pageUrl?: string;
  /** 请求阶段选定的执行计划；响应阶段据此选 JS 转换方案 */
  plan?: RulePlan;
}

type RulePhase = 'request' | 'mock' | 'transform';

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
  onMockConnection: (connectionId, controller) => {
    mockConnections.set(captureConnectionId(connectionId), controller);
  },
  // fetch 的流式 SSE 不经过改写链，必须单独挂回去，否则捕获面板里看不到这类请求
  onStreamResponse: (info) => {
    if (info.isSse) {
      captureStreamingSse(info.response, info.url, true);
    }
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
const fnCache = new Map<string, (args: unknown) => unknown>();
function compileFn(code: string): (args: unknown) => unknown {
  let fn = fnCache.get(code);
  if (!fn) {
    fn = new Function('args', code) as (args: unknown) => unknown;
    fnCache.set(code, fn);
  }
  return fn;
}

/**
 * 执行一段脚本正文。编译或运行出错时**抛出**，由调用方决定回滚——
 * 不能像以前那样失败后把脚本文本当结果继续用（那会把源码当成响应体 / 请求体发出去）。
 * 用 undefined 判断返回值：return null / 0 / '' 都是合法返回值。
 */
function runScript(code: string, args: unknown): unknown {
  return compileFn(code)(args);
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
    if (now - entry.at > BLOB_TTL || (keep && !keep.has(key))) {
      blobCache.delete(key);
    }
  }
}

function getBlob(key: string): Promise<Blob | null> {
  const cached = peekBlob(key);
  if (cached) return Promise.resolve(cached);
  const requestId = ++blobReqSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      blobPending.delete(requestId);
      resolve(null);
    }, 5000);
    blobPending.set(requestId, (blob) => {
      clearTimeout(timer);
      resolve(blob);
    });
    window.postMessage({ type: 'ajaxTools_blob_request', key, requestId }, '*');
  });
}

/** 后台补缓存（幂等）：命中规则但缓存未就绪时调用，下一次请求即可用 mock */
function ensureBlob(key: string): void {
  if (peekBlob(key) || blobInflight.has(key)) return;
  blobInflight.add(key);
  void getBlob(key).then((blob) => {
    blobInflight.delete(key);
    if (blob) {
      blobCache.set(key, { blob, at: Date.now() });
    }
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
  return Array.isArray(value) ? (value as AjaxDataListObject[]) : [];
}

/** 扁平化后的规则带上所属分组：组规则（页面范围 / 页面筛选）要与引擎共用同一份判定 */
interface FlatRule {
  rule: DefaultInterfaceObject;
  group: AjaxDataListObject;
}

/**
 * 分组 → 扁平规则列表（预取与匹配共用，避免两处各写一遍 flatMap）。
 * 旧结构的规则（没有 lanes）在这里直接滤掉：它们不按新语义解释，也不执行。
 * 顺序保持“分组从上到下、组内规则从上到下”，这就是父规则的优先级。
 */
function flattenRules(value: unknown): FlatRule[] {
  return normalizeList(value).flatMap((group) =>
    Array.isArray(group?.interfaceList)
      ? group.interfaceList.filter((rule) => isCurrentRule(rule)).map((rule) => ({ rule, group }))
      : [],
  );
}

/**
 * 预取规则里所有 binaryKey 到内存：请求拦截链是同步的，取不到就只能等下一次请求。
 * 必须走 binaryKeysOf：二进制引用挂在方案上。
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

/** 原始出站请求 → 筛选求值 subject */
function subjectOfRequest(request: AjaxRequest): FilterSubject {
  return {
    url: request.url,
    method: String(request.method ?? '').toUpperCase(),
    protocol: protocolOf(request),
    headers: request.headers,
    body: request.body,
    bodyUnavailable: (request.meta as RuleContext | undefined)?.bodyUnavailable,
    query: (request.params as Record<string, unknown> | undefined) ?? queryOf(request.url),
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
    if (key) {
      out[key] = value;
    }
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
      if (Array.isArray(entry)) {
        out[String(entry[0]).toLowerCase()] = String(entry[1] ?? '');
      } else if (entry && typeof entry === 'object') {
        const name = (entry as { name?: string }).name;
        if (name) {
          out[name.toLowerCase()] = String((entry as { value?: unknown }).value ?? '');
        }
      }
    }
    return out;
  }
  if (typeof (headers as Headers).forEach === 'function') {
    try {
      (headers as Headers).forEach((value, key) => {
        out[String(key).toLowerCase()] = String(value);
      });
      return out;
    } catch {
      /* 非 Headers，按普通对象处理 */
    }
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
 * 渲染流方案的响应文本。
 * SSE 帧（data:/event:）与 WS 帧（< / >）是协议文本，不能当 JS 函数体执行；
 * 其它情况沿用统一规则：合法 JSON 原样返回，否则按函数体执行（支持 Mock.js / args）。
 */
function renderStreamText(
  variant: Pick<ResponseVariant, 'responseText'>,
  url: string,
  direction: 'send' | 'recv' = 'recv',
  payload?: string,
): string {
  const text = variant.responseText || '';
  if (!text) return '';
  if (looksLikeStreamText(text)) return text;
  const args: FuncArgs = {
    method: kindToMethod(direction),
    payload: {
      queryStringParameters: queryOf(url),
      requestPayload: direction === 'send' ? (payload ?? null) : null,
    },
    originalResponse: text,
    requestUrl: url,
  };
  return String(runScript(text, args));
}

/** 静态内容方案没有写 content-type 时，按语言补一个 */
const MOCK_CONTENT_TYPE: Record<string, string> = {
  json: 'application/json',
  text: 'text/plain',
  'text/plain': 'text/plain',
  html: 'text/html',
  xml: 'application/xml',
  css: 'text/css',
  markdown: 'text/markdown',
};

/**
 * 由静态 Mock 方案构造声明式响应：拦截库据此短路，不发起真实请求。
 * 返回 undefined 表示这次没法 mock（二进制文件还没预取到缓存），调用方按真实请求继续。
 */
function buildMockResponse(variant: ResponseVariant, request: AjaxRequest): MockResponse | undefined {
  const kind = variantKindOf(variant);
  const status = parseStatusCode(variant.statusCode) ?? 200;
  const headers = parseHeaderText(variant.responseHeaders) ?? {};
  if (kind === 'sse' || kind === 'ws') {
    // 这是唯一给流 Mock 打补丁的地方 —— fetch / XHR / EventSource / WebSocket 四条链路共用
    return {
      kind,
      data: renderStreamText(variant, request.url),
      // 状态码非法（空 / abc / 半截的 1）时回落 200，而不是把 NaN 交给引擎
      status,
      // SSE：默认发完即结束（避免页面一直 loading）；WS 连接保持到页面主动 close
      keepOpen: kind === 'sse' ? variant.sseKeepOpen === true : true,
      headers: { ...(kind === 'sse' ? { 'content-type': 'text/event-stream' } : {}), ...headers },
      onSend: kind === 'ws' ? (payload: string) => renderStreamText(variant, request.url, 'send', payload) : undefined,
    } as const;
  }
  if (kind === 'binary') {
    const blob = variant.binaryKey ? peekBlob(variant.binaryKey) : null;
    if (!blob) {
      // 缓存未就绪（刚加规则 / 已过期）：本次放行真实请求，后台补缓存，下次命中
      if (variant.binaryKey) {
        ensureBlob(variant.binaryKey);
      }
      return undefined;
    }
    return {
      kind: 'binary',
      data: blob,
      status,
      headers: { 'content-type': blob.type || 'application/octet-stream', ...headers },
    };
  }
  const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
  return {
    kind: 'text',
    data: variant.responseText ?? '',
    status,
    headers: {
      ...(hasContentType
        ? {}
        : { 'content-type': MOCK_CONTENT_TYPE[String(variant.language ?? '').toLowerCase()] ?? 'text/plain' }),
      ...headers,
    },
  };
}

/** mock 流连接序号：一次请求一条流，帧按它归组 */
let mockSseSeq = 0;

/**
 * mock 命中后补一条捕获事件：mock 不走真实网络，捕获链看不到它，
 * 面板会出现“规则生效了但抓包列表是空的”。EventSource / WebSocket 由库内引擎自行上报，这里跳过。
 */
function reportMockToCapture(request: AjaxRequest, mock: NonNullable<AjaxRequest['mock']>): void {
  const context = request.meta as RuleContext | undefined;
  if (context?.transport === 'eventsource' || context?.transport === 'websocket') return;
  const common = {
    url: request.url,
    method: request.method,
    status: mock.status ?? 200,
    transport:
      context?.transport === 'xhr' ? ('xhr' as const) : context?.transport === 'fetch' ? ('fetch' as const) : undefined,
    pageUrl: context?.pageUrl,
  };
  if (mock.kind === 'sse') {
    const connectionId = `sse-mock-${++mockSseSeq}`;
    for (const frame of parseSseEvents(toText(mock.data))) {
      emitCapture({
        kind: 'sse',
        url: request.url,
        connectionId,
        eventName: frame.event,
        body: frame.data,
        mock: true,
      });
    }
    return;
  }
  if (mock.kind === 'binary' && mock.data instanceof Blob) {
    const blob = mock.data;
    void blob
      .arrayBuffer()
      .then((buffer) => {
        emitCapture({
          kind: 'http',
          ...common,
          mime: blob.type,
          body: bytesToBase64(buffer),
          isBase64: true,
          mock: true,
        });
      })
      .catch(() => {
        /* 读取失败就不上报 */
      });
    return;
  }
  if (mock.kind === 'text') {
    const contentType = Object.entries(mock.headers ?? {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1];
    emitCapture({ kind: 'http', ...common, mime: contentType, body: toText(mock.data), mock: true });
  }
}

/** 执行失败上报：规则行、捕获面板都要能看见是哪条规则、哪个阶段、为什么失败、结果如何 */
function reportRuleFailure(
  plan: RulePlan,
  phase: RulePhase,
  schemeId: string | undefined,
  error: unknown,
  outcome: 'rolled-back' | 'skipped',
): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[Ajax Tools] 规则执行失败（${phase}），已${outcome === 'rolled-back' ? '回滚' : '跳过'}：`, error);
  try {
    emitCapture({ kind: 'rule', url: plan.original.url, phase, message, outcome, ruleKey: plan.rule.key, schemeId });
  } catch {
    /* 捕获不可用不影响请求 */
  }
  try {
    window.postMessage(
      {
        type: 'ajaxTools',
        to: 'content',
        action: 'ruleFailure',
        url: plan.original.url,
        ruleKey: plan.rule.key,
        schemeId,
        phase,
        message,
        outcome,
      },
      '*',
    );
  } catch {
    /* 上报失败不影响请求 */
  }
}

/* ---------------- 核心拦截器：承载扩展全部语义 ---------------- */

/**
 * 应用请求改写方案。任何一步失败都回滚到本次输入快照，按原请求继续——
 * 不能把改了一半的请求发出去，也不能把异常抛给页面。
 */
function applyRequestScheme(request: AjaxRequest, context: RuleContext, plan: RulePlan, scheme: RequestScheme): void {
  const snapshot = { url: request.url, method: request.method, headers: request.headers, body: request.body };
  try {
    const actions = scheme.actions;
    if (actions?.script && hasScriptActions(actions)) {
      // 脚本只接触独立副本：FormData / 对象正文可被原地修改，浅快照无法回滚。
      if (actions.script.body && context.bodyUnavailable) throw new Error('request-body-unavailable');
      if (actions.script.body || actions.script.headers) {
        request.body = cloneScriptBody(request.body);
      }
      applyScriptActions(request, actions.script);
      const cleaned = applyRequestActions(
        { url: request.url, method: request.method, headers: normalizeHeaders(request.headers), body: request.body },
        {},
      );
      request.headers = cleaned.headers;
      if (cleaned.bodyRemoved) {
        request.body = null;
      }
    } else {
      const result = applyRequestActions(
        {
          url: request.url,
          method: String(request.method ?? ''),
          headers: normalizeHeaders(request.headers),
          body: request.body,
          bodyUnavailable: context.bodyUnavailable,
        },
        actions,
      );
      if (result.url !== request.url) {
        request.url = result.url;
      }
      if (result.method !== String(request.method ?? '').toUpperCase()) {
        request.method = result.method;
      }
      request.headers = result.headers;
      // 用 null 而不是 undefined 表示“明确不带请求体”（GET / HEAD）：undefined 会让引擎沿用原 body
      if (result.body !== request.body) {
        request.body = result.body === undefined ? null : result.body;
      }
    }
  } catch (error) {
    Object.assign(request, snapshot);
    reportRuleFailure(plan, 'request', scheme.id, error, 'rolled-back');
  }
}

/** 可变正文复制后再交给脚本，失败时原始请求对象仍完整可重放。Blob / File 本身不可变，可安全共享。 */
function cloneScriptBody(body: unknown): unknown {
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const copy = new FormData();
    body.forEach((value, name) => copy.append(name, value));
    return copy;
  }
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return new URLSearchParams(body);
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body;
  return body && typeof body === 'object' ? structuredClone(body) : body;
}

/** 高级脚本模式：沿用旧版请求改写语义（完整 URL 替换、请求头 JSON 或脚本、请求体脚本） */
function applyScriptActions(request: AjaxRequest, script: RequestScriptActions): void {
  if (script.url) {
    request.url = script.url;
  }
  if (script.method) {
    request.method = script.method;
  }
  if (script.headers) {
    const override = runScriptOrJson(script.headers, {
      method: request.method,
      payload: {
        queryStringParameters: { ...(request.params ?? queryOf(request.url)) },
        requestPayload: request.body,
      },
    });
    // 脚本必须返回一个“头名 → 值”的对象；返回别的一律按失败处理，不能把源码拆成请求头发出去
    if (!override || typeof override !== 'object' || Array.isArray(override)) {
      throw new Error('request-headers-script-invalid');
    }
    const normalized = normalizeHeaders(override);
    if (
      Object.keys(normalized).some(
        (name) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(normalized[name]!),
      )
    ) {
      throw new Error('request-headers-script-invalid');
    }
    request.headers = { ...normalizeHeaders(request.headers), ...normalized };
  }
  if (script.body) {
    const method = String(request.method).toUpperCase();
    // 旧语义：GET / HEAD 没有请求体可改，脚本接收 { requestUrl, queryStringParameters } 并返回新的 URL
    if (['GET', 'HEAD'].includes(method)) {
      const newUrl = runScript(script.body, {
        requestUrl: request.url,
        queryStringParameters: queryOf(request.url),
      });
      if (typeof newUrl === 'string') {
        request.url = newUrl;
      }
    } else {
      request.body = runScript(script.body, request.body);
    }
  }
}

/** 文本是合法 JSON 就当静态值；否则当函数体执行并返回结果。两者都不成立时抛出 */
function runScriptOrJson(text: string, args: unknown): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return runScript(text, args);
  }
}

const rulesInterceptor: Interceptor = {
  id: 'ajax-tools-rules',
  priority: 0,

  request(request: AjaxRequest): AjaxRequest {
    if (!state.ajaxToolsSwitchOn) return request;

    // 保留引擎写入的 transport / bodyUnavailable（规则上下文叠加在其上），并清掉上一次复用的计划
    const context: RuleContext = { ...(request.meta as RuleContext | undefined), plan: undefined };
    request.meta = context;

    try {
      const subject = subjectOfRequest(request);
      const matchContext: RuleMatchContext = {
        pageUrl: location.href,
        requestUrl: request.url,
        method: String(request.method ?? '').toUpperCase(),
        subject,
        transport: context.transport,
      };
      // 1. 全局顺序选父规则：之后的三个执行点都只看这一条
      const parent = selectParent(getFlatRules(), matchContext);
      if (!parent) return request;
      // 2. 选请求改写方案（只选不执行）与静态 Mock 方案；条件都对着原始请求快照求值
      const plan: RulePlan = {
        rule: parent.rule,
        requestScheme: pickRequestScheme(parent.rule, subject),
        mock: pickStaticMock(parent.rule, subject, context.transport),
        subject,
        original: {
          url: request.url,
          method: String(request.method ?? '').toUpperCase(),
          headers: request.headers,
          body: request.body,
        },
      };
      context.plan = plan;
      // 3. 静态 Mock 命中：直接短路，不执行请求改写，也不发送真实网络
      if (plan.mock) {
        let mock: MockResponse | undefined;
        try {
          mock = buildMockResponse(plan.mock, request);
        } catch (error) {
          // Mock 构造失败：跳过这个 Mock，按真实请求继续
          reportRuleFailure(plan, 'mock', plan.mock.id, error, 'skipped');
        }
        if (mock) {
          request.mock = mock;
          reportMockToCapture(request, mock);
          return request;
        }
      }
      // 4. 应用请求改写（没有命中方案就是原请求）
      if (plan.requestScheme) {
        applyRequestScheme(request, context, plan, plan.requestScheme);
      }
    } catch (error) {
      // 选择阶段不应该失败；真失败了就当没有规则命中，原请求放行
      console.error('[Ajax Tools] rule selection error:', error, request.url, request.method);
      context.plan = undefined;
    }
    return request;
  },

  response(response: AjaxResponse): AjaxResponse {
    const originRequest = response.meta?.request as AjaxRequest | undefined;
    // mock 响应已是最终结果（流规则、或拦截器直接声明的 mock），不再二次改写
    if (originRequest?.mock) return response;
    // 沿用请求阶段保存的计划：请求发出后用户改了规则，也不影响这次响应
    const plan = (originRequest?.meta as RuleContext | undefined)?.plan;
    if (!plan) return response;

    const numericStatus = Number(response.status);
    const transform = pickTransform(
      plan.rule,
      plan.subject,
      Number.isFinite(numericStatus) ? numericStatus : undefined,
    );
    // 没有转换方案命中：真实响应原样通过
    if (!transform) return response;

    const snapshot = {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: response.data,
      meta: response.meta,
    };
    try {
      applyTransform(response, transform, originRequest, plan);
    } catch (error) {
      // 转换失败：原响应透传，不把改了一半的响应交还给页面
      Object.assign(response, snapshot);
      reportRuleFailure(plan, 'transform', transform.id, error, 'rolled-back');
    }
    return response;
  },
};

/** JS 真实响应转换：改状态码、响应头、响应体；脚本读得到真实响应原文 */
function applyTransform(
  response: AjaxResponse,
  variant: ResponseVariant,
  originRequest: AjaxRequest | undefined,
  plan: RulePlan,
): void {
  // 「非 200 改写」只在转换方案命中时生效，然后由方案自己的状态码覆盖
  if (state.ajaxToolsSwitchOnNot200 && response.status > 0 && response.status !== 200) {
    response.status = 200;
  }
  // 只接受 200–599：Fetch Response 禁止构造 1xx；非法状态会让页面 fetch 直接抛错
  const nextStatus = parseStatusCode(variant.statusCode);
  if (nextStatus !== undefined) {
    response.status = nextStatus;
  }

  // 响应头覆写：只读方案的 responseHeaders（形如 "content-type: application/json"）
  const overrideHeaders = parseHeaderText(variant.responseHeaders);
  if (overrideHeaders) {
    response.headers = { ...response.headers, ...overrideHeaders };
  }

  // 只改状态码 / 响应头（透传），或者方案没有写脚本：不动响应体
  if (variant.bodyMode === 'passthrough' || !variant.responseText) return;

  const originalResponse = typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? '');
  const funcArgs: FuncArgs = {
    method: plan.original.method,
    // 条件与脚本参数都对着原始请求；实际发出的 URL 另给一个字段
    url: plan.original.url,
    effectiveUrl: response.url || plan.original.url,
    headers: normalizeHeaders(plan.original.headers),
    payload: {
      queryStringParameters: queryOf(plan.original.url),
      requestPayload: plan.original.body,
    },
    originalResponse,
  };
  const output = runScript(variant.responseText, funcArgs);
  if (output === undefined) return;
  response.data = typeof output === 'object' ? JSON.stringify(output) : String(output);
  response.meta = { ...response.meta, bodyReplaced: true };

  console.groupCollapsed(
    `%cMatched Response modified：${plan.rule.request}`,
    'background-color: #108ee9; color: white; padding: 4px',
  );
  console.info('%cOriginal Request Url：', 'background-color: #ff8040; color: white;', plan.original.url);
  try {
    console.info(
      '%cModified Response Payload：',
      'background-color: #ff5500; color: white;',
      JSON.parse(response.data as string),
    );
  } catch {
    console.info('%cModified Response Payload：', 'background-color: #ff5500; color: white;', response.data);
  }
  console.groupEnd();
}

// 捕获拦截器 priority=100，先于规则拦截器执行，拿到的是 mock 改写前的原始响应
ajaxInterceptor.addInterceptor(captureInterceptor);
ajaxInterceptor.addInterceptor(rulesInterceptor);

/* ---------------- 生命周期 ---------------- */

function applyHook(): void {
  // 一个开关统一控制四条链路：fetch / XHR / EventSource / WebSocket。
  // 关键：U-Network 录制与「拦截开关」解耦 —— 只要任一开启就保持引擎运行，
  // 否则关掉拦截后录制会一起失效（U-Network 中表现为“点了录制却抓不到”）。
  const captureOn = state.ajaxToolsCaptureOn === true;
  if (state.ajaxToolsSwitchOn || captureOn) {
    if (!ajaxInterceptor.isStarted()) {
      ajaxInterceptor.start();
    }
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
      if (on) {
        startNetworkCapture(location.hostname);
      } else {
        stopNetworkCapture();
      }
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
