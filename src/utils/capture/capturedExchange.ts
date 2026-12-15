import type { NetworkRecord } from './types';
import { capturedIdentity, type CaptureFamily, type CapturedIdentity } from '../rules/capturedIdentity';
import { searchEntriesOf } from '@ajax-tools/common-utils';

export type CaptureAvailability = 'available' | 'empty' | 'unavailable' | 'truncated';
export type CaptureBodyIssue =
  'missing' | 'timeout' | 'read-failed' | 'ambiguous' | 'truncated' | 'unsupported-encoding';

export interface CapturedBody {
  availability: CaptureAvailability;
  text?: string;
  mime?: string;
  isBase64: boolean;
  issue?: CaptureBodyIssue;
}

export interface CapturedExchangeSnapshot {
  captureId: string;
  capturedAt: number;
  pageUrl?: string;
  request: CapturedIdentity & {
    url: string;
    transport?: 'fetch' | 'xhr' | 'eventsource' | 'websocket';
    queryEntries: Array<{ name: string; value: string }>;
    headers?: Array<{ name: string; value: string }>;
    body: CapturedBody;
  };
  response: CapturedBody & {
    status?: number;
    headers: Array<{ name: string; value: string }>;
    source?: NetworkRecord['responseBodySource'];
  };
}

function mimeOf(headers: NetworkRecord['response']['headers']): string {
  return headers.find((header) => header.name.toLowerCase() === 'content-type')?.value ?? '';
}

function responseBody(text: unknown, encoding?: string): CapturedBody {
  if (typeof text !== 'string') return { availability: 'unavailable', isBase64: false, issue: 'missing' };
  if (encoding && encoding !== 'base64') {
    return { availability: 'unavailable', isBase64: false, issue: 'unsupported-encoding' };
  }
  return { availability: text.length ? 'available' : 'empty', text, isBase64: encoding === 'base64' };
}

export function readCapturedResponse(record: NetworkRecord, timeoutMs = 3000): Promise<CapturedBody> {
  if (record.responseBodyAvailability === 'truncated') {
    return Promise.resolve({ availability: 'truncated', isBase64: false, issue: 'truncated' });
  }
  if (typeof record.cachedContent === 'string' && record.responseBodyAvailability !== 'unavailable') {
    return Promise.resolve(responseBody(record.cachedContent, record.cachedEncoding));
  }
  if (!record.getContent) {
    return Promise.resolve({
      availability: 'unavailable',
      isBase64: false,
      issue: record.bodyAssociation === 'ambiguous' ? 'ambiguous' : 'missing',
    });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (body: CapturedBody): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(body);
    };
    const timer = setTimeout(
      () => finish({ availability: 'unavailable', isBase64: false, issue: 'timeout' }),
      timeoutMs,
    );
    try {
      record.getContent!((text, encoding) => finish(responseBody(text, encoding)));
    } catch {
      finish({ availability: 'unavailable', isBase64: false, issue: 'read-failed' });
    }
  });
}

function requestBody(record: NetworkRecord): CapturedBody {
  const data = record.request.postData;
  const availability = record.requestBodyAvailability;
  if (availability === 'unavailable' || availability === 'truncated') {
    return { availability, mime: data?.mimeType, isBase64: false };
  }
  if (typeof data?.text === 'string') {
    return {
      availability: data.text.length ? 'available' : 'empty',
      text: data.text,
      mime: data.mimeType,
      isBase64: false,
    };
  }
  if (data?.params && data.mimeType?.split(';')[0]?.trim().toLowerCase() === 'application/x-www-form-urlencoded') {
    const text = new URLSearchParams(data.params.map((param) => [param.name, param.value])).toString();
    return { availability: text.length ? 'available' : 'empty', text, mime: data.mimeType, isBase64: false };
  }
  return availability === 'empty'
    ? { availability: 'empty', text: '', mime: data?.mimeType, isBase64: false }
    : { availability: 'unavailable', mime: data?.mimeType, isBase64: false };
}

export async function snapshotCapturedExchange(
  record: NetworkRecord,
  options: { captureId?: string; pageUrl?: string; timeoutMs?: number; family?: CaptureFamily } = {},
): Promise<CapturedExchangeSnapshot> {
  const capturedAt = Date.now();
  const request: CapturedExchangeSnapshot['request'] = {
    ...capturedIdentity(record.request.url, record.request.method, options.family),
    url: record.request.url,
    transport: record._resourceType === 'fetch' || record._resourceType === 'xhr' ? record._resourceType : undefined,
    queryEntries: searchEntriesOf(record.request.url),
    headers: record.requestHeadersKnown === false ? undefined : record.request.headers.map((header) => ({ ...header })),
    body: requestBody(record),
  };
  const headers = record.response.headers.map((header) => ({ ...header }));
  const numericStatus = Number(record.response.status);
  const status =
    Number.isInteger(numericStatus) && numericStatus >= 100 && numericStatus <= 599 ? numericStatus : undefined;
  const response = await readCapturedResponse({ ...record }, options.timeoutMs);
  return {
    captureId: options.captureId ?? crypto.randomUUID(),
    capturedAt,
    pageUrl: options.pageUrl ?? record.pageUrl,
    request,
    response: { ...response, mime: mimeOf(headers), headers, status, source: record.responseBodySource ?? 'record' },
  };
}
