import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotCapturedExchange, readCapturedResponse } from '../src/utils/capture/capturedExchange.ts';
import { mergeNetworkRows, queryPairsOf } from '../src/views/unetwork/lib/networkRows.ts';
import { capturedIdentity, capturedMatchFields, classifyCapturedTarget } from '../src/utils/rules/capturedIdentity.ts';
import { capturedRuleDraft } from '../src/utils/rules/capturedRuleDraft.ts';
import { capturedConditionCandidates, conditionFromCandidate } from '../src/utils/rules/capturedConditions.ts';
import { matchRuleUrl } from '@ajax-tools/rule-engine';
import { matchesFilter } from '@ajax-tools/rule-engine';
import { selectParent } from '@ajax-tools/rule-engine';
import { verifyParent } from '../src/utils/rules/responsePlan.ts';

function record(overrides = {}) {
  return {
    request: {
      url: 'https://api.example.com/orders?id=8',
      method: 'POST',
      headers: [{ name: 'x-example', value: 'test' }],
      queryString: [],
      postData: { mimeType: 'application/json', text: '{"id":8}' },
    },
    response: {
      status: 404,
      headers: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'set-cookie', value: 'example=fixture' },
        { name: 'content-length', value: '999' },
      ],
    },
    cachedContent: ' { "error": "fixture" }\n',
    _resourceType: 'fetch',
    ...overrides,
  };
}

function row(key, source, at, overrides = {}) {
  return { ...record(), key, source, at, index: 0, ...overrides };
}

test('snapshot keeps raw response, actual status and request data separate', async () => {
  const source = record();
  const snapshot = await snapshotCapturedExchange(source, { captureId: 'record-1', pageUrl: 'https://example.com' });
  assert.equal(snapshot.captureId, 'record-1');
  assert.equal(snapshot.response.text, source.cachedContent);
  assert.equal(snapshot.response.status, 404);
  assert.equal(snapshot.response.mime, 'application/json');
  assert.equal(snapshot.request.body.text, '{"id":8}');
  assert.deepEqual(snapshot.request.queryEntries, [{ name: 'id', value: '8' }]);
  assert.equal(snapshot.request.transport, 'fetch');
  source.request.headers[0].value = 'changed';
  source.response.headers[0].value = 'changed';
  assert.equal(snapshot.request.headers[0].value, 'test');
  assert.equal(snapshot.response.headers[0].value, 'application/json');
});

test('snapshot uses the request-time page URL carried by a capture row', async () => {
  const source = record({ pageUrl: 'https://site.example.com/account?tab=orders' });
  assert.equal((await snapshotCapturedExchange(source)).pageUrl, source.pageUrl);
  assert.equal(
    (await snapshotCapturedExchange(source, { pageUrl: 'https://site.example.com/current' })).pageUrl,
    'https://site.example.com/current',
  );
});

test('missing historical page URL stays unknown instead of inheriting the inspected page', async () => {
  const snapshot = await snapshotCapturedExchange(record());
  assert.equal(snapshot.pageUrl, undefined);
  assert.equal(
    verifyParent(
      { pageUrlFilter: '^https://site\\.example\\.com/', filter: [], filterMode: 'all' },
      { pageUrlFilter: '/account', filters: [], filterMode: 'all' },
      snapshot,
    ),
    'unknown',
  );
});

test('parent verification uses the captured page URL instead of asking for unknown scope', async () => {
  const group = { pageUrlFilter: '^https://site\\.example\\.com/', filter: [], filterMode: 'all' };
  const rule = { pageUrlFilter: '/account', filters: [], filterMode: 'all' };
  const snapshot = await snapshotCapturedExchange(record(), { pageUrl: 'https://site.example.com/account?tab=orders' });
  assert.equal(verifyParent(group, rule, snapshot), 'pass');
  assert.equal(verifyParent(group, { ...rule, pageUrlFilter: '/other' }, snapshot), 'reject');
  assert.equal(verifyParent(group, rule, await snapshotCapturedExchange(record())), 'unknown');
});

test('snapshot freezes request and response metadata before an asynchronous body read', async () => {
  let complete;
  const source = record({
    cachedContent: undefined,
    getContent: (callback) => {
      complete = callback;
    },
  });
  const pending = snapshotCapturedExchange(source);
  source.request.method = 'GET';
  source.request.postData.text = 'changed';
  source.response.status = 500;
  complete('original');
  const snapshot = await pending;
  assert.equal(snapshot.request.method, 'POST');
  assert.equal(snapshot.request.body.text, '{"id":8}');
  assert.equal(snapshot.response.status, 404);
});

test('query parsing preserves duplicate keys, plus decoding and empty values', async () => {
  const source = record();
  source.request.url = 'https://a.test/path?tag=one&tag=two&q=a+b&debug=#ignored';
  const snapshot = await snapshotCapturedExchange(source);
  assert.deepEqual(snapshot.request.queryEntries, [
    { name: 'tag', value: 'one' },
    { name: 'tag', value: 'two' },
    { name: 'q', value: 'a b' },
    { name: 'debug', value: '' },
  ]);
  assert.deepEqual(queryPairsOf(source.request.url), snapshot.request.queryEntries);
  assert.deepEqual(queryPairsOf('https://a.test/path#/route?tag=ignored'), []);
});

test('empty, missing and truncated bodies all produce editable empty mocks', async () => {
  const empty = await snapshotCapturedExchange(record({ cachedContent: '' }));
  const missing = await snapshotCapturedExchange(record({ cachedContent: undefined }));
  const truncated = await snapshotCapturedExchange(record({ responseBodyAvailability: 'truncated' }));
  assert.equal(empty.response.availability, 'empty');
  assert.equal(missing.response.availability, 'unavailable');
  assert.equal(truncated.response.availability, 'truncated');
  for (const snapshot of [empty, missing, truncated]) {
    const draft = capturedRuleDraft(snapshot, 'key');
    assert.equal(draft.responses[0].bodyMode, 'replace');
    assert.equal(draft.responses[0].responseText, '');
  }
});

test('error responses with unreadable body still create a rule, keeping the status code', async () => {
  const source = record({ cachedContent: undefined });
  source.response.status = 500;
  const snapshot = await snapshotCapturedExchange(source);
  const draft = capturedRuleDraft(snapshot, 'rule');
  assert.equal(draft.responses[0].statusCode, '500');
  assert.equal(draft.responses[0].responseText, '');
  assert.equal(draft.responses[0].bodyMode, 'replace');
});

test('missing request headers and body are not reported as known empty data', async () => {
  const source = record({ requestHeadersKnown: false, requestBodyAvailability: 'unavailable' });
  const snapshot = await snapshotCapturedExchange(source);
  assert.equal(snapshot.request.headers, undefined);
  assert.equal(snapshot.request.body.availability, 'unavailable');
  assert.equal(snapshot.request.body.text, undefined);
});

test('unknown status remains unknown instead of becoming 200', async () => {
  for (const status of ['', 0, 'unavailable', 600]) {
    const source = record();
    source.response.status = status;
    const snapshot = await snapshotCapturedExchange(source);
    assert.equal(snapshot.response.status, undefined);
    assert.equal(capturedRuleDraft(snapshot, 'key').responses[0].statusCode, '');
  }
});

test('getContent keeps encoding, cached empty body wins over a later reader', async () => {
  const binary = await readCapturedResponse(
    record({ cachedContent: undefined, getContent: (callback) => callback('AAEC', 'base64') }),
  );
  assert.equal(binary.isBase64, true);
  assert.equal(binary.text, 'AAEC');
  const empty = await readCapturedResponse(
    record({
      cachedContent: '',
      getContent: () => {
        throw new Error('must not read');
      },
    }),
  );
  assert.equal(empty.availability, 'empty');
});

test('failed, missing, unsupported and timed out reads cannot turn into empty responses', async () => {
  assert.equal(
    (
      await readCapturedResponse(
        record({
          cachedContent: undefined,
          getContent: () => {
            throw new Error('released');
          },
        }),
      )
    ).issue,
    'read-failed',
  );
  assert.equal(
    (await readCapturedResponse(record({ cachedContent: undefined, bodyAssociation: 'ambiguous' }))).issue,
    'ambiguous',
  );
  assert.equal(
    (
      await readCapturedResponse(
        record({ cachedContent: undefined, getContent: (callback) => callback('content', 'unknown') }),
      )
    ).issue,
    'unsupported-encoding',
  );
  let lateCallback;
  const result = await readCapturedResponse(
    record({
      cachedContent: undefined,
      getContent: (callback) => {
        lateCallback = callback;
      },
    }),
    5,
  );
  assert.equal(result.issue, 'timeout');
  lateCallback('too late');
  assert.equal(result.text, undefined);
});

test('strict patterns isolate origin, path, port, trailing slash and special regex characters', () => {
  const identity = capturedIdentity('https://api.example.com:8443/a+b.(c)/%2F?id=1', 'post');
  const fields = capturedMatchFields(identity);
  assert.equal(fields.matchMethod, 'POST');
  for (const suffix of ['', '?id=2', '?page=1&id=2#hash', '#hash']) {
    assert(matchRuleUrl(fields, 'https://api.example.com:8443/a+b.(c)/%2F' + suffix));
  }
  for (const url of [
    'https://api.example.com/a+b.(c)/%2F',
    'https://other.example.com:8443/a+b.(c)/%2F',
    'http://api.example.com:8443/a+b.(c)/%2F',
    'https://api.example.com:8443/a+b.(c)/%2F/child',
    'https://api.example.com:8443/a+b.(c)/%2F/',
  ]) {
    assert(!matchRuleUrl(fields, url));
  }
});

test('invalid URLs, schemes, credentials and missing HTTP method cannot create broad rules', () => {
  for (const url of [
    '/relative',
    'data:text/plain,test',
    'file:///tmp/test',
    'https://user@api.test/orders',
    'wss://api.test/orders',
  ]) {
    assert.throws(() => capturedIdentity(url, 'GET'));
  }
  assert.throws(() => capturedIdentity('https://api.test/orders'));
  assert.throws(() => capturedIdentity('https://api.test/orders', 'GET\nX-Header: invalid'));
  assert.equal(capturedIdentity('wss://api.test/stream', undefined, 'ws').family, 'ws');
});

test('candidate compatibility checks actual matcher and method; rule type no longer excludes; legacy rules are incompatible', async () => {
  const snapshot = await snapshotCapturedExchange(record());
  const rule = capturedRuleDraft(snapshot, 'rule');
  assert.equal(classifyCapturedTarget(rule, snapshot.request, snapshot.request.url), 'exact');
  assert.equal(
    classifyCapturedTarget(
      { ...rule, matchType: 'normal', request: '/orders' },
      snapshot.request,
      snapshot.request.url,
    ),
    'possible',
  );
  assert.equal(
    classifyCapturedTarget({ ...rule, matchMethod: '' }, snapshot.request, snapshot.request.url),
    'possible',
  );
  assert.equal(
    classifyCapturedTarget({ ...rule, matchMethod: 'GET' }, snapshot.request, snapshot.request.url),
    'incompatible',
  );
  assert.equal(
    classifyCapturedTarget({ ...rule, request: '/not-orders' }, snapshot.request, snapshot.request.url),
    'incompatible',
  );
  // 一条父规则可以同时装 HTTP / SSE / WS / 二进制方案：已有的流方案、二进制方案都不影响它作为候选
  const withStream = {
    ...rule,
    responses: [
      rule.responses[0],
      {
        ...rule.responses[0],
        id: 'ws',
        language: 'websocket',
        streamKind: 'ws',
        responseText: '< {"a":1}\n',
        statusCode: '',
      },
    ],
  };
  assert.equal(classifyCapturedTarget(withStream, snapshot.request, snapshot.request.url), 'exact');
  const legacy = { ...rule };
  delete legacy.lanes;
  assert.equal(classifyCapturedTarget(legacy, snapshot.request, snapshot.request.url), 'incompatible');
});

test('generated rule preserves raw body/status, copies only content-type and never stores request sample', async () => {
  const snapshot = await snapshotCapturedExchange(record());
  const rule = capturedRuleDraft(snapshot, 'rule');
  assert.equal(rule.responses[0].responseText, record().cachedContent);
  assert.equal(rule.responses[0].statusCode, '404');
  assert.equal(rule.responses[0].responseHeaders, 'content-type: application/json');
  assert.deepEqual(rule.responses[0].conditions, []);
  assert.equal(rule.responses[0].executionMode, 'mock');
  // 捕获样本只用来建响应方案：请求改写区是空的，也不保留任何请求改写字段
  assert.deepEqual(rule.lanes, { request: { enabled: true, schemes: [] }, response: { enabled: true } });
  assert.equal('requestPayloadText' in rule, false);
  assert.equal('headers' in rule, false);
  assert.equal(rule.filters, undefined);
});

test('real rule selector enforces method and URL boundary even with ordinary filters in any mode', async () => {
  const snapshot = await snapshotCapturedExchange(record());
  const rule = capturedRuleDraft(snapshot, 'rule');
  rule.filters = [{ id: 'example', field: 'query', key: 'id', op: 'eq', value: '8' }];
  rule.filterMode = 'any';
  const group = { summaryText: 'fixture', interfaceList: [rule], collapseActiveKeys: [], headerClass: '' };
  const select = (url, method) =>
    selectParent([{ group, rule }], { pageUrl: '', requestUrl: url, method, subject: { url, method } });
  assert(select('https://api.example.com/orders?id=8', 'POST'));
  assert(!select('https://api.example.com/orders?id=8', 'GET'));
  assert(!select('https://another.example.com/orders?id=8', 'POST'));
  assert(!select('https://api.example.com/orders/child?id=8', 'POST'));
});

test('protocol no-body responses and whitespace-only bodies remain accurately representable', async () => {
  for (const status of [204, 205, 304]) {
    const source = record({ cachedContent: undefined });
    source.response.status = status;
    const snapshot = await snapshotCapturedExchange(source);
    const draft = capturedRuleDraft(snapshot, 'rule');
    assert.equal(draft.responses[0].statusCode, String(status));
    assert.equal(draft.responses[0].responseText, '');
    assert.equal(draft.responses[0].bodyMode, 'replace');
  }
  const whitespace = await snapshotCapturedExchange(record({ cachedContent: ' \n' }));
  assert.equal(capturedRuleDraft(whitespace, 'rule').responses[0].responseText, ' \n');
  const head = await snapshotCapturedExchange(record({ cachedContent: undefined }));
  head.request.method = 'HEAD';
  assert.equal(capturedRuleDraft(head, 'rule').responses[0].responseText, '');
  const interim = await snapshotCapturedExchange(record());
  interim.response.status = 103;
  assert.throws(() => capturedRuleDraft(interim, 'rule'), /informational-status/);
});

test('base64 draft does not treat encoded bytes as response text', async () => {
  const snapshot = await snapshotCapturedExchange(record({ cachedContent: 'AAEC', cachedEncoding: 'base64' }));
  const draft = capturedRuleDraft(snapshot, 'rule');
  assert.equal(draft.responses[0].language, 'binary');
  assert.equal(draft.responses[0].executionMode, 'mock');
  assert.equal(draft.responses[0].responseText, '');
});

test('unique cross-source association transfers body and encoding without mutating original rows', () => {
  const base = row('dev', 'devtools', 100, { cachedContent: undefined });
  const capture = row('cap', 'capture', 110, { cachedContent: 'AAEC', cachedEncoding: 'base64' });
  const rows = mergeNetworkRows([base], [], [capture], 50);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cachedContent, 'AAEC');
  assert.equal(rows[0].cachedEncoding, 'base64');
  assert.equal(rows[0].bodyAssociation, 'unique');
  assert.equal(base.cachedContent, undefined);
});

test('concurrent same URL captures do not guess nearest response', () => {
  const devtools = [
    row('dev1', 'devtools', 100, { cachedContent: undefined }),
    row('dev2', 'devtools', 105, { cachedContent: undefined }),
  ];
  const captures = [
    row('cap1', 'capture', 101, { cachedContent: 'first' }),
    row('cap2', 'capture', 106, { cachedContent: 'second' }),
  ];
  const rows = mergeNetworkRows(devtools, [], captures, 50);
  assert.equal(rows.length, 4);
  assert(
    rows
      .filter((item) => item.source === 'devtools')
      .every((item) => item.cachedContent === undefined && item.bodyAssociation === 'ambiguous'),
  );
  assert.deepEqual(
    rows.filter((item) => item.source === 'capture').map((item) => item.cachedContent),
    ['first', 'second'],
  );
});

test('one target with multiple source candidates also stays ambiguous', () => {
  const rows = mergeNetworkRows(
    [row('dev', 'devtools', 100, { cachedContent: undefined })],
    [],
    [row('cap1', 'capture', 101), row('cap2', 'capture', 102)],
    50,
  );
  assert.equal(rows.length, 3);
  assert.equal(rows[0].cachedContent, undefined);
});

test('method, request body, status and time mismatches prohibit association', () => {
  const dev = row('dev', 'devtools', 100, { cachedContent: undefined });
  const candidates = [
    row('method', 'capture', 101),
    row('body', 'capture', 101),
    row('status', 'capture', 101),
    row('time', 'capture', 200),
  ];
  candidates[0].request.method = 'GET';
  candidates[1].request.postData.text = '{"id":9}';
  candidates[2].response.status = 200;
  assert.equal(mergeNetworkRows([dev], [], candidates, 50).length, 5);
});

test('known empty cached response is not replaced with another body', () => {
  const rows = mergeNetworkRows(
    [row('dev', 'devtools', 100, { cachedContent: '' })],
    [],
    [row('cap', 'capture', 101)],
    50,
  );
  assert.equal(rows[0].cachedContent, '');
});

test('metadata merges do not mutate reactive source objects', () => {
  const dev = row('dev', 'devtools', 100);
  dev.request.headers = [];
  const net = row('net', 'webrequest', 101, { time: 20 });
  const merged = mergeNetworkRows([dev], [net], [], 50);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].request.headers.length, 1);
  assert.equal(dev.request.headers.length, 0);
  assert.equal(dev.time, undefined);
});

test('conditions stay optional, repeated query is unsupported and empty query only suggests exists', async () => {
  const source = record();
  source.request.url = 'https://api.example.com/orders?tag=1&tag=2&debug=&page=1&access_token=fixture';
  const snapshot = await snapshotCapturedExchange(source);
  const result = capturedConditionCandidates(snapshot);
  const tag = result.candidates.find((candidate) => candidate.key === 'tag');
  assert.equal(tag.reason, 'repeated');
  assert.equal(conditionFromCandidate(tag), undefined);
  const debug = result.candidates.find((candidate) => candidate.key === 'debug');
  assert.equal(debug.reason, 'empty-existence-only');
  assert.equal(conditionFromCandidate(debug).op, 'exists');
  assert(result.candidates.find((candidate) => candidate.key === 'access_token').sensitive);
  assert.deepEqual(capturedRuleDraft(snapshot, 'rule').responses[0].conditions, []);
});

test('JSON scalar paths and arrays round-trip through actual matching engine', async () => {
  const source = record();
  source.request.postData.text = JSON.stringify({
    'a.b': { list: [0, false, 'value'] },
    empty: '',
    nil: null,
    'bad]key': 8,
    '': 9,
  });
  const snapshot = await snapshotCapturedExchange(source);
  const candidates = capturedConditionCandidates(snapshot).candidates.filter((candidate) => candidate.field === 'body');
  for (const candidate of candidates.filter((item) => item.op)) {
    assert(
      matchesFilter(conditionFromCandidate(candidate), {
        url: snapshot.request.url,
        body: source.request.postData.text,
      }),
    );
  }
  assert.equal(candidates.filter((candidate) => candidate.op).length, 3);
  assert.equal(candidates.filter((candidate) => candidate.reason === 'unsupported-value').length, 2);
  assert.equal(candidates.filter((candidate) => candidate.reason === 'unsupported-path').length, 2);
});

test('urlencoded form preserves duplicate keys and checks special paths against matcher', async () => {
  const source = record();
  source.request.postData = { mimeType: 'application/x-www-form-urlencoded', text: 'tag=a&tag=b&order.id=8&empty=' };
  const result = capturedConditionCandidates(await snapshotCapturedExchange(source));
  assert(result.candidates.some((candidate) => candidate.reason === 'repeated'));
  assert(result.candidates.some((candidate) => candidate.key === '["order.id"]' && candidate.op === 'eq'));
  assert(result.candidates.some((candidate) => candidate.key === '["empty"]' && !candidate.op));
});

test('candidate budget and unknown body prevent unbounded or fabricated conditions', async () => {
  const source = record();
  source.request.postData.text = JSON.stringify(
    Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`field${index}`, index])),
  );
  const result = capturedConditionCandidates(await snapshotCapturedExchange(source));
  assert.equal(result.candidates.length, 100);
  assert.equal(result.truncated, true);
  const missing = capturedConditionCandidates(
    await snapshotCapturedExchange(record({ requestBodyAvailability: 'unavailable' })),
  );
  assert.equal(missing.bodyIssue, 'unavailable');
  assert(!missing.candidates.some((candidate) => candidate.field === 'body'));
});
