/**
 * 规则匹配工具：URL 匹配语义全仓唯一实现。
 *
 * 之前 pageScript（拦截）和 U-Network 面板（过滤）各写了一份 strToRegExp，
 * 两份对 `/pattern/flags` 的处理方式已经出现细微差异，这里合并。
 */

const regExpCache = new Map<string, RegExp>();

/** 支持 `/pattern/flags` 与裸正则字符串；非法表达式退化为永不匹配 */
export function strToRegExp(regStr: string): RegExp {
  const cached = regExpCache.get(regStr);
  if (cached) return cached;
  let compiled: RegExp;
  try {
    const parts = regStr.match(/^\/(.*?)\/([gimsuy]*)$/);
    compiled = parts ? new RegExp(parts[1]!, parts[2]) : new RegExp(regStr);
  } catch {
    compiled = new RegExp('(?!)'); // 永不匹配，避免非法正则让整条规则链崩掉
  }
  regExpCache.set(regStr, compiled);
  return compiled;
}

/** 规则是否命中该 URL：normal=包含，regex=正则 */
export function matchRuleUrl(rule: { matchType?: string; request?: string }, url: string): boolean {
  const request = rule.request;
  if (!request) return false;
  return rule.matchType === 'regex'
    ? strToRegExp(request).test(url)
    : url.includes(request);
}
