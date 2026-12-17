#!/usr/bin/env node
/**
 * 请求改写 · 引擎端到端：真实浏览器 + 真实扩展 + 会记录请求的本地服务。
 *
 * 覆盖用例清单（docs/request-rewrite-test-cases.md）里的浏览器层：
 *   A10 旧结构规则不拦截；B8 顺序赢家；
 *   C8–C17 静态 Mock / JS 转换 / 流与二进制 Mock / 非 200 改写 / 规则变更不影响在途请求；
 *   D15–D19 请求改写在 fetch / XHR / Request 入参下的真实表现；
 *   E1–E5 失败策略：回滚、跳过、旁路上报、修正后清除。
 *
 * 服务端的 /__log 记录每一个到达的请求：「Mock 命中」= 日志里没有这条请求。
 *
 * 用法：node mock/verify-request-rewrite-e2e.mjs
 * 前置：pnpm build（产物在 .output/chrome-mv3）
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXT = path.resolve('.output/chrome-mv3');
const BROWSER = process.env.BROWSER_BIN ?? '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const BIN_KEY = 'e2e-bin-request-rewrite';
const BIN_BYTES = [3, 1, 4, 1, 5, 9];

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed += 1;
  }
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? `：${detail}` : ''}`);
}
function section(title) {
  console.log(`\n[${title}]`);
}

/* ------------------------------------------------------------------ 本地服务 */

/** 到达服务端的请求：路径、方法、请求头、请求体 */
const requests = [];
const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const json = (status, payload, headers = {}) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
    response.end(JSON.stringify(payload));
  };
  if (url.pathname === '/__log') return json(200, requests);
  if (url.pathname === '/__log/clear') {
    requests.length = 0;
    return json(200, { ok: true });
  }
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const body = Buffer.concat(chunks).toString();
    requests.push({ path: request.url, method: request.method, headers: request.headers, body });
    if (url.pathname === '/api/status') {
      const code = Number(url.searchParams.get('code') || 200);
      return json(code, { real: code, path: request.url });
    }
    if (url.pathname === '/api/slow') {
      setTimeout(() => json(200, { real: 'slow', path: request.url }), 1200);
      return undefined;
    }
    if (url.pathname === '/api/sse') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      response.write('data: {"real":"sse"}\n\n');
      response.end('data: [DONE]\n\n');
      return undefined;
    }
    // 其余一律回显：服务端眼里的这次请求
    return json(200, { path: request.url, method: request.method, headers: request.headers, body });
  });
  return undefined;
});
// 真实 WebSocket 升级也会进日志：Mock 没生效时这里能看出来
server.on('upgrade', (request, socket) => {
  requests.push({ path: request.url, method: 'UPGRADE', headers: request.headers, body: '' });
  socket.destroy();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const serverLog = async () => (await fetch(`${ORIGIN}/__log`)).json();
const clearLog = () => fetch(`${ORIGIN}/__log/clear`);
const pathsInLog = async () => (await serverLog()).map((entry) => entry.path);

/* ------------------------------------------------------------------ 规则夹具（当前模型） */

const scheme = (id, actions, extra = {}) => ({
  id,
  enabled: true,
  conditions: [],
  conditionMode: 'all',
  actions,
  ...extra,
});
const mock = (id, responseText, extra = {}) => ({
  id,
  open: true,
  conditions: [],
  conditionMode: 'all',
  executionMode: 'mock',
  responseText,
  language: 'json',
  ...extra,
});
const transform = (id, responseText, extra = {}) => ({
  id,
  open: true,
  conditions: [],
  conditionMode: 'all',
  executionMode: 'transform',
  responseText,
  language: 'javascript',
  ...extra,
});
const rule = (
  key,
  request,
  { schemes = [], responses = [], requestEnabled = true, responseEnabled = true, ...extra } = {},
) => ({
  key,
  open: true,
  matchType: 'normal',
  matchMethod: '',
  request,
  requestDes: '',
  replacementStatusCode: '',
  responseText: '',
  language: 'json',
  sseKeepOpen: false,
  lanes: { request: { enabled: requestEnabled, schemes }, response: { enabled: responseEnabled } },
  filters: [
    {
      id: `${key}-case`,
      field: 'query',
      key: 'case',
      op: 'eq',
      value: new URL(request, ORIGIN).searchParams.get('case'),
    },
  ],
  responses,
  ...extra,
});

/* ------------------------------------------------------------------ 浏览器 */

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'request-rewrite-e2e-'));
let context;
let page;
const pageErrors = [];
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: BROWSER,
    headless: true,
    args: [
      '--no-first-run',
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      '--enable-unsafe-extension-debugging',
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extId = new URL(worker.url()).host;
  const rulePage = await context.newPage();
  await rulePage.goto(`chrome-extension://${extId}/main.html`, { waitUntil: 'domcontentloaded' });
  await rulePage.waitForSelector('.at-topbar', { timeout: 10000 });

  /** 直接写 storage 种规则（等价于外部导入），等页面脚本同步 */
  async function seed(rules, settings = {}) {
    await worker.evaluate(
      async ({ rules, settings }) => {
        await chrome.storage.local.set({
          ajaxDataList: [{ summaryText: 'e2e', collapseActiveKeys: [], headerClass: '', interfaceList: rules }],
          ajaxToolsSwitchOn: true,
          ajaxToolsSwitchOnNot200: true,
          ...settings,
        });
      },
      { rules, settings },
    );
    await page.waitForTimeout(450);
  }
  const readStored = () => worker.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList);
  /** 走正式保存通道（规则变更队列）替换规则列表：界面里的“保存”就是这条路 */
  const saveThroughQueue = async (rules) =>
    rulePage.evaluate(async (rules) => {
      const read = await chrome.runtime.sendMessage({ type: 'ajaxTools_rules', version: 1, action: 'read' });
      const result = await chrome.runtime.sendMessage({
        type: 'ajaxTools_rules',
        action: 'mutate',
        mutation: {
          version: 1,
          operationId: crypto.randomUUID(),
          basedOnRevision: read.snapshot.revision,
          patches: [],
          replacement: [{ summaryText: 'e2e', collapseActiveKeys: [], headerClass: '', interfaceList: rules }],
        },
      });
      return result.status;
    }, rules);
  const failures = () =>
    worker.evaluate(async () =>
      Object.values((await chrome.storage.session.get('ajaxToolsRuleFailures')).ajaxToolsRuleFailures ?? {}),
    );

  const fetchJson = (path, init) =>
    page.evaluate(
      async ([url, options]) => {
        const response = await fetch(url, options);
        const headers = {};
        response.headers.forEach((value, name) => {
          headers[name] = value;
        });
        return {
          status: response.status,
          headers,
          text: await response.text(),
          type: response.type,
          url: response.url,
        };
      },
      [path, init],
    );
  const xhr = (path, options = {}) =>
    page.evaluate(
      ([url, init]) =>
        new Promise((resolve, reject) => {
          const request = new XMLHttpRequest();
          request.open(init.method ?? 'GET', url);
          for (const [name, value] of Object.entries(init.headers ?? {})) request.setRequestHeader(name, value);
          if (init.responseType) {
            request.responseType = init.responseType;
          }
          request.onload = () => {
            let response = request.response;
            if (init.responseType === 'arraybuffer') {
              response = [...new Uint8Array(response)];
            }
            if (init.responseType === 'blob') {
              response = { size: response.size, type: response.type };
            }
            resolve({
              status: request.status,
              response,
              responseText: init.responseType ? undefined : request.responseText,
              custom: request.getResponseHeader('x-custom'),
              type: request.getResponseHeader('content-type'),
            });
          };
          request.onerror = () => reject(new Error('xhr network error'));
          request.send(init.body);
        }),
      [path, options],
    );

  page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(String(error.message).slice(0, 300)));
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('.ajax-interceptor-container').waitFor();
  await page.waitForFunction(() => window.__ajaxToolsPageScript === true, null, { timeout: 10000 });

  /* ============ A10 旧结构规则 ============ */
  section('A10 旧结构规则不拦截');
  await clearLog();
  await seed([
    {
      key: 'legacy',
      open: true,
      matchType: 'normal',
      matchMethod: '',
      request: '/api/echo?case=legacy',
      requestDes: 'legacy',
      replacementMethod: '',
      replacementUrl: '',
      replacementStatusCode: '200',
      headers: '',
      requestPayloadText: '',
      responseText: '{"__mock":"legacy"}',
      language: 'json',
      sseKeepOpen: false,
    },
  ]);
  const legacy = await fetchJson('/api/echo?case=legacy');
  check(
    '旧结构规则不生效：页面拿到真实响应',
    JSON.parse(legacy.text).path === '/api/echo?case=legacy',
    legacy.text.slice(0, 80),
  );
  check('真实请求已发出', (await pathsInLog()).includes('/api/echo?case=legacy'));
  // 打开面板 = 走规则队列读取：读取入口把旧结构规则滤掉并写回
  await rulePage.evaluate(() => chrome.runtime.sendMessage({ type: 'ajaxTools_rules', version: 1, action: 'read' }));
  await page.waitForTimeout(300);
  const legacyStored = await readStored();
  check(
    '读取入口把旧结构规则丢弃：分组里不再有它',
    legacyStored[0]?.interfaceList?.length === 0,
    JSON.stringify(legacyStored[0]?.interfaceList?.map((item) => item.key)),
  );

  /* ============ B8 顺序赢家 ============ */
  section('B8 全局顺序 first-match');
  const broad = () => rule('broad', '/api/echo?case=b8', { responses: [mock('broad-m', '{"__mock":"broad"}')] });
  const exact = () =>
    rule('exact', `${ORIGIN}/api/echo?case=b8&x=1`, {
      matchType: 'eq',
      responses: [mock('exact-m', '{"__mock":"exact"}')],
    });
  await seed([broad(), exact()]);
  check('宽泛规则在前：命中宽泛规则', JSON.parse((await fetchJson('/api/echo?case=b8&x=1')).text).__mock === 'broad');
  await seed([exact(), broad()]);
  check('精确规则在前：命中精确规则', JSON.parse((await fetchJson('/api/echo?case=b8&x=1')).text).__mock === 'exact');

  /* ============ C8–C10 静态 Mock ============ */
  section('C8–C10 静态 Mock：不发网络、状态码与响应头、XHR 各 responseType');
  await clearLog();
  await seed([
    rule('c8', '/api/echo?case=c8', { responses: [mock('c8-m', '{"__mock":"c8"}', { statusCode: '201' })] }),
  ]);
  const c8Fetch = await fetchJson('/api/echo?case=c8', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"real":true}',
  });
  check('C8 fetch：拿到 Mock 内容', c8Fetch.text === '{"__mock":"c8"}', c8Fetch.text);
  check('C8 fetch：状态码是方案配置的 201', c8Fetch.status === 201, String(c8Fetch.status));
  const c8Xhr = await xhr('/api/echo?case=c8', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"real":true}',
  });
  check(
    'C8 XHR：拿到 Mock 内容与 201',
    c8Xhr.status === 201 && c8Xhr.responseText === '{"__mock":"c8"}',
    `${c8Xhr.status} ${c8Xhr.responseText}`,
  );
  check('C8 服务端没有收到这条 POST', (await serverLog()).length === 0, JSON.stringify(await pathsInLog()));

  await seed([
    rule('c9', '/api/echo?case=c9', {
      responses: [
        mock('c9-m', '{"__mock":"c9"}', {
          responseHeaders: 'content-type: application/problem+json\nx-custom: from-mock',
        }),
      ],
    }),
  ]);
  const c9 = await fetchJson('/api/echo?case=c9');
  check('C9 自定义响应头', c9.headers['x-custom'] === 'from-mock', JSON.stringify(c9.headers));
  check(
    'C9 content-type 按方案覆写',
    String(c9.headers['content-type']).startsWith('application/problem+json'),
    c9.headers['content-type'],
  );
  const c9Xhr = await xhr('/api/echo?case=c9');
  check('C9 XHR 也读得到自定义响应头', c9Xhr.custom === 'from-mock', String(c9Xhr.custom));
  const c9Default = await (async () => {
    await seed([rule('c9d', '/api/echo?case=c9d', { responses: [mock('c9d-m', '{"__mock":"c9d"}')] })]);
    return fetchJson('/api/echo?case=c9d');
  })();
  check(
    'C9 未写 content-type 的 JSON Mock 默认 application/json',
    String(c9Default.headers['content-type']).includes('application/json'),
    c9Default.headers['content-type'],
  );

  await seed([rule('c10', '/api/echo?case=c10', { responses: [mock('c10-m', '{"__mock":"c10","n":1}')] })]);
  const c10Text = await xhr('/api/echo?case=c10');
  const c10Json = await xhr('/api/echo?case=c10', { responseType: 'json' });
  const c10Blob = await xhr('/api/echo?case=c10', { responseType: 'blob' });
  const c10Buffer = await xhr('/api/echo?case=c10', { responseType: 'arraybuffer' });
  const c10TextType = await xhr('/api/echo?case=c10', { responseType: 'text' });
  check(
    'C10 responseType 默认：responseText 是 Mock 原文',
    c10Text.responseText === '{"__mock":"c10","n":1}',
    String(c10Text.responseText),
  );
  check(
    'C10 responseType=json：已解析的对象',
    c10Json.response?.__mock === 'c10' && c10Json.response?.n === 1,
    JSON.stringify(c10Json.response),
  );
  check(
    'C10 responseType=blob：大小与类型正确',
    c10Blob.response?.size === '{"__mock":"c10","n":1}'.length &&
      String(c10Blob.response?.type).includes('application/json'),
    JSON.stringify(c10Blob.response),
  );
  check(
    'C10 responseType=arraybuffer：字节正确',
    JSON.stringify(c10Buffer.response) === JSON.stringify([...new TextEncoder().encode('{"__mock":"c10","n":1}')]),
    JSON.stringify(c10Buffer.response),
  );
  check(
    'C10 responseType=text：response 是 Mock 原文',
    c10TextType.response === '{"__mock":"c10","n":1}',
    String(c10TextType.response),
  );
  const c10Events = await page.evaluate(
    (url) =>
      new Promise((resolve, reject) => {
        const request = new XMLHttpRequest();
        const snapshots = [];
        request.open('GET', url);
        request.addEventListener('progress', function (event) {
          snapshots.push({
            via: 'listener',
            type: event.type,
            loaded: event.loaded,
            total: event.total,
            lengthComputable: event.lengthComputable,
            thisIsXhr: this === request,
            targetIsXhr: event.target === request,
            isProgress: typeof ProgressEvent === 'function' && event instanceof ProgressEvent,
          });
        });
        request.onload = function (event) {
          snapshots.push({
            via: 'handler',
            type: event.type,
            loaded: event.loaded,
            total: event.total,
            lengthComputable: event.lengthComputable,
            thisIsXhr: this === request,
            targetIsXhr: event.target === request,
            isProgress: typeof ProgressEvent === 'function' && event instanceof ProgressEvent,
          });
        };
        request.addEventListener('loadend', function (event) {
          snapshots.push({
            via: 'listener',
            type: event.type,
            loaded: event.loaded,
            total: event.total,
            lengthComputable: event.lengthComputable,
            thisIsXhr: this === request,
            targetIsXhr: event.target === request,
            isProgress: typeof ProgressEvent === 'function' && event instanceof ProgressEvent,
          });
          resolve(snapshots);
        });
        request.onerror = () => reject(new Error('c10 events xhr failed'));
        request.send();
      }),
    '/api/echo?case=c10',
  );
  const c10Progress = c10Events.find((event) => event.type === 'progress');
  const c10Load = c10Events.find((event) => event.type === 'load');
  const c10Loadend = c10Events.find((event) => event.type === 'loadend');
  check(
    'C10 XHR Mock 事件：ProgressEvent 且 this/target 是 xhr',
    !!c10Progress &&
      !!c10Load &&
      !!c10Loadend &&
      [c10Progress, c10Load, c10Loadend].every(
        (event) =>
          event.isProgress &&
          event.lengthComputable === true &&
          event.loaded === '{"__mock":"c10","n":1}'.length &&
          event.total === '{"__mock":"c10","n":1}'.length &&
          event.thisIsXhr === true &&
          event.targetIsXhr === true,
      ) &&
      c10Events.find((event) => event.via === 'handler' && event.type === 'load')?.thisIsXhr === true,
    JSON.stringify(c10Events),
  );

  /* ============ C11–C12 JS 转换 ============ */
  section('C11–C12 JS 转换：先发真实请求再改响应');
  await clearLog();
  await seed([
    rule('c11', '/api/echo?case=c11', {
      responses: [
        transform(
          'c11-t',
          'const real = JSON.parse(args.originalResponse);\nreturn JSON.stringify({ __mock: "c11", sawPath: real.path, method: args.method, body: args.payload.requestPayload });',
          { statusCode: '' },
        ),
      ],
    }),
  ]);
  const c11 = await fetchJson('/api/echo?case=c11', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"a":1}',
  });
  const c11Json = JSON.parse(c11.text);
  check(
    'C11 返回值由 args.originalResponse 计算得到',
    c11Json.__mock === 'c11' && c11Json.sawPath === '/api/echo?case=c11',
    c11.text,
  );
  check(
    'C11 脚本拿得到原始 method 与请求体',
    c11Json.method === 'POST' && c11Json.body === '{"a":1}',
    JSON.stringify([c11Json.method, c11Json.body]),
  );
  check('C11 服务端收到了真实请求', (await pathsInLog()).includes('/api/echo?case=c11'));
  check('C11 未指定状态码：保持真实状态码', c11.status === 200, String(c11.status));

  await seed([
    rule('c12', '/api/status?case=c12', {
      responses: [
        transform('c12-t', 'return "ignored";', {
          bodyMode: 'passthrough',
          statusCode: '299',
          responseHeaders: 'x-transform: yes',
        }),
      ],
    }),
  ]);
  const c12 = await fetchJson('/api/status?case=c12&code=404');
  check('C12 只改状态码：404 → 299', c12.status === 299, String(c12.status));
  check('C12 只改响应头', c12.headers['x-transform'] === 'yes', JSON.stringify(c12.headers));
  check(
    'C12 响应体保持服务端原文（脚本不执行）',
    c12.text === JSON.stringify({ real: 404, path: '/api/status?case=c12&code=404' }),
    c12.text,
  );
  await seed([rule('c12b', '/api/echo?case=c12b', { responses: [transform('c12b-t', 'return;')] })]);
  check(
    'C12 脚本没有返回值：响应体保持原文',
    (await fetchJson('/api/echo?case=c12b')).text.includes('"path":"/api/echo?case=c12b"'),
  );

  /* ============ C13 Mock 命中后 abort ============ */
  section('C13 Mock 命中后页面 abort');
  await seed([rule('c13', '/api/echo?case=c13', { responses: [mock('c13-m', '{"__mock":"c13"}')] })]);
  const c13 = await page.evaluate(async (url) => {
    const before = new AbortController();
    before.abort();
    let preAborted;
    try {
      await fetch(url, { signal: before.signal });
      preAborted = 'resolved';
    } catch (error) {
      preAborted = error.name;
    }
    const during = new AbortController();
    const response = await fetch(url, { signal: during.signal });
    during.abort();
    let bodyRead;
    try {
      bodyRead = await response.text();
    } catch (error) {
      bodyRead = error.name;
    }
    return { preAborted, bodyRead, status: response.status };
  }, '/api/echo?case=c13');
  check('C13 发起前已 abort：按 AbortError 收尾', c13.preAborted === 'AbortError', c13.preAborted);
  check('C13 拿到响应后 abort：读正文按 AbortError 收尾', c13.bodyRead === 'AbortError', String(c13.bodyRead));

  /* ============ C14 SSE / WebSocket / 二进制 Mock ============ */
  section('C14 SSE / WebSocket / 二进制 Mock：不发真实连接，父规则上的请求改写不执行');
  await clearLog();
  // 父规则带一条“把 URL 改到别处”的请求改写：Mock 命中时请求根本不发，这条改写不该留下痕迹
  const misleading = () =>
    scheme('c14-rewrite', {
      url: `${ORIGIN}/api/echo`,
      querySource: 'target',
      queryBase: [['case', 'rewritten-by-c14']],
    });
  await seed([
    rule('c14-sse', '/api/sse?case=c14', {
      schemes: [misleading()],
      responses: [
        mock('c14-sse-m', 'data: {"mock":"sse","seq":1}\n\ndata: {"seq":2}\n\n', {
          language: 'sse',
          streamKind: 'sse',
        }),
      ],
    }),
    rule('c14-ws', '/ws/echo?case=c14', {
      schemes: [misleading()],
      responses: [
        mock('c14-ws-m', '< {"mock":"ws"}\n> {"reply":"pong-from-mock"}\n', {
          language: 'websocket',
          streamKind: 'ws',
        }),
      ],
    }),
    rule('c14-bin', '/api/bin?case=c14', {
      schemes: [misleading()],
      responses: [mock('c14-bin-m', '', { language: 'binary', binaryKey: BIN_KEY })],
    }),
  ]);
  const c14Sse = await page.evaluate(
    (url) =>
      new Promise((resolve) => {
        const source = new EventSource(url);
        const messages = [];
        source.onmessage = (event) => {
          messages.push(event.data);
          if (messages.length >= 2) {
            source.close();
            resolve({ messages });
          }
        };
        setTimeout(() => {
          source.close();
          resolve({ messages });
        }, 4000);
      }),
    '/api/sse?case=c14',
  );
  check(
    'C14 SSE Mock：页面收到 Mock 帧',
    c14Sse.messages.join('|').includes('"mock":"sse"') && c14Sse.messages.length === 2,
    JSON.stringify(c14Sse),
  );
  const c14SseFetch = await fetchJson('/api/sse?case=c14');
  check(
    'C14 SSE Mock 经 fetch：正文是帧文本',
    c14SseFetch.text.includes('data: {"mock":"sse","seq":1}') &&
      String(c14SseFetch.headers['content-type']).includes('text/event-stream'),
    c14SseFetch.text.slice(0, 60),
  );
  const c14Ws = await page.evaluate(
    (url) =>
      new Promise((resolve) => {
        const socket = new WebSocket(url);
        const messages = [];
        const timer = setTimeout(() => {
          try {
            socket.close();
          } catch {
            /* 已关闭 */
          }
          resolve({ messages, timedOut: true });
        }, 4000);
        socket.onopen = () => socket.send('ping');
        socket.onmessage = (event) => {
          messages.push(String(event.data));
          if (messages.length >= 2) {
            clearTimeout(timer);
            const state = socket.readyState;
            socket.close();
            resolve({ messages, state });
          }
        };
        socket.onerror = () => {
          clearTimeout(timer);
          resolve({ messages, error: true });
        };
      }),
    `${ORIGIN.replace('http:', 'ws:')}/ws/echo?case=c14`,
  );
  check(
    'C14 WebSocket Mock：收到下行帧与回帧',
    c14Ws.messages.join('|').includes('"mock":"ws"') && c14Ws.messages.join('|').includes('pong-from-mock'),
    JSON.stringify(c14Ws),
  );
  check('C14 WebSocket Mock：连接保持 OPEN', c14Ws.state === 1, String(c14Ws.state));
  check(
    'C14 SSE / WebSocket：服务端没有收到真实连接',
    !(await serverLog()).some((entry) => entry.path.includes('case=c14') || entry.method === 'UPGRADE'),
    JSON.stringify(await pathsInLog()),
  );
  check(
    'C14 Mock 命中：父规则上的请求改写没有执行（没有改写后的请求）',
    !(await pathsInLog()).includes('/api/echo?case=rewritten-by-c14'),
  );

  // 二进制：Blob 本体在扩展的 IndexedDB 里（模拟用户上传过文件）
  const blobPage = await context.newPage();
  await blobPage.goto(`chrome-extension://${extId}/manifest.json`);
  const blobSeeded = await blobPage.evaluate(
    async ([key, bytes]) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('ajax-tools-response-cache', 3);
        // 库还没建时按扩展自己的结构建（已存在则不会触发升级）
        request.onupgradeneeded = () => {
          for (const name of ['bodies', 'entries']) {
            if (request.result.objectStoreNames.contains(name)) continue;
            const store = request.result.createObjectStore(name, { keyPath: 'key' });
            for (const index of ['hostname', 'ruleKey', 'type', 'lastAccessed']) store.createIndex(index, index);
          }
          if (!request.result.objectStoreNames.contains('operations')) {
            const store = request.result.createObjectStore('operations', { keyPath: 'id' });
            store.createIndex('createdAt', 'createdAt');
            store.createIndex('expiresAt', 'expiresAt');
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const now = Date.now();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('entries', 'readwrite');
        tx.objectStore('entries').put({
          key,
          type: 'blob',
          blob: new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }),
          hostname: '127.0.0.1',
          ruleKey: 'c14-bin',
          mime: 'application/octet-stream',
          url: '',
          createdAt: now,
          lastAccessed: now,
          persisted: true,
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    },
    [BIN_KEY, BIN_BYTES],
  );
  await blobPage.close();
  check('C14 二进制文件已放进扩展的 IndexedDB', blobSeeded === true);
  // Blob 由页面脚本异步预取：第一次请求可能还在预取，等它就绪后再做断言
  let binBody = null;
  for (let attempt = 0; attempt < 6 && !binBody; attempt += 1) {
    binBody = await page
      .evaluate(async (url) => {
        const response = await fetch(url);
        if (response.status !== 200) return null;
        const buffer = await response.arrayBuffer();
        return response.headers.get('content-type')?.includes('application/octet-stream')
          ? [...new Uint8Array(buffer)]
          : null;
      }, '/api/bin?case=c14')
      .catch(() => null);
    if (!binBody) {
      await page.waitForTimeout(500);
    }
  }
  await clearLog();
  const c14Bin = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return { bytes: [...new Uint8Array(await response.arrayBuffer())], type: response.headers.get('content-type') };
  }, '/api/bin?case=c14');
  check(
    'C14 二进制 Mock：字节与文件一致',
    JSON.stringify(c14Bin.bytes) === JSON.stringify(BIN_BYTES),
    JSON.stringify(c14Bin.bytes),
  );
  check(
    'C14 二进制 Mock：content-type 取文件类型',
    String(c14Bin.type).includes('application/octet-stream'),
    String(c14Bin.type),
  );
  check('C14 二进制 Mock：服务端没有收到请求', (await serverLog()).length === 0, JSON.stringify(await pathsInLog()));

  // 对照：同一个父规则关掉响应分区 → Mock 不参与，请求改写照常执行
  await clearLog();
  await seed([
    rule('c14-off', '/api/sse?case=c14', {
      schemes: [
        scheme('c14-off-s', {
          url: `${ORIGIN}/api/sse`,
          querySource: 'target',
          queryBase: [['case', 'rewritten-by-c14']],
        }),
      ],
      responseEnabled: false,
      responses: [mock('c14-off-m', 'data: {"mock":"sse"}\n\n', { language: 'sse', streamKind: 'sse' })],
    }),
  ]);
  const c14Off = await page.evaluate(
    (url) =>
      new Promise((resolve) => {
        const source = new EventSource(url);
        const messages = [];
        source.onmessage = (event) => {
          messages.push(event.data);
        };
        setTimeout(() => {
          source.close();
          resolve({ messages });
        }, 1200);
      }),
    '/api/sse?case=c14',
  );
  check(
    'C14 对照（响应分区关闭）：收到的是真实 SSE',
    c14Off.messages.includes('{"real":"sse"}'),
    JSON.stringify(c14Off),
  );
  check(
    'C14 对照：请求改写已执行（服务端在改写后的地址收到请求）',
    (await pathsInLog()).includes('/api/sse?case=rewritten-by-c14'),
    JSON.stringify(await pathsInLog()),
  );

  /* ============ C15–C16 非 200 改写 ============ */
  section('C15–C16 非 200 改写只在转换方案命中时生效');
  const notMatching = () => [{ id: 'c15-cond', field: 'query', key: 'debug', op: 'eq', value: '1' }];
  await seed([
    rule('c15', '/api/status?case=c15', {
      responses: [transform('c15-t', 'return JSON.stringify({ __mock: "c15" });', { conditions: notMatching() })],
    }),
  ]);
  const c15 = await fetchJson('/api/status?case=c15&code=503');
  check('C15 没有转换方案命中：真实状态码 503 不变', c15.status === 503, String(c15.status));
  check(
    'C15 响应体是服务端原文',
    c15.text === JSON.stringify({ real: 503, path: '/api/status?case=c15&code=503' }),
    c15.text,
  );
  const c15Hit = await fetchJson('/api/status?case=c15&code=503&debug=1');
  check(
    'C15 同一条规则，条件命中后按 JS 转换',
    JSON.parse(c15Hit.text).__mock === 'c15' && c15Hit.status === 200,
    `${c15Hit.status} ${c15Hit.text}`,
  );
  await seed([
    rule('c16', '/api/status?case=c16', {
      responses: [transform('c16-t', 'return JSON.stringify({ __mock: "c16" });')],
    }),
  ]);
  const c16 = await fetchJson('/api/status?case=c16&code=503');
  check('C16 转换命中且未指定状态码：503 → 200', c16.status === 200, String(c16.status));
  await seed([
    rule('c16b', '/api/status?case=c16b', {
      responses: [transform('c16b-t', 'return JSON.stringify({ __mock: "c16b" });', { statusCode: '418' })],
    }),
  ]);
  check(
    'C16 转换自己指定了状态码：以方案为准（418）',
    (await fetchJson('/api/status?case=c16b&code=503')).status === 418,
  );
  await seed(
    [
      rule('c16c', '/api/status?case=c16c', {
        responses: [transform('c16c-t', 'return JSON.stringify({ __mock: "c16c" });')],
      }),
    ],
    { ajaxToolsSwitchOnNot200: false },
  );
  check('C16 「非 200 改写」开关关闭：保持 503', (await fetchJson('/api/status?case=c16c&code=503')).status === 503);
  await seed([
    rule('c16d', '/api/status?case=c16d', { responses: [mock('c16d-m', '{"__mock":"c16d"}', { statusCode: '503' })] }),
  ]);
  const c16d = await fetchJson('/api/status?case=c16d&code=200');
  check(
    'C16 静态 Mock 指定 503：返回 503（Mock 是最终结果，不再被改写）',
    c16d.status === 503 && c16d.text === '{"__mock":"c16d"}',
    `${c16d.status} ${c16d.text}`,
  );
  // 按 status 分流：真实状态码参与 JS 转换的条件
  await seed([
    rule('c16e', '/api/status?case=c16e', {
      responses: [
        transform('c16e-5xx', 'return JSON.stringify({ __mock: "server-error" });', {
          conditions: [{ id: 'c16e-status', field: 'status', op: 'gt', value: '499' }],
        }),
        transform('c16e-ok', 'return JSON.stringify({ __mock: "ok" });'),
      ],
    }),
  ]);
  check(
    'C16 status 条件命中 5xx 分支',
    JSON.parse((await fetchJson('/api/status?case=c16e&code=503')).text).__mock === 'server-error',
  );
  check(
    'C16 status 条件不命中时落到下一条',
    JSON.parse((await fetchJson('/api/status?case=c16e&code=200')).text).__mock === 'ok',
  );

  /* ============ C17 规则变更不影响在途请求 ============ */
  section('C17 请求发出后修改规则：本次响应仍按发出时的规则处理');
  await clearLog();
  const c17Rule = (tag) =>
    rule('c17', '/api/slow?case=c17', {
      responses: [transform('c17-t', `return JSON.stringify({ __mock: "${tag}" });`)],
    });
  await seed([c17Rule('before')]);
  const inflight = fetchJson('/api/slow?case=c17');
  await page.waitForTimeout(300);
  await seed([c17Rule('after')]);
  const c17 = await inflight;
  check('C17 在途请求按发出时的规则转换', JSON.parse(c17.text).__mock === 'before', c17.text);
  check('C17 之后的新请求按新规则转换', JSON.parse((await fetchJson('/api/slow?case=c17')).text).__mock === 'after');
  const inflightMock = fetchJson('/api/slow?case=c17');
  await page.waitForTimeout(300);
  await seed([rule('c17', '/api/slow?case=c17', { responses: [mock('c17-m', '{"__mock":"now-mock"}')] })]);
  check('C17 改成静态 Mock 不影响已发出的请求', JSON.parse((await inflightMock).text).__mock === 'after');

  /* ============ D15–D16 fetch / XHR 请求改写 ============ */
  section('D15–D16 fetch 与 XHR：改 URL、query、请求头、JSON 字段');
  const structured = (suffix) =>
    scheme(`d15-${suffix}`, {
      url: `${ORIGIN}/api/echo`,
      querySource: 'original',
      query: [
        { op: 'set', name: 'page', value: '2' },
        { op: 'remove', name: 'drop' },
        { op: 'set', name: 'tag', value: 'one' },
      ],
      headers: [
        { op: 'set', name: 'x-token', value: 't1' },
        { op: 'remove', name: 'x-remove' },
        { op: 'set', name: 'X-Case', value: 'kept' },
      ],
      body: {
        mode: 'fields',
        fields: [
          { op: 'set', path: 'a.b', value: '2' },
          { op: 'remove', path: 'gone' },
          { op: 'set', path: 'extra.enabled', value: 'true' },
        ],
      },
    });
  const rewriteRequest = {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-remove': 'bye', 'X-Keep': 'yes' },
    body: JSON.stringify({ a: { b: 1, c: 3 }, gone: true, keep: 1 }),
  };
  const viewOf = (entry) => ({
    path: entry.path,
    method: entry.method,
    token: entry.headers['x-token'],
    removed: entry.headers['x-remove'],
    kept: entry.headers['x-keep'],
    upper: entry.headers['x-case'],
    body: entry.body,
  });
  await clearLog();
  await seed([rule('d15', '/api/echo?case=d15', { schemes: [structured('fetch')], responses: [] })]);
  const d15 = await fetchJson('/api/echo?case=d15&drop=1&drop=2&keep=yes&tag=two', rewriteRequest);
  check(
    'D15 fetch：页面拿到真实响应',
    d15.status === 200 && JSON.parse(d15.text).path === '/api/echo?case=d15&keep=yes&tag=one&page=2',
    d15.text.slice(0, 120),
  );
  const d15View = viewOf((await serverLog()).at(-1));
  check(
    'D15 改 URL 后原 query 保留，设置 / 移除按行生效',
    d15View.path === '/api/echo?case=d15&keep=yes&tag=one&page=2',
    d15View.path,
  );
  check(
    'D15 请求头：设置的带上、移除的不发、未动的保留',
    d15View.token === 't1' && d15View.removed === undefined && d15View.kept === 'yes' && d15View.upper === 'kept',
    JSON.stringify(d15View),
  );
  check(
    'D15 请求体：JSON 字段设置 / 移除 / 新增',
    d15View.body === JSON.stringify({ a: { b: 2, c: 3 }, keep: 1, extra: { enabled: true } }),
    d15View.body,
  );

  await clearLog();
  await seed([rule('d16', '/api/echo?case=d16', { schemes: [structured('xhr')], responses: [] })]);
  const d16 = await xhr('/api/echo?case=d16&drop=1&drop=2&keep=yes&tag=two', rewriteRequest);
  check(
    'D16 XHR：页面拿到真实响应',
    d16.status === 200 && JSON.parse(d16.responseText).path === '/api/echo?case=d16&keep=yes&tag=one&page=2',
    String(d16.responseText).slice(0, 120),
  );
  const d16View = viewOf((await serverLog()).at(-1));
  check('D16 XHR：query 与 fetch 一致', d16View.path === '/api/echo?case=d16&keep=yes&tag=one&page=2', d16View.path);
  check(
    'D16 XHR：删除的请求头不再发送，其余一致',
    d16View.token === 't1' && d16View.removed === undefined && d16View.kept === 'yes' && d16View.upper === 'kept',
    JSON.stringify(d16View),
  );
  check(
    'D16 XHR：请求体一致',
    d16View.body === JSON.stringify({ a: { b: 2, c: 3 }, keep: 1, extra: { enabled: true } }),
    d16View.body,
  );

  /* ============ D17 fetch(new Request(...)) ============ */
  section('D17 fetch(new Request(...)) 入参下改写');
  await clearLog();
  await seed([
    rule('d17', '/api/echo?case=d17', {
      schemes: [
        scheme('d17-s', {
          headers: [{ op: 'set', name: 'x-added', value: 'by-rule' }],
          body: { mode: 'fields', fields: [{ op: 'set', path: 'rewritten', value: 'true' }] },
        }),
      ],
      responses: [],
    }),
  ]);
  await page.evaluate(() => {
    document.cookie = 'session=e2e-d17; path=/';
  });
  const d17 = await page.evaluate(async (origin) => {
    const input = new Request(`${origin}/api/echo?case=d17`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-input': 'yes' },
      body: '{"a":1}',
      credentials: 'include',
    });
    const response = await fetch(input, { headers: { 'content-type': 'application/json', 'x-input': 'override' } });
    return { status: response.status, text: await response.text() };
  }, ORIGIN);
  const d17Json = JSON.parse(d17.text);
  check('D17 init 里的请求头覆盖 Request 上的', d17Json.headers['x-input'] === 'override', d17Json.headers['x-input']);
  check('D17 规则加的请求头已带上', d17Json.headers['x-added'] === 'by-rule', String(d17Json.headers['x-added']));
  check('D17 请求体没丢且按规则改写', d17Json.body === JSON.stringify({ a: 1, rewritten: true }), d17Json.body);
  check(
    'D17 credentials 不丢（cookie 仍带上）',
    String(d17Json.headers.cookie).includes('session=e2e-d17'),
    String(d17Json.headers.cookie),
  );
  check('D17 status 正常', d17.status === 200, String(d17.status));

  /* ============ D18 method → GET ============ */
  section('D18 method 改为 GET：请求体不发送');
  await clearLog();
  await seed([
    rule('d18', '/api/echo?case=d18', {
      schemes: [scheme('d18-s', { method: 'GET', body: { mode: 'replace', text: '{"ignored":true}' } })],
      responses: [],
    }),
  ]);
  await fetchJson('/api/echo?case=d18', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-keep': 'yes' },
    body: '{"a":1}',
  });
  await xhr('/api/echo?case=d18', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
  const d18Views = (await serverLog()).map((entry) => ({
    method: entry.method,
    body: entry.body,
    type: entry.headers['content-type'],
    length: entry.headers['content-length'],
    keep: entry.headers['x-keep'],
  }));
  check(
    'D18 fetch：method 变 GET、没有请求体',
    d18Views[0]?.method === 'GET' && d18Views[0]?.body === '',
    JSON.stringify(d18Views[0]),
  );
  check(
    'D18 fetch：content-type / content-length 一并移除，其它请求头保留',
    d18Views[0]?.type === undefined && d18Views[0]?.length === undefined && d18Views[0]?.keep === 'yes',
    JSON.stringify(d18Views[0]),
  );
  check(
    'D18 XHR：method 变 GET、没有请求体与派生请求头',
    d18Views[1]?.method === 'GET' &&
      d18Views[1]?.body === '' &&
      d18Views[1]?.type === undefined &&
      d18Views[1]?.length === undefined,
    JSON.stringify(d18Views[1]),
  );
  // 原本就没有请求体的 GET：不动它的请求头
  await clearLog();
  await seed([
    rule('d18b', '/api/echo?case=d18b', {
      schemes: [scheme('d18b-s', { method: 'GET', headers: [{ op: 'set', name: 'x-a', value: '1' }] })],
      responses: [],
    }),
  ]);
  await fetchJson('/api/echo?case=d18b', { method: 'GET', headers: { accept: 'application/json' } });
  const d18b = (await serverLog()).at(-1);
  check(
    'D18 原本无请求体的 GET：accept 等请求头原样保留',
    d18b?.headers.accept === 'application/json' && d18b?.headers['x-a'] === '1',
    JSON.stringify(d18b?.headers),
  );

  /* ============ D19 进阶脚本模式 ============ */
  section('D19 进阶脚本模式：与旧版语义一致');
  await clearLog();
  await seed([
    rule('d19', '/api/echo?case=d19', {
      schemes: [
        scheme('d19-s', {
          script: {
            url: `${ORIGIN}/api/echo?case=d19&from=script`,
            method: 'PUT',
            headers: 'return { "x-from-script": "yes", "X-Override": args.method };',
            body: 'const payload = JSON.parse(args);\npayload.rewritten = true;\nreturn JSON.stringify(payload);',
          },
        }),
      ],
      responses: [],
    }),
    rule('d19b', '/api/echo?case=d19b', {
      schemes: [scheme('d19b-s', { script: { headers: '{"x-static": "json"}' } })],
      responses: [],
    }),
    rule('d19c', '/api/echo?case=d19c', {
      schemes: [
        scheme('d19c-s', {
          script: { body: 'const { requestUrl } = args;\nreturn requestUrl.replace("x=1", "x=2");' },
        }),
      ],
      responses: [],
    }),
  ]);
  await fetchJson('/api/echo?case=d19', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"a":1}',
  });
  const d19Entry = (await serverLog()).at(-1);
  check('D19 完整 URL 替换：原 query 不保留', d19Entry.path === '/api/echo?case=d19&from=script', d19Entry.path);
  check('D19 method 替换', d19Entry.method === 'PUT', d19Entry.method);
  check(
    'D19 请求头脚本：返回对象合并进请求头',
    d19Entry.headers['x-from-script'] === 'yes' && d19Entry.headers['x-override'] === 'PUT',
    JSON.stringify([d19Entry.headers['x-from-script'], d19Entry.headers['x-override']]),
  );
  check('D19 请求体脚本：入参是原请求体', d19Entry.body === JSON.stringify({ a: 1, rewritten: true }), d19Entry.body);
  await fetchJson('/api/echo?case=d19b');
  check('D19 请求头也可以直接写 JSON', (await serverLog()).at(-1).headers['x-static'] === 'json');
  await fetchJson('/api/echo?case=d19c&x=1');
  check(
    'D19 GET 下的脚本返回新 URL（旧版语义）',
    (await serverLog()).at(-1).path === '/api/echo?case=d19c&x=2',
    (await serverLog()).at(-1).path,
  );

  /* ============ E1–E2 请求改写失败 ============ */
  section('E1–E2 请求改写计算失败：回滚为原始请求，旁路上报');
  await clearLog();
  await seed([
    rule('e1', '/api/echo?case=e1', {
      schemes: [
        scheme('e1-s', {
          headers: [{ op: 'set', name: 'x-first', value: 'applied' }],
          body: { mode: 'fields', fields: [{ op: 'set', path: 'a', value: '1' }] },
        }),
      ],
      responses: [],
    }),
    rule('e1b', '/api/echo?case=e1b', {
      schemes: [
        scheme('e1b-s', {
          script: { url: `${ORIGIN}/api/echo?case=e1b&rewritten=1`, headers: 'throw new Error("header-script-boom");' },
        }),
      ],
      responses: [],
    }),
  ]);
  const beforeErrors = pageErrors.length;
  const e1 = await fetchJson('/api/echo?case=e1', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'plain text',
  });
  check(
    'E1 页面正常拿到响应',
    e1.status === 200 && JSON.parse(e1.text).path === '/api/echo?case=e1',
    `${e1.status} ${e1.text.slice(0, 80)}`,
  );
  check(
    'E1 请求按原样发出（请求体不是 JSON → 改写失败）',
    JSON.parse(e1.text).body === 'plain text',
    JSON.parse(e1.text).body,
  );
  check(
    'E1 改了一半也不发出去：同一方案里前面的请求头一并回滚',
    JSON.parse(e1.text).headers['x-first'] === undefined,
    String(JSON.parse(e1.text).headers['x-first']),
  );
  const e1b = await fetchJson('/api/echo?case=e1b');
  check(
    'E1 脚本抛异常：URL 改写一并回滚',
    JSON.parse(e1b.text).path === '/api/echo?case=e1b',
    JSON.parse(e1b.text).path,
  );
  await page.waitForTimeout(1500);
  const e1Failures = await failures();
  const e1Record = e1Failures.find((item) => item.ruleKey === 'e1');
  check(
    'E2 失败已上报：规则 / 方案 / 阶段 / 结果',
    e1Record?.schemeId === 'e1-s' && e1Record?.phase === 'request' && e1Record?.outcome === 'rolled-back',
    JSON.stringify(e1Record),
  );
  check('E2 失败原因带原文', /body-not-json/.test(e1Record?.message ?? ''), e1Record?.message);
  check(
    'E2 脚本失败也上报',
    e1Failures.some((item) => item.ruleKey === 'e1b' && /header-script-boom/.test(item.message)),
    JSON.stringify(e1Failures.map((item) => [item.ruleKey, item.message])),
  );
  check(
    'E1 异常没有抛给页面（无未捕获错误）',
    pageErrors.length === beforeErrors,
    JSON.stringify(pageErrors.slice(beforeErrors)),
  );

  /* ============ E3 JS 转换失败 ============ */
  section('E3 JS 转换失败：真实响应原样透传');
  await clearLog();
  await seed([
    rule('e3', '/api/status?case=e3', {
      responses: [
        transform('e3-t', 'throw new Error("transform-boom");', { statusCode: '599', responseHeaders: 'x-half: yes' }),
      ],
    }),
  ]);
  const e3 = await fetchJson('/api/status?case=e3&code=404');
  check('E3 状态码回到真实的 404（非 200 改写也被回滚）', e3.status === 404, String(e3.status));
  check('E3 响应头没有被改了一半', e3.headers['x-half'] === undefined, JSON.stringify(e3.headers));
  check(
    'E3 响应体是服务端原文',
    e3.text === JSON.stringify({ real: 404, path: '/api/status?case=e3&code=404' }),
    e3.text,
  );
  await page.waitForTimeout(1500);
  const e3Record = (await failures()).find((item) => item.ruleKey === 'e3');
  check(
    'E3 失败已上报（transform / rolled-back）',
    e3Record?.phase === 'transform' &&
      e3Record?.outcome === 'rolled-back' &&
      /transform-boom/.test(e3Record?.message ?? ''),
    JSON.stringify(e3Record),
  );

  /* ============ E4 Mock 构造失败 ============ */
  section('E4 Mock 构造失败：跳过这个 Mock，按真实请求继续');
  await clearLog();
  await seed([
    rule('e4', '/api/sse?case=e4', {
      responses: [mock('e4-m', 'this is {{{ not a function body', { language: 'sse', streamKind: 'sse' })],
    }),
  ]);
  const e4 = await page.evaluate(
    (url) =>
      new Promise((resolve) => {
        const source = new EventSource(url);
        const messages = [];
        source.onmessage = (event) => {
          messages.push(event.data);
        };
        setTimeout(() => {
          source.close();
          resolve({ messages });
        }, 1500);
      }),
    '/api/sse?case=e4',
  );
  check('E4 页面拿到真实 SSE，没有卡死', e4.messages.includes('{"real":"sse"}'), JSON.stringify(e4));
  check('E4 真实请求已发出', (await pathsInLog()).includes('/api/sse?case=e4'));
  await page.waitForTimeout(1500);
  const e4Record = (await failures()).find((item) => item.ruleKey === 'e4');
  check(
    'E4 失败已上报（mock / skipped）',
    e4Record?.phase === 'mock' && e4Record?.outcome === 'skipped',
    JSON.stringify(e4Record),
  );

  /* ============ E5 修正并保存后清除 ============ */
  section('E5 修正规则并保存：失败提示清除');
  check('E5 清除前有失败记录', (await failures()).length > 0);
  await saveThroughQueue([
    rule('e1', '/api/echo?case=e1', {
      schemes: [scheme('e1-s', { headers: [{ op: 'set', name: 'x-first', value: 'applied' }] })],
      responses: [],
    }),
  ]);
  await page.waitForTimeout(300);
  check('E5 保存后失败记录已清除', (await failures()).length === 0, JSON.stringify(await failures()));
  const e5 = await fetchJson('/api/echo?case=e1', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'plain text',
  });
  check(
    'E5 修正后的规则正常生效',
    JSON.parse(e5.text).headers['x-first'] === 'applied' && JSON.parse(e5.text).body === 'plain text',
  );

  check('全程没有未捕获的页面异常', pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 5)));
} finally {
  await context?.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(profile, { recursive: true, force: true });
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
