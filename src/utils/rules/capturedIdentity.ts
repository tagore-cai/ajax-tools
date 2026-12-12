import type { DefaultInterfaceObject } from '../../types';
import { isCurrentRule } from '@ajax-tools/rule-engine';
import { matchRuleUrl } from '@ajax-tools/rule-engine';

export type CaptureFamily = 'http' | 'sse' | 'ws';

export interface CapturedIdentity {
  family: CaptureFamily;
  origin: string;
  pathname: string;
  method?: string;
}

export function capturedIdentity(url: string, method?: string, family: CaptureFamily = 'http'): CapturedIdentity {
  const parsed = new URL(url);
  const allowed = family === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:'];
  if (!allowed.includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('invalid-capture-url');
  const normalizedMethod = method?.trim().toUpperCase();
  if (normalizedMethod && !/^[!#$%&'*+.^_`|~\dA-Z-]+$/.test(normalizedMethod)) {
    throw new Error('invalid-capture-method');
  }
  if (family === 'http' && !normalizedMethod) throw new Error('missing-capture-method');
  return { family, origin: parsed.origin, pathname: parsed.pathname, method: normalizedMethod };
}

export function capturedUrlPattern(identity: CapturedIdentity): string {
  const literal = (identity.origin + identity.pathname).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return '^' + literal + '(?:\\?[^#]*)?(?:#.*)?$';
}

export function capturedMatchFields(
  identity: CapturedIdentity,
): Pick<DefaultInterfaceObject, 'request' | 'matchMethod' | 'matchType'> {
  return { request: capturedUrlPattern(identity), matchMethod: identity.method ?? '', matchType: 'regex' };
}

/**
 * 捕获样本与一条父规则的关系：exact = 匹配范围就是“这个接口”；possible = 可能命中；incompatible = 不可能命中。
 * 一条父规则可以同时装 HTTP / SSE / WS / 二进制方案，所以不再按“规则类型”排除，只看匹配范围。
 */
export function classifyCapturedTarget(
  rule: DefaultInterfaceObject,
  identity: CapturedIdentity,
  sampleUrl: string,
): 'exact' | 'possible' | 'incompatible' {
  if (!isCurrentRule(rule)) return 'incompatible';
  const method = rule.matchMethod?.toUpperCase();
  if (identity.family === 'http' && method && method !== identity.method) return 'incompatible';
  if (!matchRuleUrl(rule, sampleUrl)) return 'incompatible';
  const methodExact = identity.family === 'http' ? method === identity.method : !method && !identity.method;
  return rule.matchType === 'regex' && rule.request === capturedUrlPattern(identity) && methodExact
    ? 'exact'
    : 'possible';
}
