import type { DefaultInterfaceObject } from '../../types';
import { ruleKindOf } from './kind';
import { matchRuleUrl } from './match';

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
  if (normalizedMethod && !/^[!#$%&'*+.^_`|~\dA-Z-]+$/.test(normalizedMethod)) throw new Error('invalid-capture-method');
  if (family === 'http' && !normalizedMethod) throw new Error('missing-capture-method');
  return { family, origin: parsed.origin, pathname: parsed.pathname, method: normalizedMethod };
}

export function capturedUrlPattern(identity: CapturedIdentity): string {
  const literal = (identity.origin + identity.pathname).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return '^' + literal + '(?:\\?[^#]*)?(?:#.*)?$';
}

export function capturedMatchFields(identity: CapturedIdentity): Pick<DefaultInterfaceObject, 'request' | 'matchMethod' | 'matchType'> {
  return { request: capturedUrlPattern(identity), matchMethod: identity.method ?? '', matchType: 'regex' };
}

export function classifyCapturedTarget(rule: DefaultInterfaceObject, identity: CapturedIdentity, sampleUrl: string): 'exact' | 'possible' | 'incompatible' {
  const kind = ruleKindOf(rule);
  const family = kind === 'binary' ? 'http' : kind;
  if (family !== identity.family) return 'incompatible';
  const method = rule.matchMethod?.toUpperCase();
  if (identity.family === 'http' && method && method !== identity.method) return 'incompatible';
  if (!matchRuleUrl(rule, sampleUrl)) return 'incompatible';
  const methodExact = identity.family === 'http' ? method === identity.method : !method && !identity.method;
  return rule.matchType === 'regex' && rule.request === capturedUrlPattern(identity) && methodExact ? 'exact' : 'possible';
}
