/**
 * URL 与 query 的共享解析工具。
 *
 * - URL 分层和 hash route 拆分由这里统一负责，不依赖第三方库的额外语义。
 * - `qs` 只负责把 query string 解析成结构化对象；有序 entries 仍由
 *   `URLSearchParams` 读取，避免改写逻辑丢失重复项和顺序。
 */
import qs from 'qs';

export {
  isValidHeaderName,
  headerValue,
  hasHeader,
  normalizeHeaders,
  setHeader,
  removeHeader,
  mergeHeaders,
  parseHeaderLines,
} from './headers';
export type { HeaderInput } from './headers';

export interface QueryEntry {
  name: string;
  value: string;
}

export type ParsedQuery = Record<string, unknown>;

export interface ParsedUrlParts {
  href: string;
  origin: string;
  protocol: string;
  host: string;
  hostname: string;
  port: string;
  pathname: string;
  search: string;
  hash: string;
  base: string;
  hashPath: string;
  hashSearch: string;
  searchEntries: QueryEntry[];
  hashQueryEntries: QueryEntry[];
}

const QS_PARSE_OPTIONS = {
  duplicates: 'combine',
  allowPrototypes: false,
  plainObjects: true,
  ignoreQueryPrefix: true,
  depth: 8,
  arrayLimit: 200,
  parameterLimit: 2000,
  throwOnLimitExceeded: true,
} as const;

function createNullQuery(): ParsedQuery {
  return Object.create(null) as ParsedQuery;
}

function defineEntry(target: ParsedQuery, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/** 安全复制顶层键；目标使用 null prototype，`__proto__` 等名字也只是普通 own key。 */
function copyTopLevel(source: unknown): ParsedQuery {
  const target = createNullQuery();
  if (!source || typeof source !== 'object') return target;
  for (const key of Object.keys(source)) {
    defineEntry(target, key, (source as Record<string, unknown>)[key]);
  }
  return target;
}

/** 超限或异常时退回 URLSearchParams 的浅层解析：保留全部键值，重复键合成数组。 */
function parseQueryShallow(query: string): ParsedQuery {
  const result = createNullQuery();
  try {
    const grouped = new Map<string, string[]>();
    for (const [name, value] of new URLSearchParams(query)) {
      const values = grouped.get(name);
      if (values) {
        values.push(value);
      } else {
        grouped.set(name, [value]);
      }
    }
    for (const [name, values] of grouped) {
      defineEntry(result, name, values.length === 1 ? values[0] : values);
    }
  } catch {
    /* URLSearchParams 也不可用时返回已安全收集的结果，绝不向外抛错 */
  }
  return result;
}

/**
 * 解析 query string。
 *
 * `qs` 使用显式的原型安全与复杂度上限；数组或参数数量超限、或任何解析异常时，
 * 降级为 URLSearchParams 浅层解析，保证调用方仍能拿到结果。
 */
export function parseQueryString(query: string): ParsedQuery {
  const source = typeof query === 'string' ? query : String(query ?? '');
  try {
    return copyTopLevel(qs.parse(source, QS_PARSE_OPTIONS));
  } catch {
    return parseQueryShallow(source);
  }
}

function entriesOf(query: string): QueryEntry[] {
  const entries: QueryEntry[] = [];
  try {
    for (const [name, value] of new URLSearchParams(query)) {
      entries.push({ name, value });
    }
  } catch {
    /* 非法 query 串视为空查询，保持便捷方法可预测 */
  }
  return entries;
}

function baseOf(url: URL): string {
  if (url.origin !== 'null') {
    // 保留 userinfo：`URL.origin` 不包含 username/password，直接拼 origin 会在改写时丢凭据
    const auth = url.username || url.password ? `${url.username}${url.password ? `:${url.password}` : ''}@` : '';
    return `${url.protocol}//${auth}${url.host}${url.pathname}`;
  }

  let value = url.href;
  if (url.hash) {
    value = value.slice(0, -url.hash.length);
  } else if (value.endsWith('#')) {
    value = value.slice(0, -1);
  }
  if (url.search) {
    value = value.slice(0, -url.search.length);
  } else if (value.endsWith('?')) {
    value = value.slice(0, -1);
  }
  return value;
}

function hashRouteOf(hash: string): { hashPath: string; hashSearch: string } {
  if (!hash) return { hashPath: '', hashSearch: '' };
  if (!hash.startsWith('#/')) return { hashPath: hash.slice(1), hashSearch: '' };
  const route = hash.slice(1);
  const queryIndex = route.indexOf('?');
  if (queryIndex < 0) return { hashPath: route, hashSearch: '' };
  return {
    hashPath: route.slice(0, queryIndex),
    hashSearch: route.slice(queryIndex),
  };
}

/**
 * 拆分完整 URL。
 *
 * 未提供 base 时只接受绝对 URL；提供 base 时支持相对地址。
 * 只有 `#/...` 视为 hash route，普通 `#section?foo=1` 保留在 `hash` 中，
 * 不参与 query 解析。
 */
export function parseUrlParts(url: string, base?: string | URL): ParsedUrlParts | null {
  let parsed: URL;
  try {
    parsed = base === undefined ? new URL(url) : new URL(url, base);
  } catch {
    return null;
  }

  const { hashPath, hashSearch } = hashRouteOf(parsed.hash);
  return {
    href: parsed.href,
    origin: parsed.origin,
    protocol: parsed.protocol,
    host: parsed.host,
    hostname: parsed.hostname,
    port: parsed.port,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
    base: baseOf(parsed),
    hashPath,
    hashSearch,
    searchEntries: entriesOf(parsed.search),
    hashQueryEntries: hashSearch ? entriesOf(hashSearch) : [],
  };
}

/**
 * 解析 URL 中可参与条件匹配的 query。
 *
 * 标准 query 与 hash route query 分开解析后做顶层合并；同名键由 hash route
 * query 覆盖。结果始终使用 null prototype。
 */
export function queryOf(url: string, base: string | URL = 'http://placeholder.local'): ParsedQuery {
  const parts = parseUrlParts(url, base);
  if (!parts) return createNullQuery();

  const result = copyTopLevel(parseQueryString(parts.search));
  const hashQuery = parseQueryString(parts.hashSearch);
  for (const key of Object.keys(hashQuery)) {
    defineEntry(result, key, hashQuery[key]);
  }
  return result;
}

export function searchEntriesOf(url: string, base: string | URL = 'http://placeholder.local'): QueryEntry[] {
  return parseUrlParts(url, base)?.searchEntries ?? [];
}

export function hashQueryEntriesOf(url: string, base: string | URL = 'http://placeholder.local'): QueryEntry[] {
  return parseUrlParts(url, base)?.hashQueryEntries ?? [];
}
