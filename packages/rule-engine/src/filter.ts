/**
 * 规则筛选条件：请求侧（URL / 方法 / 协议 / 请求头 / 查询参数 / 请求体）与响应侧（状态码）。
 *
 * 这里是**唯一**的求值实现：页面引擎（pageScript）、主面板（组规则 / 筛选预览）
 * 与单元测试都调用它，避免三处各写一套关系运算导致行为漂移。
 *
 * 设计要点：
 * - 纯函数，不依赖浏览器 API（FormData / URLSearchParams 用 typeof 守卫），
 *   方便在 Node 里直接跑逻辑测试。
 * - jq 风格取值路径：a.b、a.b[0].c、a[0].b、["a.b"]、可选的 $. 前缀。
 * - query 多值参数按数组求值：正向操作任一命中，负向操作要求全部不命中。
 * - 字段缺失时：eq / contains / gt / lt / regex 不命中；neq / ncontains 命中。
 */
import { parseUrlParts, queryOf } from '@ajax-tools/common-utils';
import type { FilterField, FilterMode, FilterOp, RuleFilter } from './types';
import { strToRegExp, testRegExp } from './match';

export { queryOf };

/** 规则级条件可用的全部字段 */
export const FILTER_FIELDS: FilterField[] = [
  'url',
  'method',
  'protocol',
  'header',
  'query',
  'body',
  'status',
  'host',
  'path',
  'hash',
];

/**
 * 变体条件可用的字段：没有 status。
 * 变体在**请求阶段**选（决定返回哪份响应），那时还没拿到响应，status 条件只能是
 * 「恒不命中」或「恒命中」——是配得出、但永远错的选项，所以从字段表里摘掉。
 * 要按状态码决定这条规则管不管，用规则级筛选（它在响应阶段单独判）。
 */
export const VARIANT_FILTER_FIELDS: FilterField[] = FILTER_FIELDS.filter((field) => field !== 'status');

/**
 * 页面级（组匹配）可用的字段：只保留 URL 维度。
 * 页面上下文里没有 method / header / body / status —— 曾经把这些字段也列进组规则，
 * 但 groupMatchesPage 传的是写死的 { method:'GET', protocol:'http' }，
 * 选了永远不可能命中，属于会误导人的死选项。
 */
export const PAGE_FILTER_FIELDS: FilterField[] = ['host', 'path', 'query', 'hash', 'protocol'];

/** 需要填写取值 key 的字段 */
export const KEYED_FIELDS: FilterField[] = ['header', 'query', 'body'];

/** 不需要填值的字段（关系本身就是取值，如 exists / nexists） */
export const VALUELESS_OPS: FilterOp[] = ['exists', 'nexists'];

/** 各字段支持的关系（UI 下拉也用它，保证与求值一致） */
export const FILTER_OPS: Record<FilterField, FilterOp[]> = {
  // 第一项是切字段时的默认关系：文本类默认「包含」，数值类默认「等于」
  url: ['contains', 'eq', 'neq', 'ncontains', 'starts', 'ends', 'regex'],
  method: ['eq', 'neq'],
  protocol: ['eq', 'neq'],
  header: ['contains', 'eq', 'neq', 'ncontains', 'regex'],
  query: ['eq', 'contains', 'ncontains', 'gt', 'lt', 'exists', 'nexists', 'regex'],
  body: ['contains', 'eq', 'neq', 'ncontains', 'gt', 'lt', 'regex'],
  status: ['eq', 'neq', 'gt', 'lt'],
  // 页面维度
  host: ['contains', 'eq', 'neq', 'ncontains', 'starts', 'ends', 'regex'],
  path: ['starts', 'contains', 'eq', 'neq', 'ncontains', 'ends', 'regex'],
  hash: ['contains', 'eq', 'neq', 'ncontains', 'regex'],
};

/** 对一次请求 / 页面求值所需的上下文 */
export interface FilterSubject {
  url: string;
  method?: string;
  /** fetch / xhr / sse / ws / http（页面上下文固定 http） */
  protocol?: string;
  status?: number;
  headers?: Record<string, string> | Array<[string, string]> | Array<{ name: string; value: string }>;
  /** 已解析或原始请求体 */
  body?: unknown;
  bodyUnavailable?: boolean;
  /** 结构化查询参数（缺省时由共享 URL utils 从 url 解析） */
  query?: Record<string, unknown>;
}

/** 把 a.b[0].c / ["a.b"] / $.a 拆成取值路径 */
export function parsePath(path: string | undefined): Array<string | number> {
  if (!path) return [];
  const src = String(path)
    .trim()
    .replace(/^\$\.?/, '');
  if (!src) return [];
  const tokens: Array<string | number> = [];
  let buf = '';
  let i = 0;
  const flush = (): void => {
    if (buf) {
      tokens.push(buf);
      buf = '';
    }
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '.') {
      flush();
      i += 1;
      continue;
    }
    if (ch === '[') {
      flush();
      const end = src.indexOf(']', i);
      if (end < 0) {
        buf += src.slice(i);
        break;
      }
      let inner = src.slice(i + 1, end).trim();
      if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
        inner = inner.slice(1, -1);
      }
      tokens.push(/^\d+$/.test(inner) ? Number(inner) : inner);
      i = end + 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  flush();
  return tokens.filter((token) => token !== '');
}

/** 按路径取值：中间任何一层不是对象/数组都返回 undefined */
export function getByPath(value: unknown, path: string | undefined): unknown {
  const tokens = parsePath(path);
  if (!tokens.length) return value;
  let current: unknown = value;
  for (const token of tokens) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== 'object') return undefined;
    if (!Object.hasOwn(current, token)) return undefined;
    current = (current as Record<string | number, unknown>)[token];
  }
  return current;
}

/** 请求体归一化：JSON / 表单 / 二进制文本 → 可继续按路径取值的对象 */
export function normalizeBody(body: unknown): unknown {
  if (body === null || body === undefined) return undefined;
  if (typeof body === 'string') return parseBodyText(body);
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return Object.fromEntries(body.entries());
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const out: Record<string, unknown> = {};
    body.forEach((value, key) => {
      if (!(key in out)) {
        out[key] = value;
      } else {
        out[key] = Array.isArray(out[key]) ? [...(out[key] as unknown[]), value] : [out[key], value];
      }
    });
    return out;
  }
  if (typeof ArrayBuffer !== 'undefined') {
    if (body instanceof ArrayBuffer) {
      try {
        return parseBodyText(new TextDecoder().decode(new Uint8Array(body)));
      } catch {
        return undefined;
      }
    }
    if (ArrayBuffer.isView(body as ArrayBufferView)) {
      const view = body as ArrayBufferView;
      try {
        return parseBodyText(new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)));
      } catch {
        return undefined;
      }
    }
  }
  return body;
}

function parseBodyText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      /* 继续按表单 / 纯文本处理 */
    }
  }
  if (/^[^=&#\s]+=[^&]*(?:&[^=&#\s]+=[^&]*)*$/.test(trimmed)) {
    try {
      const params = new URLSearchParams(trimmed);
      const out: Record<string, string> = {};
      params.forEach((value, key) => {
        out[key] = value;
      });
      return out;
    } catch {
      /* 不是合法表单 */
    }
  }
  return text;
}

/** 请求头查找：大小写不敏感，兼容三种常见形状 */
export function headerOf(subject: FilterSubject, name: string): string | undefined {
  const headers = subject.headers;
  if (!headers || !name) return undefined;
  const lower = name.toLowerCase();
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry)) {
        if (String(entry[0]).toLowerCase() === lower) return String(entry[1] ?? '');
      } else if (entry && typeof entry === 'object') {
        if (String((entry as { name?: string }).name ?? '').toLowerCase() === lower) {
          return String((entry as { value?: string }).value ?? '');
        }
      }
    }
    return undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return String(value ?? '');
  }
  return undefined;
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function missing(value: unknown): boolean {
  return value === null || value === undefined;
}

function valuesOfQuery(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

/** query 的数组值按“正向任一命中，负向全部不命中”求值 */
function queryValuesMatch(actual: unknown, predicate: (value: unknown) => boolean): boolean {
  return valuesOfQuery(actual).some(predicate);
}

function nonEmptyQueryValue(value: unknown): boolean {
  return !missing(value) && value !== '';
}

function orderedResult(value: unknown, expected: string, op: 'gt' | 'lt'): boolean {
  if (!nonEmptyQueryValue(value)) return false;
  const text = textOf(value);
  const left = Number(text);
  const right = Number(expected);
  const useNumber = Number.isFinite(left) && Number.isFinite(right);
  const cmp = useNumber ? left - right : text.localeCompare(expected);
  return op === 'gt' ? cmp > 0 : cmp < 0;
}

export function valueOfFilter(filter: RuleFilter, subject: FilterSubject): unknown {
  switch (filter.field) {
    case 'url':
      return subject.url;
    case 'host':
      return parseUrlParts(subject.url)?.host ?? '';
    case 'path':
      return parseUrlParts(subject.url)?.pathname ?? '';
    case 'hash': {
      const parsed = parseUrlParts(subject.url);
      if (!parsed) return '';
      return parsed.hashPath;
    }
    case 'method':
      return subject.method ?? '';
    case 'protocol':
      return subject.protocol ?? parseUrlParts(subject.url)?.protocol.replace(/:$/, '') ?? '';
    case 'status':
      return subject.status;
    case 'header':
      return headerOf(subject, filter.key ?? '');
    case 'query': {
      const query = subject.query ?? queryOf(subject.url);
      if (!filter.key) return query;
      if (Object.hasOwn(query, filter.key)) return query[filter.key];
      return getByPath(query, filter.key);
    }
    case 'body': {
      const body = normalizeBody(subject.body);
      if (missing(body)) return undefined;
      if (!filter.key) return body;
      return getByPath(body, filter.key);
    }
    default:
      return undefined;
  }
}

/** 单条条件求值（op 语义全仓唯一实现） */
export function matchesFilter(filter: RuleFilter, subject: FilterSubject): boolean {
  if (filter.field === 'body' && subject.bodyUnavailable) return false;
  const actual = valueOfFilter(filter, subject);
  const expected = String(filter.value ?? '');
  const matches = (op: 'eq' | 'contains' | 'starts' | 'ends' | 'regex'): boolean => {
    const predicate = (value: unknown): boolean => {
      if (!nonEmptyQueryValue(value)) return false;
      const text = textOf(value);
      switch (op) {
        case 'eq':
          return text === expected;
        case 'contains':
          return text.includes(expected);
        case 'starts':
          return text.startsWith(expected);
        case 'ends':
          return text.endsWith(expected);
        case 'regex':
          return testRegExp(strToRegExp(expected), text);
      }
    };
    return filter.field === 'query' ? queryValuesMatch(actual, predicate) : predicate(actual);
  };
  const orderMatches = (op: 'gt' | 'lt'): boolean =>
    filter.field === 'query'
      ? queryValuesMatch(actual, (value) => orderedResult(value, expected, op))
      : orderedResult(actual, expected, op);
  switch (filter.op) {
    case 'eq':
      return matches('eq');
    case 'neq':
      return !matches('eq');
    case 'contains':
      return matches('contains');
    case 'ncontains':
      return !matches('contains');
    case 'starts':
      return matches('starts');
    case 'ends':
      return matches('ends');
    // 存在性只看「key 取到没有」：?debug= 这种空值参数也应算存在
    case 'exists':
      return !missing(actual);
    case 'nexists':
      return missing(actual);
    case 'gt':
    case 'lt': {
      return orderMatches(filter.op);
    }
    case 'regex':
      return matches('regex');
    default:
      return false;
  }
}

/** 条件列表求值：all=全部满足，any=任一满足；空列表视为全部满足 */
export function matchFilters(
  filters: RuleFilter[] | undefined,
  subject: FilterSubject,
  mode: FilterMode = 'all',
): boolean {
  if (!filters?.length) return true;
  return mode === 'any'
    ? filters.some((filter) => matchesFilter(filter, subject))
    : filters.every((filter) => matchesFilter(filter, subject));
}

/** 拆分请求侧 / 响应侧条件：status 只能在拿到响应后判定 */
export function splitFilters(filters: RuleFilter[] | undefined): {
  request: RuleFilter[];
  response: RuleFilter[];
} {
  const request: RuleFilter[] = [];
  const response: RuleFilter[] = [];
  for (const filter of filters ?? []) {
    if (filter.field === 'status') {
      response.push(filter);
    } else {
      request.push(filter);
    }
  }
  return { request, response };
}

/** 筛选条件是否包含非法正则（UI 即时校验用） */
export function hasInvalidRegex(filters: RuleFilter[] | undefined): boolean {
  for (const filter of filters ?? []) {
    if (filter.op !== 'regex') continue;
    try {
      const src = String(filter.value ?? '').trim();
      const parts = src.match(/^\/(.*?)\/([gimsuy]*)$/);
      if (parts) {
        new RegExp(parts[1]!, parts[2]);
      } else {
        new RegExp(src);
      }
    } catch {
      return true;
    }
  }
  return false;
}
