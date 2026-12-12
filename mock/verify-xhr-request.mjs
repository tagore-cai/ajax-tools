import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { upgradeGroups } from './ruleFixture.mjs';

const extension = path.resolve('.output/chrome-mv3');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xhr-request-rules-'));
const server = http.createServer((request, response) => {
  if (request.url === '/api/fail') {
    request.socket.destroy();
    return;
  }
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: Buffer.concat(chunks).toString(),
      }),
    );
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const responseVariant = (id, text) => ({
  id,
  open: true,
  conditions: [],
  conditionMode: 'all',
  responseText: text,
  language: 'javascript',
  bodyMode: 'replace',
});
const rule = (key, request, method, filters, text, extra = {}) => ({
  key,
  request,
  matchType: 'normal',
  matchMethod: method,
  open: true,
  filters,
  replacementUrl: extra.replacementUrl ?? '',
  replacementMethod: '',
  headers: '',
  requestPayloadText: '',
  responses: [responseVariant(`${key}-response`, text)],
});
const rules = [
  rule(
    'header',
    '/api/original',
    'GET',
    [{ id: 'header-filter', field: 'header', key: 'x-rule', op: 'eq', value: 'yes' }],
    'return JSON.stringify({mocked:true, original:JSON.parse(args.originalResponse).url, url:args.url,effectiveUrl:args.effectiveUrl})',
    { replacementUrl: '/api/target' },
  ),
  rule(
    'body',
    '/api/post',
    'POST',
    [{ id: 'body-filter', field: 'body', key: 'amount', op: 'eq', value: '7' }],
    'return JSON.stringify({matchedBody:true, original:JSON.parse(args.originalResponse).body})',
  ),
  rule('failure', '/api/fail', 'GET', [], 'return "must-not-mask-network-error"'),
  rule(
    'request-input',
    '/api/request-input',
    'POST',
    [{ id: 'request-body-filter', field: 'body', key: 'amount', op: 'eq', value: '7' }],
    'return JSON.stringify({matched:true, original:JSON.parse(args.originalResponse), body:JSON.parse(args.payload.requestPayload)})',
    { replacementUrl: '/api/request-target' },
  ),
  {
    ...rule(
      'captured-regex',
      `^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/relative(?:\\?[^#]*)?$`,
      'GET',
      [],
      'return {relative:true};',
    ),
    matchType: 'regex',
  },
  {
    ...rule('reuse', '/api/reuse', 'GET', [], ''),
    responses: [
      { ...responseVariant('reuse-response', ''), bodyMode: 'passthrough', responseHeaders: 'x-reused: first' },
    ],
  },
];

let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    headless: true,
    args: ['--no-first-run', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await worker.evaluate(
    async (groups) =>
      chrome.storage.local.set({ ajaxToolsSwitchOn: true, ajaxToolsSwitchOnNot200: true, ajaxDataList: groups }),
    upgradeGroups([
      {
        id: 'xhr',
        summaryText: 'XHR',
        headerClass: '',
        collapsed: false,
        collapseActiveKeys: [],
        interfaceList: rules,
      },
    ]),
  );
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator('.ajax-interceptor-container').waitFor();

  const headerResult = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', '/api/original');
        xhr.setRequestHeader('X-Rule', 'yes');
        xhr.setRequestHeader('X-Keep', 'preserved');
        xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
        xhr.onerror = () => reject(new Error('header XHR failed'));
        xhr.send();
      }),
  );
  assert.equal(headerResult.status, 200);
  assert.deepEqual(JSON.parse(headerResult.body), {
    mocked: true,
    original: '/api/target',
    url: `${origin}/api/original`,
    effectiveUrl: `${origin}/api/target`,
  });

  const bodyResult = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/post');
        xhr.setRequestHeader('content-type', 'application/json');
        xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
        xhr.onerror = () => reject(new Error('body XHR failed'));
        xhr.send('{"amount":7}');
      }),
  );
  assert.equal(bodyResult.status, 200);
  assert.deepEqual(JSON.parse(bodyResult.body), { matchedBody: true, original: '{"amount":7}' });

  const failureStatus = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', '/api/fail');
        xhr.onerror = () => resolve(xhr.status);
        xhr.send();
      }),
  );
  assert.equal(failureStatus, 0);
  const requestResult = await page.evaluate(async (origin) => {
    const input = new Request(`${origin}/api/request-input`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-input': 'yes' },
      body: '{"amount":7}',
    });
    const response = await fetch(input, {
      headers: { 'content-type': 'application/json', 'x-input': 'override' },
      credentials: 'include',
    });
    return response.json();
  }, origin);
  assert.equal(requestResult.matched, true);
  assert.equal(requestResult.original.url, '/api/request-target');
  assert.equal(requestResult.original.headers['x-input'], 'override');
  assert.deepEqual(requestResult.body, { amount: 7 });
  const explicitInit = await page.evaluate(
    async (origin) =>
      fetch(new Request(`${origin}/api/no-rule`, { method: 'POST', body: 'initial' }), {
        method: 'PUT',
        body: 'override',
        headers: { 'x-override': 'yes' },
      }).then((response) => response.json()),
    origin,
  );
  assert.equal(explicitInit.method, 'PUT');
  assert.equal(explicitInit.body, 'override');
  assert.equal(explicitInit.headers['x-override'], 'yes');
  const tupleHeaders = await page.evaluate(async () =>
    fetch('/api/no-rule', {
      headers: [
        ['X-Tuple', 'one'],
        ['X-Tuple', 'two'],
      ],
    }).then((response) => response.json()),
  );
  assert.equal(tupleHeaders.headers['x-tuple'], 'one, two');
  const relative = await page.evaluate(async () => {
    const fetched = await fetch('/api/relative').then((response) => response.json());
    const xhr = await new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('GET', '/api/relative');
      request.onload = () => resolve(JSON.parse(request.responseText));
      request.onerror = reject;
      request.send();
    });
    return { fetched, xhr };
  });
  assert.deepEqual(relative, { fetched: { relative: true }, xhr: { relative: true } });
  const cancelled = await page.evaluate(async (origin) => {
    const controller = new AbortController();
    controller.abort();
    try {
      await fetch(
        new Request(`${origin}/api/request-input`, { method: 'POST', body: '{"amount":7}', signal: controller.signal }),
      );
      return false;
    } catch (error) {
      return error.name === 'AbortError';
    }
  }, origin);
  assert.equal(cancelled, true);
  const reuse = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.onerror = reject;
        request.open('GET', '/api/reuse');
        request.onload = () => {
          const first = request.getResponseHeader('x-reused');
          request.open('GET', '/api/no-rule');
          request.onload = () => resolve([first, request.getResponseHeader('x-reused')]);
          request.send();
        };
        request.send();
      }),
  );
  assert.deepEqual(reuse, ['first', null]);
  console.log('全部通过（9 项：XHR 条件/改写/复用、网络失败、Request 参数/正文/取消、相对路径与数组请求头）');
} finally {
  await context?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(profile, { recursive: true, force: true });
}
