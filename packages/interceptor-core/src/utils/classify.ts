import { headerValue, type HeaderInput } from '@ajax-tools/common-utils';

export { headerValue };

export function isEventStreamMime(contentType: string | undefined): boolean {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() === 'text/event-stream';
}

export function acceptsEventStream(accept: string | undefined): boolean {
  return (accept ?? '').split(',').some((entry) => entry.split(';', 1)[0]?.trim().toLowerCase() === 'text/event-stream');
}

export function isSseNetworkRequest(input: {
  resourceType?: string;
  requestHeaders?: HeaderInput;
  responseHeaders?: HeaderInput;
}): boolean {
  if (input.resourceType?.toLowerCase() === 'eventsource') return true;
  const contentType = headerValue(input.responseHeaders, 'content-type');
  if (contentType?.trim()) return isEventStreamMime(contentType);
  return acceptsEventStream(headerValue(input.requestHeaders, 'accept'));
}
