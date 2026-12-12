import assert from 'node:assert/strict';
import { captureInterceptor, startNetworkCapture, stopNetworkCapture } from '../src/utils/capture/networkCapture.ts';

const events = [];
globalThis.window = { postMessage: (event) => events.push(event) };
const bytes = Uint8Array.of(0, 128, 255, 65);
const response = (transport, originalResponse, responseType) => ({
  url: 'https://api.test/download',
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/octet-stream' },
  data: '',
  originalResponse,
  meta: { request: { method: 'GET', meta: { transport } }, responseType },
});
startNetworkCapture('api.test');
captureInterceptor.response(
  response('fetch', new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })),
);
captureInterceptor.response(response('xhr', { response: new Blob([bytes]) }, 'blob'));
captureInterceptor.response(response('xhr', { response: bytes.buffer }, 'arraybuffer'));
for (let attempt = 0; attempt < 100 && events.length < 3; attempt += 1) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}
assert.equal(events.length, 3);
for (const event of events) {
  assert.equal(event.isBase64, true);
  assert.deepEqual(
    Uint8Array.from(atob(event.body), (character) => character.charCodeAt(0)),
    bytes,
  );
}
captureInterceptor.response(response('xhr', { responseText: '\uFFFD' }, 'text'));
assert.equal(events.at(-1).body, undefined);
stopNetworkCapture();
console.log('全部通过（4 项：Fetch、XHR Blob/ArrayBuffer 逐字节保真，XHR 二进制文本模式不伪造空正文）');
