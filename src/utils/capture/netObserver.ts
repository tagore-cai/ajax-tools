/**
 * 网络观察者（background 侧）：用 chrome.webRequest 观察 HTTP 请求的元数据。
 *
 * 为什么需要它：U-Network 的 HTTP 表格原本只认 `chrome.devtools.network`，
 * 面板一旦不在 DevTools 上下文（侧栏、独立页、Safari/Firefox 差异）就完全没数据。
 * webRequest 在 MV3 里仍可**观察**（只是不能阻塞），能提供计时、请求头、状态码、IP；
 * 响应体拿不到 —— 那部分仍由页面 hook 上报，面板按 URL + method + 时间窗把两边拼起来。
 *
 * 只观察 xmlhttprequest：和 devtools 侧 `fetch | xhr` 的过滤口径保持一致，
 * 不去收图片/脚本等噪声。
 */

import { browser } from 'wxt/browser';
import type { NetObservedRecord } from './types';
import { broadcastNetRecord, isObserving } from './bus';
import { markNetObserver } from './capabilities';

type HeaderPair = [string, string];

/**
 * 只声明用到的部分，避免依赖 @types/chrome 的全局命名空间
 * （这个项目走 wxt/browser，typecheck 里没有 chrome 全局）。
 */
interface HeaderLike {
  name: string;
  value?: string;
}

interface RequestBodyLike {
  formData?: Record<string, string[]>;
  raw?: Array<{ bytes?: ArrayBuffer }>;
}

interface WebRequestDetails {
  requestId: string;
  url: string;
  method: string;
  type: string;
  timeStamp: number;
  tabId: number;
  statusCode?: number;
  ip?: string;
  fromCache?: boolean;
  error?: string;
  requestHeaders?: HeaderLike[];
  responseHeaders?: HeaderLike[];
  requestBody?: RequestBodyLike;
}

type Listener = (details: WebRequestDetails) => void;

interface WebRequestApi {
  onBeforeRequest: { addListener(cb: Listener, filter: unknown, extra?: string[]): void };
  onBeforeSendHeaders: { addListener(cb: Listener, filter: unknown, extra?: string[]): void };
  onHeadersReceived: { addListener(cb: Listener, filter: unknown, extra?: string[]): void };
  onCompleted: { addListener(cb: Listener, filter: unknown): void };
  onErrorOccurred: { addListener(cb: Listener, filter: unknown): void };
}

interface Pending {
  requestId: string;
  url: string;
  method: string;
  type: string;
  startAt: number;
  createdAt: number;
  status?: number;
  ip?: string;
  requestHeaders?: HeaderPair[];
  responseHeaders?: HeaderPair[];
  requestBody?: string;
  requestBodyMime?: string;
}

const pending = new Map<string, Pending>();
const MAX_PENDING = 400;
const STALE_MS = 60_000;
let installed = false;

function toPairs(headers: HeaderLike[] | undefined): HeaderPair[] | undefined {
  if (!headers?.length) return undefined;
  const pairs: HeaderPair[] = [];
  for (const header of headers) {
    if (typeof header.value === 'string') {
      pairs.push([header.name.toLowerCase(), header.value]);
    }
  }
  return pairs.length ? pairs : undefined;
}

function findHeader(pairs: HeaderPair[] | undefined, name: string): string | undefined {
  if (!pairs) return undefined;
  for (const [key, value] of pairs) if (key === name) return value;
  return undefined;
}

/** 把 webRequest 的 requestBody 折成文本，供抽屉「请求参数」展示 */
function bodyToText(body: RequestBodyLike | undefined): string | undefined {
  if (!body) return undefined;
  if (body.formData) {
    const params = new URLSearchParams();
    for (const [key, values] of Object.entries(body.formData)) {
      for (const value of values) params.append(key, value);
    }
    return params.toString();
  }
  if (body.raw?.length) {
    const chunks: Uint8Array[] = [];
    for (const part of body.raw) {
      if (part.bytes) {
        chunks.push(new Uint8Array(part.bytes));
      }
    }
    if (!chunks.length) return undefined;
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return new TextDecoder('utf-8').decode(merged);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function prune(): void {
  if (pending.size <= MAX_PENDING) return;
  const now = Date.now();
  for (const [id, record] of pending) {
    if (now - record.createdAt > STALE_MS) {
      pending.delete(id);
    }
  }
  let overflow = pending.size - MAX_PENDING;
  if (overflow <= 0) return;
  for (const id of pending.keys()) {
    pending.delete(id);
    if (--overflow <= 0) break;
  }
}

/** 组装成可跨端口传输的纯对象（去掉内部字段） */
function toRecord(record: Pending, patch: Partial<NetObservedRecord>): NetObservedRecord {
  return {
    requestId: record.requestId,
    url: record.url,
    method: record.method,
    type: record.type,
    startAt: record.startAt,
    status: record.status,
    ip: record.ip,
    requestHeaders: record.requestHeaders,
    responseHeaders: record.responseHeaders,
    requestBody: record.requestBody,
    requestBodyMime: record.requestBodyMime,
    ...patch,
  };
}

/** 在 background 启动时调用（MV3 要求监听器在顶层同步注册） */
export function setupNetObserver(): void {
  if (installed) return;
  // wxt 的 browser 在部分上下文里是裁剪过的包装对象，chrome 全局才是完整 API，
  // 两边都取一次，避免「权限有、browser.webRequest 却是 undefined」这种静默失效
  const globalChrome = (globalThis as { chrome?: { webRequest?: WebRequestApi } }).chrome;
  const webRequest = (browser as unknown as { webRequest?: WebRequestApi }).webRequest ?? globalChrome?.webRequest;
  // 没有权限 / 不支持的浏览器（如 Safari）直接跳过，面板退化为「捕获 + devtools」两源
  if (!webRequest?.onCompleted?.addListener) return;
  installed = true;
  markNetObserver(true);

  const filter = { urls: ['<all_urls>'], types: ['xmlhttprequest'] };

  webRequest.onBeforeRequest.addListener(
    (details) => {
      if (!isObserving(details.tabId)) return;
      prune();
      pending.set(details.requestId, {
        requestId: details.requestId,
        url: details.url,
        method: details.method,
        type: details.type,
        startAt: details.timeStamp,
        createdAt: Date.now(),
        requestBody: bodyToText(details.requestBody),
      });
    },
    filter,
    ['requestBody'],
  );

  webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      const record = pending.get(details.requestId);
      if (!record) return;
      record.requestHeaders = toPairs(details.requestHeaders);
      record.requestBodyMime = findHeader(record.requestHeaders, 'content-type');
    },
    filter,
    ['requestHeaders'],
  );

  webRequest.onHeadersReceived.addListener(
    (details) => {
      const record = pending.get(details.requestId);
      if (!record) return;
      record.status = details.statusCode;
      record.responseHeaders = toPairs(details.responseHeaders);
      record.ip = details.ip;
    },
    filter,
    ['responseHeaders'],
  );

  webRequest.onCompleted.addListener((details) => {
    const record = pending.get(details.requestId);
    if (!record) return;
    pending.delete(details.requestId);
    broadcastNetRecord(
      details.tabId,
      toRecord(record, {
        status: record.status ?? details.statusCode,
        endAt: details.timeStamp,
        ip: record.ip ?? details.ip,
        fromCache: details.fromCache,
      }),
    );
  }, filter);

  webRequest.onErrorOccurred.addListener((details) => {
    const record = pending.get(details.requestId);
    if (!record) return;
    pending.delete(details.requestId);
    broadcastNetRecord(
      details.tabId,
      toRecord(record, {
        endAt: details.timeStamp,
        error: details.error,
      }),
    );
  }, filter);
}
