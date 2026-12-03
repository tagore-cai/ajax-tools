import { browser } from 'wxt/browser';

/**
 * WXT 把 browser.runtime.getURL 的参数限制为静态已知路径。
 * 我们的注入路径部分是运行时拼接的，这里做一次显式收窄，保持类型清晰。
 */
export function assetUrl(path: string): string {
  return (browser.runtime.getURL as (p: string) => string)(path);
}
