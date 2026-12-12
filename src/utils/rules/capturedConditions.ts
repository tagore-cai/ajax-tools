import type { RuleFilter } from '../../types';
import type { CapturedExchangeSnapshot } from '../capture/capturedExchange';
import { matchesFilter, parsePath } from '@ajax-tools/rule-engine';

export interface CapturedConditionCandidate {
  id: string;
  field: 'query' | 'body';
  key: string;
  value: unknown;
  op?: 'eq' | 'exists';
  reason?: 'repeated' | 'empty-existence-only' | 'unsupported-value' | 'unsupported-path';
  sensitive: boolean;
  volatile: boolean;
}

export interface CapturedConditionCandidates {
  candidates: CapturedConditionCandidate[];
  truncated: boolean;
  bodyIssue?: 'unavailable' | 'truncated' | 'unsupported-format';
}

const sensitiveKey = /token|password|passwd|secret|authorization|cookie|credential|signature|api[-_]?key/i;
const volatileKey = /timestamp|nonce|trace[-_]?id|request[-_]?id|cache[-_]?bust|^_$/i;

function safePath(tokens: Array<string | number>): string | undefined {
  const path = tokens
    .map((token) => (typeof token === 'number' ? `[${token}]` : `[${JSON.stringify(token)}]`))
    .join('');
  return JSON.stringify(parsePath(path)) === JSON.stringify(tokens) ? path : undefined;
}

export function capturedConditionCandidates(
  snapshot: CapturedExchangeSnapshot,
  limit = 100,
): CapturedConditionCandidates {
  const max = Math.max(1, Math.min(1000, Math.floor(limit) || 100));
  const result: CapturedConditionCandidates = { candidates: [], truncated: false };
  const append = (
    field: 'query' | 'body',
    key: string,
    value: unknown,
    reason?: CapturedConditionCandidate['reason'],
    pathKnown = true,
  ): void => {
    if (result.candidates.length >= max) {
      result.truncated = true;
      return;
    }
    let op: CapturedConditionCandidate['op'];
    if (!pathKnown) {
      reason = 'unsupported-path';
    } else if (
      !reason &&
      (typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value !== ''))
    ) {
      op = 'eq';
    } else if (!reason && field === 'query' && value === '') {
      op = 'exists';
      reason = 'empty-existence-only';
    } else if (!reason) {
      reason = 'unsupported-value';
    }
    const candidate: CapturedConditionCandidate = {
      id: `${field}:${key}`,
      field,
      key,
      value,
      op,
      reason,
      sensitive: sensitiveKey.test(key),
      volatile: volatileKey.test(key),
    };
    const filter = conditionFromCandidate(candidate);
    if (filter && !matchesFilter(filter, { url: snapshot.request.url, body: snapshot.request.body.text })) {
      candidate.op = undefined;
      candidate.reason = 'unsupported-path';
    }
    result.candidates.push(candidate);
  };
  const query = new Map<string, string[]>();
  for (const { name, value } of snapshot.request.queryEntries) query.set(name, [...(query.get(name) ?? []), value]);
  for (const [key, values] of query) {
    append(
      'query',
      key,
      values.length > 1 ? values : values[0],
      values.length > 1 ? 'repeated' : undefined,
      key.length > 0,
    );
    if (result.truncated) break;
  }
  const body = snapshot.request.body;
  if (body.availability === 'unavailable' || body.availability === 'truncated') {
    result.bodyIssue = body.availability;
    return result;
  }
  if (body.availability === 'empty') return result;
  const mime = body.mime?.split(';')[0]?.trim().toLowerCase() ?? '';
  const text = body.text ?? '';
  if (mime === 'application/x-www-form-urlencoded') {
    const form = new Map<string, string[]>();
    for (const [key, value] of new URLSearchParams(text)) form.set(key, [...(form.get(key) ?? []), value]);
    for (const [key, values] of form) {
      const path = safePath([key]);
      append(
        'body',
        path ?? key,
        values.length > 1 ? values : values[0],
        values.length > 1 ? 'repeated' : undefined,
        !!path,
      );
      if (result.truncated) break;
    }
    return result;
  }
  if ((!mime || mime.includes('json')) && /^\s*[[{]/.test(text)) {
    try {
      const root: unknown = JSON.parse(text);
      const walk = (value: unknown, tokens: Array<string | number>): void => {
        if (result.truncated) return;
        if (tokens.length > 30) {
          result.truncated = true;
          return;
        }
        if (value && typeof value === 'object') {
          for (const [key, child] of Object.entries(value)) {
            walk(child, [...tokens, Array.isArray(value) ? Number(key) : key]);
            if (result.truncated) break;
          }
        } else {
          const path = safePath(tokens);
          append('body', path ?? JSON.stringify(tokens), value, undefined, !!path);
        }
      };
      walk(root, []);
      return result;
    } catch {
      result.bodyIssue = 'unsupported-format';
      return result;
    }
  }
  result.bodyIssue = 'unsupported-format';
  return result;
}

export function conditionFromCandidate(candidate: CapturedConditionCandidate): RuleFilter | undefined {
  if (!candidate.op) return undefined;
  return {
    id: candidate.id,
    field: candidate.field,
    key: candidate.key,
    op: candidate.op,
    value: candidate.op === 'exists' ? '' : String(candidate.value),
  };
}
