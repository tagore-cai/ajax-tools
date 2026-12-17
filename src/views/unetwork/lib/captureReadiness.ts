import { headerValue } from '@ajax-tools/common-utils';
import type { NetworkRecord } from '../../../utils/capture/types';
import type { CapturedExchangeSnapshot } from '../../../utils/capture/capturedExchange';
import { t } from '../../../utils/i18n';

export type CaptureReadiness =
  | 'ready'
  | 'empty'
  | 'bodyless'
  | 'cache-validation'
  | 'reading'
  | 'unavailable'
  | 'truncated'
  | 'ambiguous'
  | 'timeout'
  | 'read-failed'
  | 'unsupported-encoding'
  | 'stream'
  | 'informational';

export function captureReadiness(record: NetworkRecord): CaptureReadiness {
  const status = Number(record.response.status);
  const mime = headerValue(record.response.headers, 'content-type')?.toLowerCase() ?? '';
  if (/text\/event-stream|websocket/.test(mime)) return 'stream';
  if (status > 0 && status < 200) return 'informational';
  if (status === 304) return 'cache-validation';
  if (record.request.method?.toUpperCase() === 'HEAD' || [204, 205].includes(status)) return 'bodyless';
  if (record.responseBodyAvailability === 'truncated') return 'truncated';
  if (record.bodyAssociation === 'ambiguous' && record.cachedContent === undefined) return 'ambiguous';
  if (record.cachedContent !== undefined && record.responseBodyAvailability !== 'unavailable') {
    if (record.cachedEncoding && record.cachedEncoding !== 'base64') return 'unsupported-encoding';
    return record.cachedContent.length ? 'ready' : 'empty';
  }
  return record.getContent ? 'reading' : 'unavailable';
}

export function snapshotReadiness(snapshot: CapturedExchangeSnapshot): CaptureReadiness {
  if (snapshot.request.family === 'http') {
    if (snapshot.response.status === 304) return 'cache-validation';
    if (snapshot.request.method === 'HEAD' || [204, 205].includes(snapshot.response.status ?? 0)) return 'bodyless';
    if ((snapshot.response.status ?? 0) > 0 && (snapshot.response.status ?? 0) < 200) return 'informational';
  }
  if (snapshot.response.availability === 'truncated') return 'truncated';
  if (snapshot.response.availability === 'unavailable') {
    const issue = snapshot.response.issue;
    return issue === 'ambiguous' || issue === 'timeout' || issue === 'read-failed' || issue === 'unsupported-encoding'
      ? issue
      : 'unavailable';
  }
  if (snapshot.request.family !== 'http') return 'ready';
  return captureReadiness({
    request: { url: snapshot.request.url, method: snapshot.request.method ?? '', headers: [], queryString: [] },
    response: { status: snapshot.response.status ?? '', headers: snapshot.response.headers },
    cachedContent: snapshot.response.text,
    cachedEncoding: snapshot.response.isBase64 ? 'base64' : undefined,
    responseBodyAvailability: snapshot.response.availability,
  });
}

export function readinessLabel(state: CaptureReadiness): string {
  const labels = {
    ready: t('captureStateReady'),
    empty: t('captureStateEmpty'),
    bodyless: t('captureStateBodyless'),
    'cache-validation': t('captureStateCache'),
    reading: t('captureStateReading'),
    unavailable: t('captureStateUnavailable'),
    truncated: t('captureStateTruncated'),
    ambiguous: t('captureStateAmbiguous'),
    timeout: t('captureStateTimeout'),
    'read-failed': t('captureStateReadFailed'),
    'unsupported-encoding': t('captureStateEncoding'),
    stream: t('captureStateStream'),
    informational: t('captureStateInformational'),
  };
  return labels[state];
}

export function readinessDescription(state: CaptureReadiness): string {
  if (state === 'empty') return t('captureEmptyDescription');
  if (state === 'bodyless') return t('captureBodylessDescription');
  if (state === 'cache-validation') return t('captureCacheDescription');
  if (state === 'unavailable') return t('captureUnavailableDescription');
  if (state === 'truncated') return t('captureTruncatedDescription');
  if (state === 'ambiguous') return t('captureAmbiguousDescription');
  if (state === 'timeout') return t('captureTimeoutDescription');
  if (state === 'read-failed') return t('captureReadFailedDescription');
  if (state === 'unsupported-encoding') return t('captureEncodingDescription');
  if (state === 'stream') return t('captureStreamDescription');
  if (state === 'informational') return t('captureInformationalDescription');
  return state === 'reading' ? t('captureReadingDescription') : t('captureReadyDescription');
}

export function readinessNeedsAction(state: CaptureReadiness): boolean {
  return !['ready', 'empty', 'bodyless', 'cache-validation'].includes(state);
}
