import type { DefaultInterfaceObject } from '../../types';
import type { CapturedExchangeSnapshot } from '../../components/unetwork/capturedExchange';
import { defaultInterface } from './constants';
import { capturedMatchFields } from './capturedIdentity';
import { detectTextKind } from './textKind';

export type CapturedDraftIssue = 'missing-response' | 'empty-response' | 'invalid-capture' | 'unsupported-response';

export class CapturedDraftError extends Error {
  readonly issue: CapturedDraftIssue;

  constructor(issue: CapturedDraftIssue) {
    super(issue);
    this.issue = issue;
  }
}

export function capturedRuleDraft(snapshot: CapturedExchangeSnapshot, key: string): DefaultInterfaceObject {
  const response = snapshot.response;
  if (response.availability === 'unavailable' || response.availability === 'truncated' || typeof response.text !== 'string') throw new CapturedDraftError('missing-response');
  if (response.availability === 'empty' || !response.text.trim()) throw new CapturedDraftError('empty-response');
  if (snapshot.request.method === 'HEAD' || response.status === 204 || response.status === 205 || response.status === 304) throw new CapturedDraftError('unsupported-response');
  const kind = detectTextKind(response.text, response.mime);
  const family = snapshot.request.family;
  const language = family === 'ws' ? 'websocket' : family === 'sse' ? 'sse' : response.isBase64 ? 'binary' : kind === 'text' ? 'text/plain' : kind;
  if (family === 'http' && (language === 'sse' || language === 'websocket')) throw new CapturedDraftError('unsupported-response');
  const responseHeaders = response.mime && !/[\r\n]/.test(response.mime) ? 'content-type: ' + response.mime : '';
  const statusCode = response.status === undefined ? '' : String(response.status);
  return {
    ...defaultInterface(),
    ...capturedMatchFields(snapshot.request),
    key,
    alias: `${snapshot.request.method ?? family.toUpperCase()} ${snapshot.request.pathname}`.slice(0, 160),
    requestDes: snapshot.request.pathname,
    sourceUrl: snapshot.request.url,
    language,
    responseText: response.isBase64 ? '' : response.text,
    replacementStatusCode: statusCode,
    streamKind: family === 'http' ? undefined : family,
    responses: [{
      id: crypto.randomUUID(),
      name: '',
      open: true,
      conditions: [],
      conditionMode: 'all',
      responseText: response.isBase64 ? '' : response.text,
      language,
      streamKind: family === 'http' ? undefined : family,
      statusCode,
      responseHeaders,
    }],
  };
}
