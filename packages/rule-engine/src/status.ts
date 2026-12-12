/**
 * HTTP 状态码解析 —— 引擎与输入框共用同一份判定。
 *
 * 为什么需要它：状态码是用户手打的字符串，而引擎直接 `Number(replacementStatusCode)`
 * 赋给 `response.status`。填 `abc` 得到 NaN、填一半的 `1` 得到 1、填 `999` 得到 999，
 * 页面拿到的就是一个非法响应状态（表现为 fetch 直接抛错 / 页面白屏），
 * 而面板里看不出任何异常 —— 属于「配置写进去了，坏在运行时」。
 *
 * Fetch Response 不能构造 1xx 响应，所以规则只接受 200–599 的整数；其它一律「不改状态码」，
 * 由调用方决定是回落真实状态码（引擎）还是标红提示（UI）。
 */

/** 该字符串是否为可用于 HTTP mock 的状态码（200–599 的整数） */
export function isValidStatusCode(value: unknown): boolean {
  const src = String(value ?? '').trim();
  if (!/^\d{3}$/.test(src)) return false;
  const code = Number(src);
  return code >= 200 && code <= 599;
}

/**
 * 解析成可写入响应状态码的数值；非法返回 undefined。
 * 空值同样返回 undefined —— 语义是「不改」，不是「改成 0」。
 */
export function parseStatusCode(value: unknown): number | undefined {
  return isValidStatusCode(value) ? Number(String(value).trim()) : undefined;
}

/**
 * 输入框的校验状态：
 * - empty   没填，合法（不改状态码）
 * - ok      合法
 * - invalid 填了但不合法，需要提示
 */
export type StatusCodeState = 'empty' | 'ok' | 'invalid';

export function statusCodeState(value: unknown): StatusCodeState {
  const src = String(value ?? '').trim();
  if (!src) return 'empty';
  return isValidStatusCode(src) ? 'ok' : 'invalid';
}
