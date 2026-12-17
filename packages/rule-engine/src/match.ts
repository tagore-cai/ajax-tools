/**
 * 规则匹配工具：URL 匹配语义全仓唯一实现。
 *
 * 之前 pageScript（拦截）和 U-Network 面板（过滤）各写了一份 strToRegExp，
 * 两份对 `/pattern/flags` 的处理方式已经出现细微差异，这里合并。
 */

const REGEXP_CACHE_LIMIT = 500;
const regExpCache = new Map<string, RegExp>();

export function testRegExp(regExp: RegExp, value: string): boolean {
  regExp.lastIndex = 0;
  const matched = regExp.test(value);
  regExp.lastIndex = 0;
  return matched;
}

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
  if (regExpCache.size >= REGEXP_CACHE_LIMIT) {
    regExpCache.clear();
  }
  regExpCache.set(regStr, compiled);
  return compiled;
}

/**
 * 规则是否命中该 URL。
 * matchType 语义（与筛选大列表的 URL 关系保持一致）：
 *   normal / contains = 包含；regex = 正则；eq = 完整相等；neq = 不相等；ncontains = 不包含。
 */
export function matchRuleUrl(rule: { matchType?: string; request?: string }, url: string): boolean {
  const request = rule.request;
  if (!request) return false;
  switch (rule.matchType) {
    case 'regex':
      return testRegExp(strToRegExp(request), url);
    case 'eq':
      return url === request;
    case 'neq':
      return url !== request;
    case 'ncontains':
      return !url.includes(request);
    default:
      return url.includes(request);
  }
}

/**
 * 页面 URL 过滤：分组 / 单条规则都可以限定「只在某些站点或路径的页面上生效」。
 * 空值或纯空白表示不限；写法与 request 一致，支持 `/pattern/flags` 与裸正则。
 */
export function matchPageUrl(filter: string | undefined, pageUrl: string): boolean {
  const src = filter?.trim();
  if (!src) return true;
  return testRegExp(strToRegExp(src), pageUrl);
}

/** 正则是否合法：用于输入框实时提示（strToRegExp 非法时会退化成永不匹配，不能用来判错） */
export function isValidRegex(src: string): boolean {
  if (!src.trim()) return true;
  try {
    const parts = src.trim().match(/^\/(.*?)\/([gimsuy]*)$/);
    if (parts) {
      new RegExp(parts[1]!, parts[2]);
    } else {
      new RegExp(src.trim());
    }
    return true;
  } catch {
    return false;
  }
}
