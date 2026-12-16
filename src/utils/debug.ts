/**
 * 轻量调试日志器（定位 "添加未完成" 问题用）。
 *
 * 默认关闭；打开方式二选一：
 *   1) 控制台执行：localStorage.setItem('AJAX_TOOLS_DEBUG', '1') 然后刷新面板
 *   2) URL 加 ?debug=1
 *
 * 所有日志带 [AJAX-DEBUG] 前缀，方便在 Console 里过滤。
 * 开关状态在模块加载时读一次，避免运行时反复读存储。
 */
const DEBUG_KEY = 'AJAX_TOOLS_DEBUG';

function enabled(): boolean {
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('debug') === '1') return true;
    if (typeof localStorage !== 'undefined' && localStorage.getItem(DEBUG_KEY) === '1') return true;
  } catch {
    /* 受限上下文忽略 */
  }
  return false;
}

const ON = enabled();

export function debugLog(scope: string, ...args: unknown[]): void {
  if (!ON) return;
  console.log(`[AJAX-DEBUG][${scope}]`, ...args);
}

export function debugError(scope: string, ...args: unknown[]): void {
  if (!ON) return;
  console.error(`[AJAX-DEBUG][${scope}]`, ...args);
}

/** 把 Error 展开成可读对象（message / stack / name），避免 console 里只看到 [object Object]。 */
export function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return { value: error, type: typeof error };
}
