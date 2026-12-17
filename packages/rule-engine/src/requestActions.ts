/**
 * 请求改写动作：结构化动作的计算与校验。
 *
 * 引擎（pageScript）、样本试算、编辑器校验共用这一份实现，保证“试算看到的”和
 * “实际发出去的”是同一套算法。这里是纯函数，不依赖浏览器 API（URLSearchParams 用 typeof 守卫），
 * 方便在 Node 里直接跑逻辑测试。
 *
 * 顺序：先确定 URL / query 基础，再按操作行顺序处理 query，然后是请求头、method、请求体。
 * 任何一步失败都抛 RequestActionError，由调用方决定回滚（引擎）还是标红（编辑器）。
 */
import {
  isValidHeaderName,
  parseUrlParts as parseSharedUrlParts,
  removeHeader,
  setHeader,
} from '@ajax-tools/common-utils';
import type { BodyFieldOperation, RequestActions } from './types';
import { hasScriptActions } from './lanes';

export interface EffectiveRequestInput {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  /** 请求体未捕获 / 不可读时不能伪造一个空 JSON 对象来执行 fields 动作 */
  bodyUnavailable?: boolean;
}

export type RequestChange =
  | { type: 'url'; before: string; after: string }
  | { type: 'method'; before: string; after: string }
  | { type: 'query'; op: 'set'; key: string; before: string[]; after: string[] }
  | { type: 'query'; op: 'remove'; key: string; before: string[] }
  | { type: 'header'; op: 'set' | 'remove'; key: string; after?: string }
  | { type: 'body'; op: 'replace'; after: string }
  | { type: 'body'; op: 'set'; key: string; before?: string; after: string }
  | { type: 'body'; op: 'remove'; key: string }
  | { type: 'body-removed' };

export interface RequestActionResult {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  /** method 是 GET / HEAD：请求体不会随请求发送 */
  bodyRemoved: boolean;
  /** 浏览器禁止页面脚本设置的请求头：保存后不会生效 */
  restrictedHeaders: string[];
  /** 供试算展示的变化列表（不依赖语言，由界面翻译） */
  changes: RequestChange[];
}

export type RequestActionIssueCode =
  | 'url-invalid'
  | 'url-has-query'
  | 'method-invalid'
  | 'header-name'
  | 'header-value'
  | 'body-not-json'
  | 'body-path'
  | 'body-json';

export interface RequestActionIssue {
  code: RequestActionIssueCode;
  /** 出问题的操作行下标（请求头 / 请求体操作） */
  index?: number;
}

export class RequestActionError extends Error {
  readonly code: RequestActionIssueCode;
  readonly index?: number;

  constructor(code: RequestActionIssueCode, index?: number) {
    super(code);
    this.code = code;
    this.index = index;
  }
}

/**
 * 浏览器禁止页面脚本设置的请求头（Fetch 规范的 forbidden request header）。
 * 通过 fetch / XHR 设置这些头会被浏览器静默丢弃，不会报错——所以必须在界面说明原因。
 */
export const RESTRICTED_REQUEST_HEADER =
  /^(accept-charset|accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|cookie|cookie2|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|via|proxy-.*|sec-.*)$/i;

/** header 值不允许换行与超出 Latin-1 的字符（否则 Headers 构造直接抛错） */
const HEADER_VALUE_INVALID = /[\r\n]|[^\t\u0020-\u00ff]/;

const NO_BODY_METHODS = new Set(['GET', 'HEAD']);
const UNSAFE_BODY_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function isRestrictedRequestHeader(name: string | undefined): boolean {
  return !!name && RESTRICTED_REQUEST_HEADER.test(name.trim());
}

interface UrlParts {
  /** origin + pathname，不含 query / hash */
  base: string;
  hash: string;
  pairs: Array<[string, string]>;
}

function parseUrlParts(url: string, httpOnly: boolean): UrlParts | null {
  const parsed = parseSharedUrlParts(url);
  if (!parsed) return null;
  if (httpOnly && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return {
    base: parsed.base,
    hash: parsed.hash,
    pairs: parsed.searchEntries.map(({ name, value }) => [name, value]),
  };
}

/** 重新序列化 query：解码后的键值对不变，编码写法可能与原文不同（属于已知差异） */
function serializePairs(pairs: Array<[string, string]>): string {
  return new URLSearchParams(pairs).toString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasBody(value: unknown): boolean {
  // 空字符串仍是显式 body：Fetch 对 GET / HEAD + body:'' 也会拒绝构造请求。
  return value !== undefined && value !== null;
}

/** 字段路径只支持对象字段（a.b.c）；数组下标、引号、方括号都不支持 */
function pathSegments(path: string | undefined): string[] | null {
  const segments = String(path ?? '')
    .split('.')
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (!segments.length || segments.some((segment) => /[[\]"']/.test(segment) || UNSAFE_BODY_KEYS.has(segment))) {
    return null;
  }
  return segments;
}

/** 把原请求体读成可修改的 JSON 对象（深拷贝）。没有请求体按空对象处理；不是 JSON 对象则报错 */
function parseJsonObject(body: unknown): Record<string, unknown> {
  let source: unknown = body;
  if (!hasBody(source)) {
    source = {};
  }
  if (typeof ArrayBuffer !== 'undefined' && source instanceof ArrayBuffer) {
    source = new TextDecoder().decode(new Uint8Array(source));
  } else if (ArrayBuffer.isView(source)) {
    const view = source as ArrayBufferView;
    source = new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  }
  if (typeof source === 'string') {
    if (!source.trim()) {
      source = {};
    } else {
      try {
        source = JSON.parse(source);
      } catch {
        throw new RequestActionError('body-not-json');
      }
    }
  }
  if (!isPlainObject(source)) throw new RequestActionError('body-not-json');
  return JSON.parse(JSON.stringify(source)) as Record<string, unknown>;
}

function applyBodyField(
  target: Record<string, unknown>,
  operation: BodyFieldOperation,
  index: number,
  changes: RequestChange[],
): void {
  const segments = pathSegments(operation.path);
  if (!segments) throw new RequestActionError('body-path', index);
  if (operation.op === 'remove') {
    let node = target;
    for (const segment of segments.slice(0, -1)) {
      if (!Object.hasOwn(node, segment)) return;
      const child = node[segment];
      if (child === undefined || child === null) return;
      if (!isPlainObject(child)) throw new RequestActionError('body-path', index);
      node = child;
    }
    const last = segments.at(-1)!;
    if (Object.hasOwn(node, last)) {
      changes.push({ type: 'body', op: 'remove', key: segments.join('.') });
      delete node[last];
    }
    return;
  }
  let node = target;
  for (const segment of segments.slice(0, -1)) {
    const child = node[segment];
    // 中间一层是标量（字符串 / 数字）：没法在它下面挂字段，属于路径错误而不是静默覆盖
    if (Object.hasOwn(node, segment) && child !== undefined && child !== null && !isPlainObject(child)) {
      throw new RequestActionError('body-path', index);
    }
    if (!Object.hasOwn(node, segment) || !isPlainObject(child)) {
      node[segment] = {};
    }
    node = node[segment] as Record<string, unknown>;
  }
  const last = segments.at(-1)!;
  let value: unknown;
  try {
    value = JSON.parse(String(operation.value ?? ''));
  } catch {
    throw new RequestActionError('body-json', index);
  }
  changes.push(
    Object.hasOwn(node, last)
      ? {
          type: 'body',
          op: 'set',
          key: segments.join('.'),
          before: JSON.stringify(node[last]),
          after: JSON.stringify(value),
        }
      : { type: 'body', op: 'set', key: segments.join('.'), after: JSON.stringify(value) },
  );
  node[last] = value;
}

/**
 * 把结构化动作应用到一次请求上。不修改入参。
 * 高级脚本模式（actions.script）需要执行脚本，由 pageScript 按旧语义处理，这里原样返回。
 */
export function applyRequestActions(
  input: EffectiveRequestInput,
  actions: RequestActions | undefined,
): RequestActionResult {
  const result: RequestActionResult = {
    url: input.url,
    method: String(input.method ?? '').toUpperCase(),
    headers: { ...(input.headers ?? {}) },
    body: input.body,
    bodyRemoved: false,
    restrictedHeaders: [],
    changes: [],
  };
  if (!actions || hasScriptActions(actions)) return result;

  // 1. URL / query 基础
  const original = parseUrlParts(input.url, false);
  let base = original?.base ?? input.url;
  let hash = original?.hash ?? '';
  let pairs = original?.pairs ?? [];
  let urlTouched = false;
  const targetUrl = actions.url?.trim();
  if (targetUrl) {
    const target = parseUrlParts(targetUrl, true);
    if (!target) throw new RequestActionError('url-invalid');
    base = target.base;
    hash = target.hash;
    urlTouched = true;
    if (actions.querySource === 'target') {
      pairs = actions.queryBase?.length
        ? actions.queryBase.map((pair) => [pair[0], pair[1]] as [string, string])
        : target.pairs;
    }
    // 目标 URL 里还带着 query 却没说明怎么处理：不能暗中丢参数，按失败处理
    else if (target.pairs.length && actions.querySource !== 'original') throw new RequestActionError('url-has-query');
    result.changes.push({ type: 'url', before: original?.base ?? input.url, after: base });
  }

  // 2. Query 操作：按行顺序执行
  for (const operation of actions.query ?? []) {
    if (!operation.name) continue;
    const firstIndex = pairs.findIndex(([key]) => key === operation.name);
    const removed = pairs.filter(([key]) => key === operation.name).map(([, value]) => value);
    pairs = pairs.filter(([key]) => key !== operation.name);
    if (operation.op === 'remove') {
      if (removed.length) {
        result.changes.push({ type: 'query', op: 'remove', key: operation.name, before: removed });
        urlTouched = true;
      }
      continue;
    }
    const value = operation.value ?? '';
    // 保留首次出现位置；原先不存在则追加到末尾
    pairs.splice(firstIndex < 0 ? pairs.length : firstIndex, 0, [operation.name, value]);
    result.changes.push({ type: 'query', op: 'set', key: operation.name, before: removed, after: [value] });
    urlTouched = true;
  }
  if (urlTouched) {
    result.url = `${base}${pairs.length ? `?${serializePairs(pairs)}` : ''}${hash}`;
  }

  // 3. 请求头
  const headerOperations = actions.headers ?? [];
  for (let index = 0; index < headerOperations.length; index++) {
    const operation = headerOperations[index]!;
    const name = String(operation.name ?? '').trim();
    if (!name) continue;
    if (!isValidHeaderName(name)) throw new RequestActionError('header-name', index);
    const value = String(operation.value ?? '');
    if (operation.op === 'set' && HEADER_VALUE_INVALID.test(value)) throw new RequestActionError('header-value', index);
    const key = name.toLowerCase();
    if (isRestrictedRequestHeader(name)) {
      result.restrictedHeaders.push(name);
    }
    if (operation.op === 'set') {
      setHeader(result.headers, name, value);
    } else {
      removeHeader(result.headers, name);
    }
    result.changes.push(
      operation.op === 'set' ? { type: 'header', op: 'set', key, after: value } : { type: 'header', op: 'remove', key },
    );
  }

  // 4. Method
  if (actions.method?.trim()) {
    const next = actions.method.trim().toUpperCase();
    if (!isValidHeaderName(next)) throw new RequestActionError('method-invalid');
    if (next !== result.method) {
      result.changes.push({ type: 'method', before: result.method, after: next });
    }
    result.method = next;
  }

  // 5. 请求体：GET / HEAD 不带请求体。原请求有体时，请求体与派生请求头（content-type / content-length）一并移除；
  //    原本就没有请求体的 GET 不动它的请求头
  if (NO_BODY_METHODS.has(result.method)) {
    if (hasBody(result.body)) {
      result.bodyRemoved = true;
      result.body = undefined;
      removeHeader(result.headers, 'content-type');
      removeHeader(result.headers, 'content-length');
      result.changes.push({ type: 'body-removed' });
    }
    return result;
  }
  const body = actions.body;
  if (!body) return result;
  if (body.mode === 'replace' || body.mode === 'raw') {
    result.body = body.text ?? '';
    result.changes.push({ type: 'body', op: 'replace', after: String(result.body) });
  } else if (body.mode === 'fields') {
    if (input.bodyUnavailable) throw new RequestActionError('body-not-json');
    const parsed = parseJsonObject(input.body);
    (body.fields ?? []).forEach((operation, index) => applyBodyField(parsed, operation, index, result.changes));
    result.body = JSON.stringify(parsed);
  }
  return result;
}

/**
 * 校验一组动作，返回全部问题（不抛异常）。
 * 传入 sample 时会把动作真实算一遍，能发现“原请求体不是 JSON”这类只有算过才知道的问题。
 */
export function validateRequestActions(
  actions: RequestActions | undefined,
  sample?: EffectiveRequestInput,
): RequestActionIssue[] {
  const issues: RequestActionIssue[] = [];
  if (!actions || hasScriptActions(actions)) return issues;
  if (actions.url?.trim()) {
    const target = parseUrlParts(actions.url.trim(), true);
    if (!target) {
      issues.push({ code: 'url-invalid' });
    } else if (target.pairs.length && !actions.querySource) {
      issues.push({ code: 'url-has-query' });
    }
  }
  if (actions.method?.trim() && !isValidHeaderName(actions.method.trim().toUpperCase())) {
    issues.push({ code: 'method-invalid' });
  }
  (actions.headers ?? []).forEach((operation, index) => {
    const name = String(operation.name ?? '').trim();
    if (!name) return;
    if (!isValidHeaderName(name)) {
      issues.push({ code: 'header-name', index });
    } else if (operation.op === 'set' && HEADER_VALUE_INVALID.test(String(operation.value ?? ''))) {
      issues.push({ code: 'header-value', index });
    }
  });
  const body = actions.body;
  if (body?.mode === 'fields') {
    (body.fields ?? []).forEach((operation, index) => {
      if (!pathSegments(operation.path)) {
        issues.push({ code: 'body-path', index });
      } else if (operation.op !== 'remove') {
        try {
          JSON.parse(String(operation.value ?? ''));
        } catch {
          issues.push({ code: 'body-json', index });
        }
      }
    });
  }
  if (body?.mode === 'replace' && body.text?.trim()) {
    try {
      JSON.parse(body.text);
    } catch {
      issues.push({ code: 'body-json' });
    }
  }
  if (sample) {
    try {
      applyRequestActions(sample, actions);
    } catch (error) {
      if (error instanceof RequestActionError) {
        const issue = error.index === undefined ? { code: error.code } : { code: error.code, index: error.index };
        if (!issues.some((existing) => existing.code === issue.code && existing.index === issue.index)) {
          issues.push(issue);
        }
      }
    }
  }
  return issues;
}

/** 保存前与行头用的紧凑摘要：各类动作各多少项 */
export function requestActionCounts(actions: RequestActions | undefined): {
  url: number;
  method: number;
  query: number;
  headers: number;
  body: number;
  script: boolean;
} {
  const named = (operation: { name?: string }): boolean => String(operation.name ?? '').trim() !== '';
  const body = actions?.body;
  return {
    url: actions?.url?.trim() ? 1 : 0,
    method: actions?.method?.trim() ? 1 : 0,
    query: actions?.query?.filter(named).length ?? 0,
    headers: actions?.headers?.filter(named).length ?? 0,
    body:
      body?.mode === 'fields'
        ? (body.fields ?? []).filter((operation) => String(operation.path ?? '').trim() !== '').length
        : body?.mode === 'replace' || body?.mode === 'raw'
          ? 1
          : 0,
    script: hasScriptActions(actions),
  };
}

/** 新建一组空动作 */
export function createRequestActions(): RequestActions {
  return {};
}
