import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const extension = path.resolve('.output/chrome-mv3');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-response-'));
const bytes = [0, 128, 255, 65];
const server = http.createServer((request, response) => {
  if (request.url.startsWith('/api/')) {
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    response.end(Buffer.from(bytes));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end('<!doctype html><title>Empty responses</title>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const scenarios = [
  // 静态 Mock：命中即短路，正文就是这个方案自己的内容
  { id: 'empty', text: '', bodyMode: 'replace', expected: [], status: 200 },
  { id: 'whitespace', text: ' \n', bodyMode: 'replace', expected: [32, 10], status: 200 },
  // 正文为空但配了状态码 / 响应头：方案照样命中，返回空正文（不是占位）
  { id: 'empty-with-status', text: '', expected: [], status: 202 },
  // 只改状态码 / 响应头、响应体透传：必须拿到真实响应，所以是 JS 转换（空脚本 = 正文不动）
  { id: 'status-only', text: '', mode: 'transform', expected: bytes, status: 201 },
  { id: 'passthrough', text: 'ignored', bodyMode: 'passthrough', mode: 'transform', expected: bytes, status: 200 },
  // 静态内容带透传标记（只有外部数据会出现）：执行阶段只看内容形态，它就是静态 Mock，
  // 正文返回方案自己的内容（不会透传真实响应）
  {
    id: 'passthrough-static',
    text: 'ignored',
    bodyMode: 'passthrough',
    expected: [...new TextEncoder().encode('ignored')],
    status: 200,
  },
  { id: 'head', text: 'ignored', bodyMode: 'replace', expected: [], status: 200, method: 'HEAD' },
  ...[204, 205, 304].map((status) => ({
    id: `no-body-${status}`,
    text: 'ignored',
    bodyMode: 'replace',
    expected: [],
    status,
  })),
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
    async (cases) =>
      chrome.storage.local.set({
        ajaxToolsSwitchOn: true,
        ajaxDataList: [
          {
            id: 'empty-tests',
            summaryText: 'Empty tests',
            headerClass: '',
            collapsed: true,
            collapseActiveKeys: [],
            interfaceList: cases.map((scenario) => ({
              key: scenario.id,
              open: true,
              matchType: 'regex',
              matchMethod: scenario.method ?? 'GET',
              request: `/api/${scenario.id}$`,
              language: 'text/plain',
              lanes: { request: { enabled: true, schemes: [] }, response: { enabled: true } },
              // 静态 Mock 命中即短路、不发网络；JS 转换先发真实请求（空脚本 = 只改状态码与响应头）
              responses: [
                {
                  id: scenario.id,
                  open: true,
                  conditions: [],
                  conditionMode: 'all',
                  executionMode:
                    scenario.mode === 'transform' || scenario.id === 'passthrough-static' ? 'transform' : 'mock',
                  language: scenario.mode === 'transform' ? 'javascript' : 'text/plain',
                  responseText: scenario.text,
                  bodyMode: scenario.bodyMode,
                  statusCode: String(scenario.status),
                  responseHeaders: 'x-empty-test: applied',
                },
              ],
            })),
          },
        ],
      }),
    scenarios,
  );
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator('.ajax-interceptor-container').waitFor();
  for (const scenario of scenarios) {
    const result = await page.evaluate(async (entry) => {
      const response = await fetch(`/api/${entry.id}`, { method: entry.method ?? 'GET' });
      const cloned = response.clone();
      return {
        status: response.status,
        header: response.headers.get('x-empty-test'),
        body: [...new Uint8Array(await response.arrayBuffer())],
        clone: [...new Uint8Array(await cloned.arrayBuffer())],
        url: response.url,
      };
    }, scenario);
    assert.equal(result.status, scenario.status, `fetch status ${scenario.id}`);
    assert.equal(result.header, 'applied', `fetch response headers ${scenario.id}`);
    assert.deepEqual(result.body, scenario.expected, `fetch body ${scenario.id}`);
    assert.deepEqual(result.clone, scenario.expected, `fetch cloned body ${scenario.id}`);
    assert.equal(result.url, `${origin}/api/${scenario.id}`);
    console.log(`✔ Fetch ${scenario.id}: status, headers, bytes and clone`);
    for (const responseType of ['text', 'blob', 'arraybuffer', 'json']) {
      const actual = await page.evaluate(
        ({ entry, type }) =>
          new Promise((resolve, reject) => {
            const request = new XMLHttpRequest();
            request.open(entry.method ?? 'GET', `/api/${entry.id}`);
            request.responseType = type;
            request.onerror = () => reject(new Error('XHR failed'));
            request.onload = async () => {
              const value = request.response;
              const body =
                value instanceof Blob
                  ? [...new Uint8Array(await value.arrayBuffer())]
                  : value instanceof ArrayBuffer
                    ? [...new Uint8Array(value)]
                    : value;
              resolve({
                status: request.status,
                header: request.getResponseHeader('x-empty-test'),
                type: value === null ? 'null' : value.constructor.name,
                body,
              });
            };
            request.send();
          }),
        { entry: scenario, type: responseType },
      );
      assert.equal(actual.status, scenario.status, `XHR status ${scenario.id}/${responseType}`);
      assert.equal(actual.header, 'applied', `XHR response headers ${scenario.id}/${responseType}`);
      if (responseType === 'blob' || responseType === 'arraybuffer') {
        assert.equal(
          actual.type,
          responseType === 'blob' ? 'Blob' : 'ArrayBuffer',
          `XHR type ${scenario.id}/${responseType}`,
        );
        assert.deepEqual(actual.body, scenario.expected, `XHR bytes ${scenario.id}/${responseType}`);
      } else if (!scenario.expected.length) {
        assert.equal(actual.body, responseType === 'json' ? null : '', `XHR empty ${scenario.id}/${responseType}`);
      } else if (responseType === 'text' && scenario.id === 'whitespace') {
        assert.equal(actual.body, ' \n');
      }
    }
    console.log(`✔ XHR ${scenario.id}: text, Blob, ArrayBuffer and JSON`);
  }
  const tabId = await worker.evaluate(
    async (origin) => (await chrome.tabs.query({ url: `${origin}/*` }))[0].id,
    origin,
  );
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/unetwork.html?tabId=${tabId}`);
  await panel.waitForSelector('[data-testid="record"]');
  await panel.locator('[data-testid="record"]').click();
  await panel.waitForTimeout(150);
  await page.evaluate(async () => {
    window.__binaryCaptures = [];
    window.addEventListener('message', (event) => {
      if (
        event.data?.type === 'ajaxTools_capture' &&
        event.data.kind === 'http' &&
        event.data.url.includes('/api/capture-binary-')
      ) {
        window.__binaryCaptures.push(event.data);
      }
    });
    await fetch('/api/capture-binary-fetch').then((response) => response.arrayBuffer());
    for (const type of ['blob', 'arraybuffer']) {
      await new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open('GET', `/api/capture-binary-${type}`);
        request.responseType = type;
        request.onload = resolve;
        request.onerror = reject;
        request.send();
      });
    }
  });
  await page.waitForFunction(() => window.__binaryCaptures.length === 3);
  const captures = await page.evaluate(() =>
    window.__binaryCaptures.map((event) => ({
      url: event.url,
      isBase64: event.isBase64,
      bytes: Array.from(atob(event.body), (character) => character.charCodeAt(0)),
    })),
  );
  for (const capture of captures) {
    assert.equal(capture.isBase64, true, `binary capture ${capture.url}`);
    assert.deepEqual(capture.bytes, bytes);
    console.log(`✔ Binary capture preserves original bytes: ${capture.url}`);
  }
  console.log(`全部通过（${scenarios.length * 2 + captures.length} 项）`);
} finally {
  await context?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(profile, { recursive: true, force: true });
}
