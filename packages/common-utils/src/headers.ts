/**
 * 请求头 / 响应头共享工具。
 *
 * 面板、规则引擎（条件匹配、请求改写）与拦截器共用同一套大小写不敏感语义，
 * 避免各处各写一份 headerValue / normalize / merge 后出现细微差异。
 */

/** 兼容普通对象、Headers/Map、[name, value] 与 { name, value } 数组 */
export type HeaderInput = unknown;

const HEADER_NAME_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** RFC 7230 token 校验（同时适用于 header 名与 HTTP method 名） */
export function isValidHeaderName(name: unknown): boolean {
  return typeof name === 'string' && name.length > 0 && HEADER_NAME_TOKEN.test(name);
}

function headerPairs(headers: HeaderInput): Array<[string, unknown]> {
  if (!headers || typeof headers !== 'object') return [];
  if (Array.isArray(headers)) {
    const out: Array<[string, unknown]> = [];
    for (const entry of headers) {
      if (Array.isArray(entry)) {
        out.push([String(entry[0] ?? ''), entry[1]]);
      } else if (entry && typeof entry === 'object') {
        const item = entry as { name?: unknown; value?: unknown };
        out.push([String(item.name ?? ''), item.value]);
      }
    }
    return out;
  }
  const iterable = headers as { forEach?: unknown };
  if (typeof iterable.forEach === 'function') {
    const out: Array<[string, unknown]> = [];
    try {
      iterable.forEach((value: unknown, key: unknown) => {
        out.push([String(key ?? ''), value]);
      });
      return out;
    } catch {
      /* 非可迭代对象，回落到 Object.entries */
    }
  }
  return Object.entries(headers as Record<string, unknown>);
}

function setRecordEntry(target: Record<string, string>, key: string, value: string): void {
  // 使用 defineProperty，避免 __proto__ 之类的 header 名改写原型
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

/** 大小写不敏感地读取 header 值；找不到返回 undefined */
export function headerValue(headers: HeaderInput, target: string): string | undefined {
  if (!headers || !target) return undefined;
  const name = target.toLowerCase();
  for (const [key, value] of headerPairs(headers)) {
    if (key.toLowerCase() === name) return String(value ?? '');
  }
  return undefined;
}

/** header 是否存在（区分「不存在」与「存在但为空串」） */
export function hasHeader(headers: HeaderInput, target: string): boolean {
  return headerValue(headers, target) !== undefined;
}

/**
 * 归一化为小写 key 的纯对象。
 * 同名（大小写不敏感）重复项按 Headers 语义用 `, ` 合并；保留输入遍历顺序。
 */
export function normalizeHeaders(headers: HeaderInput): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of headerPairs(headers)) {
    const key = rawKey.trim().toLowerCase();
    if (!key) continue;
    const value = String(rawValue ?? '');
    if (Object.hasOwn(out, key)) {
      setRecordEntry(out, key, `${out[key]}, ${value}`);
    } else {
      setRecordEntry(out, key, value);
    }
  }
  return out;
}

/** 大小写不敏感地设置单个 header：删除同名旧项后写入小写 key */
export function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const key = String(name ?? '')
    .trim()
    .toLowerCase();
  if (!key) return;
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === key) {
      delete headers[existing];
    }
  }
  setRecordEntry(headers, key, String(value ?? ''));
}

/** 大小写不敏感地移除 header，返回是否移除了至少一项 */
export function removeHeader(headers: Record<string, string>, name: string): boolean {
  const key = String(name ?? '')
    .trim()
    .toLowerCase();
  if (!key) return false;
  let removed = false;
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === key) {
      delete headers[existing];
      removed = true;
    }
  }
  return removed;
}

/** 合并 headers：override 中的同名项（大小写不敏感）覆盖 base 中的旧值 */
export function mergeHeaders(base: Record<string, string>, override: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(base ?? {})) {
    setRecordEntry(out, key, String(value ?? ''));
  }
  for (const [key, value] of Object.entries(override ?? {})) {
    setHeader(out, key, String(value ?? ''));
  }
  return out;
}

/** 解析 `Name: value` 多行文本（换行分隔，值内可含逗号）；忽略非法行 */
export function parseHeaderLines(text: string | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!text) return out;
  for (const line of String(text).split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const name = line.slice(0, index).trim();
    if (!name) continue;
    setRecordEntry(out, name, line.slice(index + 1).trim());
  }
  return out;
}
