import {
  applyRequestActions,
  type EffectiveRequestInput,
  type RequestActionIssueCode,
  type RequestActionResult,
} from '@ajax-tools/rule-engine';
import type { RequestActions } from '../../types';
import type { SampleRequest } from '@ajax-tools/rule-engine';

export interface RequestSchemeTrial {
  result: RequestActionResult;
  error?: RequestActionIssueCode;
}

export interface RequestTrialLine {
  mark: string;
  key: string;
  value: string;
  flag?: string;
  tone: 'add' | 'remove' | 'change';
}

export function previewRequestActions(sample: SampleRequest, actions: RequestActions): RequestSchemeTrial {
  const input: EffectiveRequestInput = {
    url: sample.url,
    method: sample.method,
    headers: sample.headers ?? {},
    body: sample.body,
  };
  try {
    return { result: applyRequestActions(input, actions) };
  } catch (error) {
    const code = (error as { code?: RequestActionIssueCode }).code;
    return {
      error: code,
      result: {
        url: input.url,
        method: input.method.toUpperCase(),
        headers: { ...input.headers },
        body: input.body,
        bodyRemoved: false,
        restrictedHeaders: [],
        changes: [],
      },
    };
  }
}

export function bodyTextOf(body: unknown): string {
  if (body === undefined || body === null) return '';
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2);
}

export function requestTrialLines(
  result: RequestActionResult,
  sample: SampleRequest,
  restrictedHeaderLabel: string,
): RequestTrialLine[] {
  const restricted = new Set(result.restrictedHeaders.map((header) => header.toLowerCase()));
  const lines: RequestTrialLine[] = [];
  for (const change of result.changes) {
    if (change.type === 'url' || change.type === 'method' || change.type === 'body-removed') continue;
    if (change.type === 'query') {
      lines.push(
        change.op === 'remove'
          ? { mark: '−', key: `query.${change.key}`, value: `(${change.before.join(', ')})`, tone: 'remove' }
          : {
              mark: '±',
              key: `query.${change.key}`,
              value: `${change.before.join(', ') || '—'} → ${change.after.join(', ')}`,
              tone: 'change',
            },
      );
    } else if (change.type === 'header') {
      const flag = restricted.has(change.key) ? ` · ${restrictedHeaderLabel}` : '';
      lines.push(
        change.op === 'set'
          ? { mark: '+', key: change.key, value: `${change.after ?? ''}${flag}`, tone: 'add' }
          : { mark: '−', key: change.key, value: flag.replace(' · ', ''), tone: 'remove' },
      );
    } else if (change.op === 'remove') {
      lines.push({ mark: '−', key: change.key, value: '', tone: 'remove' });
    } else if (change.op === 'replace') {
      lines.push({
        mark: '±',
        key: 'body',
        value: `${bodyTextOf(sample.body).slice(0, 120) || '—'} → ${change.after.slice(0, 120)}`,
        tone: 'change',
      });
    } else {
      lines.push({
        mark: change.before === undefined ? '+' : '±',
        key: change.key,
        value: `${change.before ?? '—'} → ${change.after}`,
        tone: change.before === undefined ? 'add' : 'change',
      });
    }
  }
  return lines;
}
