/**
 * 通用工具：只保留真正被引擎用到的东西。
 *
 * 历史上这里还有 parseRequestBody / parseResponseData / executeInterceptor，
 * 但唯一调用它们的是那条从未执行的异步拦截链，已随链一起删除。
 */

/**
 * 解析 URL 查询参数。
 *
 * 用原生 URLSearchParams 逐段解析，**不依赖 new URL()**：
 * - 支持相对路径（`/api/x?a=1`）与绝对 URL，两条路径只有一份实现；
 * - 正确处理值里的 `=`、`+`、`%xx`（早期手写 split('=') 与占位符方案都会解析错）。
 */
export function parseUrlParams(url: string): Record<string, string> {
  const params: Record<string, string> = {};
  const source = String(url ?? '');
  const queryIndex = source.indexOf('?');
  if (queryIndex < 0) return params;
  const hashIndex = source.indexOf('#', queryIndex);
  const query = source.slice(queryIndex + 1, hashIndex < 0 ? undefined : hashIndex);
  if (!query) return params;
  try {
    new URLSearchParams(query).forEach((value, key) => { params[key] = value; });
  } catch { /* 非法 query 串：返回已解析部分 */ }
  return params;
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
