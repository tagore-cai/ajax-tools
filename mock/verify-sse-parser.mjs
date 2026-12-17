import assert from 'node:assert/strict';
import { createSseParser } from '@ajax-tools/interceptor-core';
import {
  captureInterceptor,
  captureStreamingSse,
  startNetworkCapture,
  stopNetworkCapture,
} from '../src/utils/capture/networkCapture.ts';
import { headerValue, isEventStreamMime, isSseNetworkRequest } from '@ajax-tools/interceptor-core';

const text =
  '\uFEFF: heartbeat\r\nevent: tick\r\ndata:  leading \r\ndata: 中文🙂\r\n\r\ndata:\r\n\r\nevent: error\rdata:\r\rid: 12\nretry: 20\nunknown: ignored\ndata: final\n\n';
const expected = [
  { event: 'tick', data: ' leading \n中文🙂' },
  { event: 'message', data: '' },
  { event: 'error', data: '' },
  { event: 'message', data: 'final' },
];
let checks = 0;
for (let split = 0; split <= text.length; split += 1) {
  const frames = [];
  const parser = createSseParser((frame) => frames.push(frame));
  parser.push(text.slice(0, split));
  parser.push(text.slice(split));
  assert.deepEqual(frames, expected, `split ${split}`);
  checks += 1;
}
const frames = [];
const parser = createSseParser((frame) => frames.push(frame));
for (const character of text) parser.push(character);
assert.deepEqual(frames, expected);
parser.push('data: incomplete');
assert.deepEqual(frames, expected);
checks += 2;

const captured = [];
globalThis.window = { postMessage: (event) => captured.push(event) };
startNetworkCapture('test');
const bytes = new TextEncoder().encode(text);
const response = new Response(
  new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }),
  { headers: { 'Content-Type': 'TEXT/EVENT-STREAM; charset=utf-8' } },
);
captureStreamingSse(response, 'https://example.test/events');
assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
for (let attempt = 0; attempt < 200 && !captured.some((event) => event.sseState === 'closed'); attempt += 1) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
assert.deepEqual(
  captured.filter((event) => !event.sseState).map((event) => ({ event: event.eventName, data: event.body })),
  expected,
);
assert.deepEqual(
  captured.filter((event) => event.sseState).map((event) => event.sseState),
  ['open', 'closed'],
);
assert.equal(new Set(captured.map((event) => event.connectionId)).size, 1);
checks += 4;
stopNetworkCapture();

startNetworkCapture('test');
let liveController;
const live = new Response(
  new ReadableStream({
    start(controller) {
      liveController = controller;
    },
  }),
  { headers: { 'content-type': 'text/event-stream' } },
);
captureStreamingSse(live, 'https://example.test/live');
stopNetworkCapture();
const countBeforeResume = captured.length;
startNetworkCapture('test');
liveController.enqueue(new TextEncoder().encode('data: late\n\n'));
liveController.close();
assert.equal(await live.text(), 'data: late\n\n');
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(captured.length, countBeforeResume);
const empty = new Response(null, { status: 204, headers: { 'content-type': 'text/event-stream' } });
captureStreamingSse(empty, 'https://example.test/no-body');
assert.deepEqual(
  captured.slice(-2).map((event) => event.sseState),
  ['open', 'closed'],
);
checks += 3;
stopNetworkCapture();

assert.equal(
  headerValue({ 'cOnTeNt-TyPe': 'text/event-stream; charset=utf-8' }, 'content-type'),
  'text/event-stream; charset=utf-8',
);
assert.equal(isEventStreamMime('TEXT/EVENT-STREAM; charset=utf-8'), true);
assert.equal(isEventStreamMime('application/x-ndjson'), false);
assert.equal(
  isSseNetworkRequest({ resourceType: 'xmlhttprequest', requestHeaders: [['Accept', 'text/event-stream, */*']] }),
  true,
);
assert.equal(isSseNetworkRequest({ resourceType: 'eventsource' }), true);
assert.equal(
  isSseNetworkRequest({
    resourceType: 'xmlhttprequest',
    requestHeaders: [['Accept', 'application/json']],
    responseHeaders: [],
  }),
  false,
);
assert.equal(
  isSseNetworkRequest({
    resourceType: 'xmlhttprequest',
    requestHeaders: [['Accept', 'text/event-stream']],
    responseHeaders: [['content-type', 'application/json']],
  }),
  false,
);
checks += 7;

const beforeXhrCompletion = captured.length;
startNetworkCapture('test');
captureInterceptor.response({
  url: 'https://example.test/xhr-sse',
  status: 200,
  statusText: 'OK',
  headers: { 'cOnTeNt-TyPe': 'text/event-stream' },
  data: 'data: already captured\n\n',
  originalResponse: {},
  meta: {
    sseCaptured: true,
    request: { url: 'https://example.test/xhr-sse', method: 'GET', meta: { transport: 'xhr' } },
  },
});
assert.equal(captured.length, beforeXhrCompletion, 'XHR SSE completion must not emit a second generic HTTP capture');
captureInterceptor.response({
  url: 'https://example.test/json',
  status: 200,
  statusText: 'OK',
  headers: { 'cOnTeNt-TyPe': 'application/json' },
  data: '{"ok":true}',
  originalResponse: {},
  meta: { request: { url: 'https://example.test/json', method: 'GET', meta: { transport: 'xhr' } } },
});
assert.equal(captured.at(-1).kind, 'http');
assert.equal(captured.at(-1).mime, 'application/json');
const beforeMockSkip = captured.length;
captureInterceptor.response({
  url: 'https://example.test/mock',
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  data: '{"mock":true}',
  originalResponse: {},
  meta: { request: { url: 'https://example.test/mock', method: 'GET', mock: { kind: 'text' } } },
});
assert.equal(captured.length, beforeMockSkip, 'Mock response must not be captured a second time in response chain');
checks += 4;
stopNetworkCapture();
console.log(`全部通过（${checks} 项：所有字符分界、逐字节 UTF-8、空事件、原流不变）`);
