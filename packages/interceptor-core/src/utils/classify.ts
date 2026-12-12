type HeaderInput = Record<string, string> | Array<{ name: string; value: string }> | Array<[string, string]> | undefined;

export function headerValue(headers: HeaderInput, target: string): string | undefined {
  if (!headers) return undefined;
  const name = target.toLowerCase();
  if (Array.isArray(headers)) {
    for (const header of headers) {
      const [key, value] = Array.isArray(header) ? header : [header.name, header.value];
      if (key.toLowerCase() === name) return value;
    }
    return undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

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
