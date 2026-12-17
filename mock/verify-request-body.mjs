import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRequestBody } from '@ajax-tools/interceptor-core';

test('Request body context is decoded without consuming the page request', async () => {
  const request = new Request('https://api.test/post', { method: 'POST', body: '{"name":"中文🙂"}' });
  assert.equal(await readRequestBody(request), '{"name":"中文🙂"}');
  assert.equal(await request.text(), '{"name":"中文🙂"}');
});

test('streaming request does not wait indefinitely for EOF or cancel the page upload', async () => {
  let streamController;
  const request = new Request('https://api.test/post', {
    method: 'POST',
    duplex: 'half',
    body: new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    }),
  });
  streamController.enqueue(new TextEncoder().encode('partial'));
  assert.equal(await readRequestBody(request, 10), undefined);
  streamController.enqueue(new TextEncoder().encode('-complete'));
  streamController.close();
  assert.equal(await request.text(), 'partial-complete');
});

test('oversize request context stays unavailable rather than becoming a truncated body', async () => {
  const request = new Request('https://api.test/post', { method: 'POST', body: '12345678' });
  assert.equal(await readRequestBody(request, 100, 4), undefined);
  assert.equal(await request.text(), '12345678');
});

test('uncloneable / used request body resolves undefined instead of rejecting', async () => {
  const used = new Request('https://api.test/post', { method: 'POST', body: 'consumed' });
  await used.text();
  assert.equal(await readRequestBody(used), undefined);

  const locked = new Request('https://api.test/post', { method: 'POST', body: 'locked' });
  const reader = locked.body.getReader();
  assert.equal(await readRequestBody(locked), undefined);
  reader.releaseLock();
});
