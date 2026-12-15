/**
 * 通用工具：只保留真正被引擎用到的东西。
 *
 * 历史上这里还有 parseRequestBody / parseResponseData / executeInterceptor，
 * 但唯一调用它们的是那条从未执行的异步拦截链，已随链一起删除。
 */

import { queryOf } from '@ajax-tools/common-utils';

/**
 * 解析 URL 查询参数。
 *
 * 语义统一由 `@ajax-tools/common-utils` 维护：既包含标准 query，也包含
 * hash 路由 `#/route?foo=1` 的查询，并把重复键、数组和嵌套参数解析成结构化值。
 */
export function parseUrlParams(url: string): Record<string, unknown> {
  return queryOf(String(url ?? ''));
}

/** 请求头归一化：Headers / Map / 普通对象 → 纯对象 */
export function formatHeaders(headers: unknown): Record<string, string> {
  const formatted: Record<string, string> = {};
  if (!headers) return formatted;
  if (Array.isArray(headers)) {
    new Headers(headers as [string, string][]).forEach((value, key) => { formatted[key] = value; });
    return formatted;
  }
  if (headers instanceof Headers) {
    headers.forEach((value, key) => { formatted[key] = value; });
    return formatted;
  }
  const iterable = headers as { forEach?: (cb: (value: string, key: string) => void) => void };
  if (typeof iterable.forEach === 'function') {
    iterable.forEach((value, key) => { formatted[String(key).toLowerCase()] = String(value); });
    return formatted;
  }
  for (const [key, value] of Object.entries(headers as Record<string, string>)) {
    formatted[key.toLowerCase()] = String(value);
  }
  return formatted;
}
