/**
 * 通用工具：只保留真正被引擎用到的东西。
 *
 * 历史上这里还有 parseRequestBody / parseResponseData / executeInterceptor，
 * 但唯一调用它们的是那条从未执行的异步拦截链，已随链一起删除。
 */

import { normalizeHeaders, queryOf } from '@ajax-tools/common-utils';

/**
 * 解析 URL 查询参数。
 *
 * 语义统一由 `@ajax-tools/common-utils` 维护：既包含标准 query，也包含
 * hash 路由 `#/route?foo=1` 的查询，并把重复键、数组和嵌套参数解析成结构化值。
 */
export function parseUrlParams(url: string): Record<string, unknown> {
  return queryOf(String(url ?? ''));
}

/** 请求头归一化：Headers / Map / 二元组或对象数组 / 普通对象 → 小写 key 的纯对象 */
export function formatHeaders(headers: unknown): Record<string, string> {
  return normalizeHeaders(headers);
}
