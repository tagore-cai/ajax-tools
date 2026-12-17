#!/usr/bin/env node
/**
 * 核心包 Review 回归：覆盖 2026-12-16 修复的包级边界问题。
 *
 * 用法：node --import ./mock/ts-loader.mjs mock/verify-package-regressions.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  hasHeader,
  headerValue,
  mergeHeaders,
  normalizeHeaders,
  parseHeaderLines,
  parseUrlParts,
  removeHeader,
  setHeader,
} from '@ajax-tools/common-utils';
import {
  applyRequestActions,
  coveringMockOf,
  defaultInterface,
  defaultRequestScheme,
  defaultVariant,
  isCurrentRule,
  isRequestSchemeConfigured,
  laneSummaryOf,
  matchesFilter,
  normalizeRule,
  requestActionCounts,
  requestSchemesOf,
  RequestActionError,
  ruleHasActiveScheme,
  validateRequestActions,
  FILTER_OPS,
} from '@ajax-tools/rule-engine';
import {
  buildMockHeaders,
  createSseParser,
  encodeBody,
  encodeBodyAsync,
  formatHeaders,
  InterceptorManager,
  isNoBodyResponse,
  mockContentType,
  parseSseEvents,
  parseWsFrames,
  toText,
} from '@ajax-tools/interceptor-core';

const cond = (field, op, value, key) => ({ id: `c-${field}-${op}`, field, op, value, ...(key ? { key } : {}) });

test('URL base 保留 userinfo，请求改写不丢用户名/密码', () => {
  const parts = parseUrlParts('https://u:p@example.com/a/b?x=1#h');
  assert.equal(parts?.base, 'https://u:p@example.com/a/b');
  const input = { url: 'https://u:p@example.com/a?x=1', method: 'GET', headers: {} };
  assert.equal(
    applyRequestActions(input, { query: [{ op: 'set', name: 'y', value: '2' }] }).url,
    'https://u:p@example.com/a?x=1&y=2',
  );
  assert.equal(
    applyRequestActions({ url: 'https://a.test/a', method: 'GET', headers: {} }, { url: 'https://u:p@b.test/b' }).url,
    'https://u:p@b.test/b',
  );
  assert.equal(parseUrlParts('https://example.com/a?x=1')?.base, 'https://example.com/a');
});

test('畸形 lanes 不再抛异常并被当作无效规则', () => {
  for (const malformed of [
    { lanes: {} },
    { lanes: { request: {} } },
    { lanes: { response: {} } },
    { lanes: { request: null, response: null } },
    { lanes: 'legacy' },
  ]) {
    assert.equal(isCurrentRule({ ...defaultInterface(), ...malformed }), false);
    assert.deepEqual(requestSchemesOf({ ...defaultInterface(), ...malformed }), []);
    assert.equal(ruleHasActiveScheme({ ...defaultInterface(), ...malformed }), false);
    assert.doesNotThrow(() => laneSummaryOf({ ...defaultInterface(), ...malformed }));
  }
});

test('body fields remove 不存在的嵌套路径不创建中间对象', () => {
  const input = { url: 'https://a.test/', method: 'POST', headers: {}, body: '{}' };
  const result = applyRequestActions(input, {
    body: { mode: 'fields', fields: [{ op: 'remove', path: 'a.b' }] },
  });
  assert.equal(result.body, '{}');
  assert.deepEqual(result.changes, []);
  // 中间层为标量仍按路径错误处理
  assert.throws(
    () =>
      applyRequestActions(
        { ...input, body: '{"a":1}' },
        { body: { mode: 'fields', fields: [{ op: 'remove', path: 'a.b' }] } },
      ),
    (error) => error instanceof RequestActionError && error.code === 'body-path',
  );
});

test('header remove 不校验无用 value；sample 校验去重', () => {
  assert.deepEqual(validateRequestActions({ headers: [{ op: 'remove', name: 'x-a', value: 'bad\nvalue' }] }), []);
  const input = { url: 'https://a.test/', method: 'GET', headers: { 'x-a': '1' } };
  const result = applyRequestActions(input, { headers: [{ op: 'remove', name: 'x-a', value: 'bad\nvalue' }] });
  assert.deepEqual(result.headers, {});
  assert.deepEqual(validateRequestActions({ headers: [{ op: 'set', name: 'x-a', value: 'bad\nvalue' }] }, input), [
    { code: 'header-value', index: 0 },
  ]);
});

test('配置判定与动作计数口径一致', () => {
  assert.equal(
    isRequestSchemeConfigured({ id: 's', enabled: true, conditions: [], actions: { body: { mode: 'keep' } } }),
    false,
  );
  assert.equal(
    isRequestSchemeConfigured({ id: 's', enabled: true, conditions: [], actions: { querySource: 'target' } }),
    false,
  );
  assert.equal(
    isRequestSchemeConfigured({
      id: 's',
      enabled: true,
      conditions: [],
      actions: { query: [{ op: 'set', name: '', value: '1' }], headers: [{ op: 'set', name: '  ', value: '1' }] },
    }),
    false,
  );
  assert.deepEqual(requestActionCounts({ body: { mode: 'keep' } }).body, 0);
  assert.deepEqual(
    requestActionCounts({
      query: [{ op: 'remove', name: '' }],
      headers: [{ op: 'set', name: 'x-a', value: '1' }],
      body: {
        mode: 'fields',
        fields: [
          { op: 'remove', path: '' },
          { op: 'remove', path: 'a' },
        ],
      },
    }),
    { url: 0, method: 0, query: 0, headers: 1, body: 1, script: false },
  );
  assert.equal(
    isRequestSchemeConfigured({
      id: 's',
      enabled: true,
      conditions: [],
      actions: { querySource: 'target', url: 'https://a.test/x' },
    }),
    true,
  );
});

test('FILTER_OPS 与求值支持一致；query 空值可做 eq 比较', () => {
  assert.ok(FILTER_OPS.query.includes('starts'));
  assert.ok(FILTER_OPS.query.includes('ends'));
  assert.ok(FILTER_OPS.body.includes('exists'));
  assert.ok(FILTER_OPS.body.includes('nexists'));
  const subject = { url: 'https://a.test/?debug=&empty' };
  assert.equal(matchesFilter(cond('query', 'exists', '', 'debug'), subject), true);
  assert.equal(matchesFilter(cond('query', 'eq', '', 'debug'), subject), true);
  assert.equal(matchesFilter(cond('query', 'neq', 'x', 'debug'), subject), true);
  assert.equal(matchesFilter(cond('query', 'eq', '', 'empty'), subject), true);
  assert.equal(matchesFilter(cond('query', 'eq', '1', 'missing'), subject), false);
  assert.equal(matchesFilter(cond('query', 'neq', '1', 'missing'), subject), true);
  assert.equal(matchesFilter(cond('query', 'gt', '1', 'debug'), { url: 'https://a.test/?debug=' }), false);
  assert.equal(matchesFilter(cond('query', 'regex', '  ^foo  ', 'q'), { url: 'https://a.test/?q=foobar' }), true);
});

test('normalizeRule 同时补齐请求方案 conditions 并保持数组引用', () => {
  const scheme = { id: 's', enabled: true, actions: {} };
  const rule = {
    ...defaultInterface(),
    lanes: { request: { enabled: true, schemes: [scheme] }, response: { enabled: true } },
    responses: [],
  };
  const normalized = normalizeRule(rule);
  assert.deepEqual(normalized.lanes.request.schemes[0].conditions, []);
  assert.equal(normalized.lanes.request.schemes[0], scheme);
});

test('coveringMockOf 不把传输层不兼容的流 Mock 当作确定覆盖', () => {
  const scheme = { ...defaultRequestScheme(), id: 's', actions: { method: 'POST' } };
  const wsMock = {
    ...defaultVariant({ id: 'm', language: 'websocket', streamKind: 'ws' }),
    responseText: '<ok',
  };
  const rule = {
    ...defaultInterface(),
    lanes: { request: { enabled: true, schemes: [scheme] }, response: { enabled: true } },
    responses: [wsMock],
  };
  assert.equal(coveringMockOf(rule, scheme), undefined);
  assert.equal(coveringMockOf(rule, scheme, 'fetch'), undefined);
  assert.equal(coveringMockOf(rule, scheme, 'websocket')?.id, 'm');
});

test('非法请求方法在校验与执行阶段都被拒绝', () => {
  assert.deepEqual(validateRequestActions({ method: 'BAD METHOD' }), [{ code: 'method-invalid' }]);
  assert.throws(
    () => applyRequestActions({ url: 'https://a.test/', method: 'GET', headers: {} }, { method: 'BAD METHOD' }),
    (error) => error instanceof RequestActionError && error.code === 'method-invalid',
  );
  assert.equal(
    applyRequestActions({ url: 'https://a.test/', method: 'GET', headers: {} }, { method: 'propfind' }).method,
    'PROPFIND',
  );
  assert.deepEqual(validateRequestActions({ method: 'PROPFIND' }), []);
});

test('SSE / WS 解析保留 payload 空白并统一裸行处理', () => {
  assert.deepEqual(parseSseEvents('data: hello  \n\n'), [{ event: 'message', data: 'hello  ' }]);
  assert.deepEqual(parseSseEvents('data:  leading \rdata: 中文🙂\r\r'), [
    { event: 'message', data: ' leading \n中文🙂' },
  ]);
  assert.deepEqual(parseSseEvents('id: 1\nunknown: ignored\ndata: ok\n\n'), [{ event: 'message', data: 'ok' }]);
  assert.deepEqual(parseSseEvents('hello\n\n'), [{ event: 'message', data: 'hello' }]);
  const incremental = [];
  const parser = createSseParser((frame) => incremental.push(frame));
  parser.push('hello\n\n');
  assert.deepEqual(incremental, [{ event: 'message', data: 'hello' }]);
  const incrementalSpaces = [];
  const parser2 = createSseParser((frame) => incrementalSpaces.push(frame));
  parser2.push('data: hello  \n\n');
  assert.deepEqual(incrementalSpaces, [{ event: 'message', data: 'hello  ' }]);
  assert.deepEqual(parseWsFrames('< hello world  \n>reply  \nplain  '), [
    { direction: 'recv', data: 'hello world  ' },
    { direction: 'send', data: 'reply  ' },
    { direction: 'recv', data: 'plain  ' },
  ]);
});

test('toText(Blob) 返回空串而不是 JSON 占位', () => {
  assert.equal(toText(new Blob(['abc'])), '');
  assert.equal(toText('abc'), 'abc');
});

test('共享 header 工具统一大小写、重复键与文本解析语义', () => {
  assert.equal(headerValue({ 'X-Token': 'old' }, 'x-token'), 'old');
  assert.equal(headerValue([['Accept', 'text/event-stream']], 'accept'), 'text/event-stream');
  assert.equal(headerValue([{ name: 'X-A', value: 1 }], 'x-a'), '1');
  assert.equal(headerValue(new Headers({ 'Content-Type': 'application/json' }), 'content-type'), 'application/json');
  assert.equal(hasHeader({ 'x-empty': '' }, 'X-Empty'), true);
  assert.equal(hasHeader({}, 'x-empty'), false);

  assert.deepEqual(normalizeHeaders([['X-A', 'one'], ['x-a', 'two'], ['X-B', 2], { name: 'X-C', value: 'three' }]), {
    'x-a': 'one, two',
    'x-b': '2',
    'x-c': 'three',
  });
  assert.deepEqual(formatHeaders([{ name: 'X-A', value: '1' }]), { 'x-a': '1' });

  const headers = { 'X-A': '1', 'X-B': '2' };
  setHeader(headers, 'x-a', '3');
  assert.deepEqual(headers, { 'X-B': '2', 'x-a': '3' });
  assert.equal(removeHeader(headers, 'x-b'), true);
  assert.equal(removeHeader(headers, 'x-b'), false);
  assert.deepEqual(
    mergeHeaders({ 'Content-Type': 'text/plain', 'x-keep': '1' }, { 'content-type': 'application/json' }),
    {
      'x-keep': '1',
      'content-type': 'application/json',
    },
  );
  assert.deepEqual(parseHeaderLines('X-A: one\r\nContent-Type: text/plain; charset=utf-8\ninvalid\n: empty'), {
    'X-A': 'one',
    'Content-Type': 'text/plain; charset=utf-8',
  });
  assert.equal(
    matchesFilter(
      { id: 'h', field: 'header', key: 'x-token', op: 'eq', value: 't' },
      { url: 'https://a.test/', headers: new Headers({ 'X-Token': 't' }) },
    ),
    true,
  );
});

test('Mock 共享规则统一 Fetch/XHR 默认头与无正文判定', () => {
  assert.equal(mockContentType({ kind: 'text', data: 'x' }), 'text/plain; charset=utf-8');
  assert.equal(mockContentType({ kind: 'sse', data: 'data: x\n\n' }), 'text/event-stream; charset=utf-8');
  assert.equal(mockContentType({ kind: 'binary', data: new ArrayBuffer(1) }), 'application/octet-stream');
  assert.equal(mockContentType({ kind: 'binary', data: new Blob(['x'], { type: 'image/png' }) }), 'image/png');
  assert.deepEqual(buildMockHeaders({ kind: 'binary', data: new ArrayBuffer(1), headers: { 'X-A': '1' } }), {
    'X-A': '1',
    'content-type': 'application/octet-stream',
  });
  assert.deepEqual(buildMockHeaders({ kind: 'text', data: 'x', headers: { 'Content-Type': 'application/custom' } }), {
    'Content-Type': 'application/custom',
  });
  assert.equal(isNoBodyResponse('head', 200), true);
  assert.equal(isNoBodyResponse('GET', 204), true);
  assert.equal(isNoBodyResponse('GET', 205), true);
  assert.equal(isNoBodyResponse('GET', 304), true);
  assert.equal(isNoBodyResponse('POST', 200), false);
});

test('encodeBodyAsync 统一 Blob 异步编码且与同步版结果一致', async () => {
  const blob = new Blob(['abc'], { type: 'text/plain' });
  assert.equal(encodeBody(blob).body, '');
  assert.deepEqual(await encodeBodyAsync(blob), { body: btoa('abc'), isBase64: true });
  assert.deepEqual(await encodeBodyAsync('abc'), encodeBody('abc'));
  assert.deepEqual(
    await encodeBodyAsync(new TextEncoder().encode('abc').buffer),
    encodeBody(new TextEncoder().encode('abc').buffer),
  );
});

test('响应链每个拦截器的 condition 读取最新 processed.meta.request', () => {
  const manager = new InterceptorManager();
  let seenMethod;
  const baseRequest = {
    url: 'https://a.test/original',
    method: 'GET',
    headers: {},
    originalRequest: 'https://a.test/original',
  };
  manager.addInterceptor({
    id: 'high',
    priority: 10,
    response(res) {
      res.meta = { ...res.meta, request: { ...res.meta.request, method: 'PATCH', url: 'https://a.test/rewritten' } };
      return res;
    },
  });
  manager.addInterceptor({
    id: 'low',
    priority: 0,
    condition(req) {
      seenMethod = req.method;
      return req.method === 'PATCH';
    },
    response(res) {
      res.data = 'patched';
      return res;
    },
  });
  const processed = manager.runResponseInterceptors({
    url: 'https://a.test/original',
    status: 200,
    statusText: 'OK',
    headers: {},
    data: 'original',
    originalResponse: new Response('original'),
    meta: { request: baseRequest },
  });
  assert.equal(seenMethod, 'PATCH');
  assert.equal(processed.data, 'patched');
});
