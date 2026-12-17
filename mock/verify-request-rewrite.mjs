#!/usr/bin/env node
/**
 * 请求改写（v1.1 规则模型）纯逻辑回归。
 *
 * 覆盖用例清单里的纯逻辑部分：A 模型与旧数据、B 父规则选择、C 三阶段执行（选择层）、
 * D 请求动作、I 候选预检与样本推演。浏览器与界面用例在 verify-request-rewrite-e2e / -ui。
 *
 * 直接 import src 下的 TS（Node 26 原生剥离类型 + mock/ts-loader.mjs 补扩展名），不依赖构建产物。
 * 用法：node --import ./mock/ts-loader.mjs mock/verify-request-rewrite.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { defaultInterface, defaultRequestScheme } from '@ajax-tools/rule-engine';
import {
  dropLegacyRules,
  isCurrentRule,
  isRequestSchemeConfigured,
  isResponseSchemeConfigured,
  laneSummaryOf,
  requestSchemesOf,
  ruleHasActiveScheme,
} from '@ajax-tools/rule-engine';
import { defaultVariant } from '@ajax-tools/rule-engine';
import { executionModeOf, executionModeForLanguage } from '@ajax-tools/rule-engine';
import {
  parentFilters,
  parentMatches,
  pickRequestScheme,
  pickStaticMock,
  pickTransform,
  ruleMatchesRequest,
  selectParent,
} from '@ajax-tools/rule-engine';
import {
  applyRequestActions,
  isRestrictedRequestHeader,
  requestActionCounts,
  validateRequestActions,
  RequestActionError,
} from '@ajax-tools/rule-engine';
import { coveringMockOf, listParentCandidates, simulate } from '@ajax-tools/rule-engine';
import { diffRules, ensureRuleIdentities } from '../src/utils/storage/ruleMutations.ts';
import { planRuleImport } from '../src/utils/rules/ruleImportPlan.ts';
import { planResponseAddition } from '../src/utils/rules/responsePlan.ts';
import { previewRequestActions, requestTrialLines } from '../src/utils/rules/requestSchemeTrial.ts';
import { planRuleCopy } from '../src/utils/rules/ruleCopyPlan.ts';
import { capturedLanguageOf } from '../src/utils/rules/textKind.ts';
import { applyPathPrefix, harEntriesToRules, languageOfMime, matchPathOf, parseHar } from '../src/utils/rules/har.ts';

/* ---------------- 夹具 ---------------- */

let seq = 0;
const nextId = (prefix = 'id') => `${prefix}-${++seq}`;
const cond = (field, op, value, key) => ({ id: nextId('c'), field, op, value, ...(key ? { key } : {}) });
const queryIs = (key, value) => cond('query', 'eq', value, key);
const statusIs = (value) => cond('status', 'eq', String(value));

const mock = (patch = {}) => ({ ...defaultVariant({ id: nextId('mock') }), ...patch });
const transform = (patch = {}) => ({
  ...defaultVariant({
    id: nextId('js'),
    language: 'javascript',
    executionMode: 'transform',
    responseText: 'return args.originalResponse;',
  }),
  ...patch,
});
const requestScheme = (actions, patch = {}) => ({ ...defaultRequestScheme(), id: nextId('req'), actions, ...patch });

function rule(patch = {}) {
  return { ...defaultInterface(), key: nextId('rule'), request: '/api/orders', matchMethod: '', ...patch };
}
/** 一条同时带请求改写与响应方案的父规则 */
function fullRule({
  request = '/api/orders',
  method = '',
  schemes = [],
  responses = [],
  requestEnabled = true,
  responseEnabled = true,
  ...patch
} = {}) {
  return rule({
    request,
    matchMethod: method,
    ...patch,
    lanes: { request: { enabled: requestEnabled, schemes }, response: { enabled: responseEnabled } },
    responses,
  });
}
const group = (interfaceList, patch = {}) => ({
  id: nextId('group'),
  summaryText: 'g',
  headerClass: '',
  collapseActiveKeys: [],
  interfaceList,
  ...patch,
});
const subjectOf = (url, patch = {}) => ({
  url,
  method: 'GET',
  protocol: 'fetch',
  headers: {},
  body: undefined,
  ...patch,
});
const context = (requestUrl, patch = {}) => ({
  pageUrl: 'https://app.test/checkout',
  requestUrl,
  method: 'GET',
  subject: subjectOf(requestUrl),
  transport: 'fetch',
  ...patch,
});
const sample = (url, patch = {}) => ({
  url,
  method: 'GET',
  protocol: 'fetch',
  headers: { accept: 'application/json' },
  ...patch,
});

const SAMPLE_URL = 'https://api.test/api/orders?source=dev&tag=a&tag=b';

/* ---------------- A. 模型与旧数据 ---------------- */

test('A1 规则带 lanes 即当前模型；A2/A3 旧结构规则被整条过滤并返回数量', () => {
  assert.equal(isCurrentRule(rule()), true);
  assert.equal(
    isCurrentRule({ key: 'old', open: true, request: '/x', responseText: '{"a":1}', language: 'json' }),
    false,
  );
  const { list, dropped } = dropLegacyRules([
    group([rule(), { key: 'old-1', open: true, request: '/api', responseText: '{"old":1}', language: 'json' }]),
    group([
      {
        key: 'old-2',
        open: true,
        request: '/b',
        responseText: '',
        language: 'javascript',
        replacementUrl: 'https://x.test',
      },
    ]),
    group([]),
  ]);
  assert.equal(dropped, 2);
  assert.deepEqual(
    list.map((g) => g.interfaceList.map((r) => r.key)),
    [[list[0].interfaceList[0].key], [], []],
  );
  // 原分组对象不被改写
  assert.equal(dropLegacyRules([group([rule()])]).dropped, 0);
});

test('A4 父规则条件里的 status 行读取时丢弃', () => {
  const r = rule({ filters: [queryIs('source', 'dev'), statusIs(500)] });
  assert.deepEqual(
    parentFilters(r).map((f) => f.field),
    ['query'],
  );
  const ctx = context(SAMPLE_URL, { subject: subjectOf(SAMPLE_URL, { status: 500 }) });
  r.responses = [mock({ responseText: '{}' })];
  assert.equal(parentMatches({ rule: r, group: group([]) }, ctx), true);
});

test('A5 未写 executionMode 的方案按语言推导；A6/A7 空方案是占位，replace 空正文是明确空响应', () => {
  assert.equal(executionModeForLanguage('javascript'), 'transform');
  assert.equal(executionModeForLanguage('json'), 'mock');
  assert.equal(executionModeForLanguage('sse'), 'mock');
  assert.equal(executionModeOf({ language: 'json' }), 'mock');
  assert.equal(executionModeOf({ language: 'javascript' }), 'transform');
  assert.equal(executionModeOf({ language: 'javascript', executionMode: 'mock' }), 'transform');
  assert.equal(executionModeOf({ language: 'json', executionMode: 'transform' }), 'mock');
  assert.equal(executionModeOf({ language: 'json', executionMode: 'transform', streamKind: 'sse' }), 'mock');
  assert.equal(isResponseSchemeConfigured(defaultVariant()), false);
  assert.equal(isResponseSchemeConfigured({ responseText: '', statusCode: ' ' }), false);
  assert.equal(isResponseSchemeConfigured({ responseText: '', bodyMode: 'replace' }), true);
  assert.equal(isResponseSchemeConfigured({ responseText: '', statusCode: '404' }), true);
  assert.equal(isResponseSchemeConfigured({ responseText: '', responseHeaders: 'x-a: 1' }), true);
});

test('A8 请求方案 actions 全空是占位', () => {
  assert.equal(isRequestSchemeConfigured(requestScheme({})), false);
  assert.equal(isRequestSchemeConfigured(requestScheme({ url: '  ', query: [] })), false);
  assert.equal(isRequestSchemeConfigured(requestScheme({ method: 'POST' })), true);
  assert.equal(isRequestSchemeConfigured(requestScheme({ query: [{ op: 'set', name: 'a', value: '1' }] })), true);
  assert.equal(isRequestSchemeConfigured(requestScheme({ body: { mode: 'fields', fields: [] } })), false);
  assert.equal(isRequestSchemeConfigured(requestScheme({ body: { mode: 'replace', text: '' } })), true);
  assert.equal(isRequestSchemeConfigured(requestScheme({ script: { url: '  ' } })), false);
  assert.equal(isRequestSchemeConfigured(requestScheme({ script: { url: 'https://qa.test' } })), true);
});

test('A9 两个分区都关 / 方案全停 = 空规则；有启用方案但本次未命中仍是有效父规则', () => {
  const bothOff = fullRule({
    requestEnabled: false,
    responseEnabled: false,
    responses: [mock({ responseText: '{}' })],
  });
  assert.equal(ruleHasActiveScheme(bothOff), false);
  const allDisabled = fullRule({
    schemes: [requestScheme({ method: 'POST' }, { enabled: false })],
    responses: [mock({ responseText: '{}', open: false })],
  });
  assert.equal(ruleHasActiveScheme(allDisabled), false);
  const miss = fullRule({ responses: [mock({ responseText: '{}', conditions: [queryIs('nope', '1')] })] });
  assert.equal(ruleHasActiveScheme(miss), true);
  assert.equal(
    !!selectParent(
      [
        { rule: bothOff, group: group([]) },
        { rule: miss, group: group([]) },
      ],
      context(SAMPLE_URL),
    ),
    true,
  );
  assert.equal(
    selectParent(
      [
        { rule: bothOff, group: group([]) },
        { rule: miss, group: group([]) },
      ],
      context(SAMPLE_URL),
    ).rule,
    miss,
  );
  assert.equal(selectParent([{ rule: allDisabled, group: group([]) }], context(SAMPLE_URL)), undefined);
});

test('A11 导入含旧结构规则的文件：旧规则被忽略并给出数量', () => {
  const { list, added, dropped } = planRuleImport(
    [group([rule()])],
    [
      group([
        rule({ request: '/new' }),
        { key: 'legacy', open: true, request: '/old', responseText: '{}', language: 'json' },
      ]),
    ],
  );
  assert.equal(added, 1);
  assert.equal(dropped, 1);
  assert.deepEqual(
    list[1].interfaceList.map((r) => r.request),
    ['/new'],
  );
});

test('捕获与 HAR 里的 JavaScript 一律是静态文本，不是转换脚本', () => {
  assert.equal(capturedLanguageOf('javascript'), 'text/plain');
  assert.equal(capturedLanguageOf('json'), 'json');
  assert.equal(languageOfMime('application/javascript'), 'text/plain');
  assert.equal(languageOfMime('application/json; charset=utf-8'), 'json');
});

test('HAR 路径归一化：去网关前缀 / 忽略 query / 根路径不吞全站', () => {
  assert.equal(
    matchPathOf('http://192.10.42.61:99/api/biz-trial/writInstance/generate?x=1'),
    '/biz-trial/writInstance/generate',
  );
  assert.equal(matchPathOf('http://127.0.0.1:8082/prod-api/foo/bar'), '/foo/bar');
  assert.equal(matchPathOf('http://127.0.0.1:8082/api/'), '127.0.0.1:8082/');
  assert.equal(matchPathOf('http://127.0.0.1:8082/?action=foo'), '127.0.0.1:8082/');
});

test('HAR 导入的规则能命中本地代理去前缀后的请求 URL', () => {
  const parsed = parseHar({
    log: {
      entries: [
        {
          request: { method: 'POST', url: 'http://192.10.42.61:99/api/biz-trial/writInstance/generate' },
          response: { status: 200, content: { mimeType: 'application/json', text: '{"ok":true}' } },
        },
      ],
    },
  });
  const [imported] = harEntriesToRules(parsed.entries);
  assert.equal(imported.request, '/biz-trial/writInstance/generate');
  assert.equal(
    ruleMatchesRequest(
      { rule: imported, group: group([]) },
      {
        pageUrl: 'http://127.0.0.1:8082/',
        requestUrl: 'http://127.0.0.1:8082/biz-trial/writInstance/generate',
        method: 'POST',
      },
    ),
    true,
  );
});

test('HAR 导入批量前缀：删除 / 添加 / 组合替换 / 路径段边界', () => {
  assert.equal(applyPathPrefix('/api/biz-trial/x', '/api'), '/biz-trial/x');
  assert.equal(applyPathPrefix('/api/biz-trial/x', 'api/'), '/biz-trial/x');
  assert.equal(applyPathPrefix('/biz-trial/x', '', '/prod-api'), '/prod-api/biz-trial/x');
  assert.equal(applyPathPrefix('/api/biz-trial/x', '/api', 'prod-api/'), '/prod-api/biz-trial/x');
  assert.equal(applyPathPrefix('/apix/foo', '/api'), '/apix/foo');
  assert.equal(applyPathPrefix('127.0.0.1:8082/', '/api', '/prod-api'), '127.0.0.1:8082/');
});

/* ---------------- B. 父规则选择 ---------------- */

test('B1/B2 全局顺序 first-match：不再按 URL 精确度加权', () => {
  const broad = fullRule({
    key: 'broad',
    request: '/api/',
    matchType: 'contains',
    responses: [mock({ responseText: '{"broad":1}' })],
  });
  const exact = fullRule({
    key: 'exact',
    request: '^https://api\\.test/api/orders$',
    matchType: 'regex',
    responses: [mock({ responseText: '{"exact":1}' })],
  });
  const ctx = context('https://api.test/api/orders');
  assert.equal(
    selectParent(
      [
        { rule: broad, group: group([]) },
        { rule: exact, group: group([]) },
      ],
      ctx,
    ).rule.key,
    'broad',
  );
  assert.equal(
    selectParent(
      [
        { rule: exact, group: group([]) },
        { rule: broad, group: group([]) },
      ],
      ctx,
    ).rule.key,
    'exact',
  );
});

test('B3 规则关闭 / 分组页面范围不匹配 / 条目页面范围不匹配都不参与选择', () => {
  const ctx = context(SAMPLE_URL);
  const candidates = [
    { rule: fullRule({ open: false, responses: [mock({ responseText: '{}' })] }), group: group([]) },
    {
      rule: fullRule({ responses: [mock({ responseText: '{}' })] }),
      group: group([], { pageUrlFilter: 'other\\.test' }),
    },
    { rule: fullRule({ responses: [mock({ responseText: '{}' })], pageUrlFilter: '^https://shop' }), group: group([]) },
    {
      rule: fullRule({ responses: [mock({ responseText: '{}' })], pageUrlFilter: '^https://app' }),
      group: group([], { pageUrlFilter: 'app\\.test' }),
    },
  ];
  assert.deepEqual(
    candidates.map((c) => parentMatches(c, ctx)),
    [false, false, false, true],
  );
  assert.equal(selectParent(candidates, ctx).rule, candidates[3].rule);
});

test('B4 method：不同则不匹配，空表示任意', () => {
  const ctx = context(SAMPLE_URL, { method: 'POST', subject: subjectOf(SAMPLE_URL, { method: 'POST' }) });
  assert.equal(ruleMatchesRequest({ rule: rule({ matchMethod: 'GET' }), group: group([]) }, ctx), false);
  assert.equal(ruleMatchesRequest({ rule: rule({ matchMethod: 'POST' }), group: group([]) }, ctx), true);
  assert.equal(ruleMatchesRequest({ rule: rule({ matchMethod: '' }), group: group([]) }, ctx), true);
});

test('B5 父规则请求条件不满足就不匹配，不会拖到响应阶段再判', () => {
  const r = fullRule({ filters: [queryIs('source', 'qa')], responses: [mock({ responseText: '{}' })] });
  assert.equal(parentMatches({ rule: r, group: group([]) }, context(SAMPLE_URL)), false);
  assert.equal(parentMatches({ rule: r, group: group([]) }, context('https://api.test/api/orders?source=qa')), true);
});

test('B6 第一条匹配但本次没有任何方案命中：仍选它，不回退到后面的规则', () => {
  const first = fullRule({
    key: 'first',
    responses: [mock({ responseText: '{}', conditions: [queryIs('source', 'qa')] })],
    schemes: [requestScheme({ method: 'POST' }, { conditions: [queryIs('source', 'qa')] })],
  });
  const second = fullRule({ key: 'second', responses: [mock({ responseText: '{"second":true}' })] });
  const ctx = context(SAMPLE_URL);
  assert.equal(
    selectParent(
      [
        { rule: first, group: group([]) },
        { rule: second, group: group([]) },
      ],
      ctx,
    ).rule.key,
    'first',
  );
  assert.equal(pickStaticMock(first, ctx.subject), undefined);
  assert.equal(pickRequestScheme(first, ctx.subject), undefined);
  assert.equal(pickTransform(first, ctx.subject, 200), undefined);
});

test('B7 第一条是空规则：跳过，选后面的规则', () => {
  const empty = rule({ key: 'empty' });
  const real = fullRule({ key: 'real', responses: [mock({ responseText: '{}' })] });
  assert.equal(
    selectParent(
      [
        { rule: empty, group: group([]) },
        { rule: real, group: group([]) },
      ],
      context(SAMPLE_URL),
    ).rule.key,
    'real',
  );
});

/* ---------------- C. 三阶段执行（选择层） ---------------- */

test('C1 请求方案命中且静态 Mock 命中：三处都能选中，由引擎让 Mock 短路', () => {
  const r = fullRule({
    schemes: [requestScheme({ method: 'POST' })],
    responses: [transform(), mock({ responseText: '{"m":1}' })],
  });
  const ctx = context(SAMPLE_URL);
  // 静态 Mock 先于 JS 判定：即使 JS 方案排在列表前面，Mock 仍然命中
  assert.equal(pickRequestScheme(r, ctx.subject)?.actions.method, 'POST');
  assert.equal(pickStaticMock(r, ctx.subject, 'fetch')?.responseText, '{"m":1}');
  // JS 方案本身也是命中的：真正执行时由引擎在 Mock 短路处拦下
  assert.equal(pickTransform(r, ctx.subject, 200)?.id, r.responses[0].id);
});

test('C2 请求方案未命中、Mock 命中：只返回 Mock', () => {
  const r = fullRule({
    schemes: [requestScheme({ method: 'POST' }, { conditions: [queryIs('source', 'qa')] })],
    responses: [mock({ responseText: '{"m":1}' })],
  });
  const ctx = context(SAMPLE_URL);
  assert.equal(pickRequestScheme(r, ctx.subject), undefined);
  assert.equal(pickStaticMock(r, ctx.subject, 'fetch')?.responseText, '{"m":1}');
});

test('C3 两者都未命中：发原请求，真实响应透传', () => {
  const r = fullRule({
    schemes: [requestScheme({ method: 'POST' }, { conditions: [queryIs('source', 'qa')] })],
    responses: [
      mock({ responseText: '{}', conditions: [queryIs('source', 'qa')] }),
      transform({ conditions: [statusIs(500)] }),
    ],
  });
  const ctx = context(SAMPLE_URL);
  assert.equal(pickRequestScheme(r, ctx.subject), undefined);
  assert.equal(pickStaticMock(r, ctx.subject, 'fetch'), undefined);
  assert.equal(pickTransform(r, ctx.subject, 200), undefined);
});

test('C4 Mock 未命中、JS 按 status 命中：发请求，响应被转换', () => {
  const r = fullRule({
    responses: [
      mock({ responseText: '{}', conditions: [queryIs('source', 'qa')] }),
      transform({ conditions: [statusIs(500)] }),
    ],
  });
  const ctx = context(SAMPLE_URL);
  assert.equal(pickStaticMock(r, ctx.subject, 'fetch'), undefined);
  assert.equal(pickTransform(r, ctx.subject, 500)?.language, 'javascript');
  assert.equal(pickTransform(r, ctx.subject, 503), undefined);
});

test('静态 Mock 不认 status 条件；JS 转换认', () => {
  const r = fullRule({ responses: [mock({ responseText: '{"m":1}', conditions: [statusIs(500)] })] });
  const ctx = context(SAMPLE_URL);
  // 请求阶段拿不到 status：status 行对静态 Mock 不参与求值，不会因此恒不命中
  assert.equal(pickStaticMock(r, ctx.subject, 'fetch')?.responseText, '{"m":1}');
});

test('C5 请求分区关闭：请求不改写，响应判断照常', () => {
  const r = fullRule({
    requestEnabled: false,
    schemes: [requestScheme({ method: 'POST' })],
    responses: [mock({ responseText: '{"m":1}' })],
  });
  const ctx = context(SAMPLE_URL);
  assert.equal(pickRequestScheme(r, ctx.subject), undefined);
  assert.equal(pickStaticMock(r, ctx.subject, 'fetch')?.responseText, '{"m":1}');
});

test('C6 响应分区关闭：请求照常改写，真实响应透传', () => {
  const r = fullRule({
    responseEnabled: false,
    schemes: [requestScheme({ method: 'POST' })],
    responses: [mock({ responseText: '{"m":1}' }), transform()],
  });
  const ctx = context(SAMPLE_URL);
  assert.equal(pickRequestScheme(r, ctx.subject)?.actions.method, 'POST');
  assert.equal(pickStaticMock(r, ctx.subject, 'fetch'), undefined);
  assert.equal(pickTransform(r, ctx.subject, 200), undefined);
});

test('C7 规则总开关关掉再打开：方案配置仍在', () => {
  const r = fullRule({ schemes: [requestScheme({ method: 'POST' })], responses: [mock({ responseText: '{"m":1}' })] });
  const snapshot = JSON.stringify(r);
  r.open = false;
  assert.equal(parentMatches({ rule: r, group: group([]) }, context(SAMPLE_URL)), false);
  assert.equal(requestSchemesOf(r).length, 1);
  r.open = true;
  assert.equal(parentMatches({ rule: r, group: group([]) }, context(SAMPLE_URL)), true);
  assert.equal(JSON.stringify(r), snapshot);
  assert.deepEqual(laneSummaryOf(r), {
    request: { total: 1, enabled: 1, active: true, laneEnabled: true },
    response: { mocks: 1, transforms: 0, enabled: 1, active: true, laneEnabled: true },
  });
  const off = fullRule({
    requestEnabled: false,
    responseEnabled: false,
    schemes: [requestScheme({ method: 'POST' }), requestScheme({ method: 'PUT' }, { enabled: false })],
    responses: [mock(), transform()],
  });
  assert.deepEqual(laneSummaryOf(off), {
    request: { total: 2, enabled: 1, active: false, laneEnabled: false },
    response: { mocks: 0, transforms: 1, enabled: 1, active: false, laneEnabled: false },
  });
});

test('流类 Mock 只对兼容的传输层生效', () => {
  const ws = fullRule({ responses: [mock({ language: 'websocket', streamKind: 'ws', responseText: '< {"hi":1}' })] });
  const sse = fullRule({ responses: [mock({ language: 'sse', streamKind: 'sse', responseText: 'data: hi\n\n' })] });
  assert.equal(pickStaticMock(ws, subjectOf('wss://api.test/ws'), 'websocket')?.language, 'websocket');
  assert.equal(pickStaticMock(ws, subjectOf(SAMPLE_URL), 'fetch'), undefined);
  assert.equal(pickStaticMock(sse, subjectOf(SAMPLE_URL), 'fetch')?.language, 'sse');
  assert.equal(pickStaticMock(sse, subjectOf('wss://api.test/ws'), 'websocket'), undefined);
});

test('规则内遮挡：请求方案条件被启用的无条件静态 Mock 完全覆盖', () => {
  const covered = fullRule({
    schemes: [requestScheme({ method: 'POST' })],
    responses: [mock({ responseText: '{"m":1}' })],
  });
  assert.equal(coveringMockOf(covered, covered.lanes.request.schemes[0])?.responseText, '{"m":1}');
  const conditional = fullRule({
    schemes: [requestScheme({ method: 'POST' }, { conditions: [queryIs('source', 'dev')] })],
    responses: [mock({ responseText: '{"m":1}' })],
  });
  assert.equal(coveringMockOf(conditional, conditional.lanes.request.schemes[0])?.responseText, '{"m":1}');
  // Mock 停用、响应分区关闭、或方案条件比 Mock 更宽时不提示
  const off = fullRule({
    schemes: [requestScheme({ method: 'POST' })],
    responses: [mock({ responseText: '{"m":1}', open: false })],
  });
  assert.equal(coveringMockOf(off, off.lanes.request.schemes[0]), undefined);
  const laneOff = fullRule({
    responseEnabled: false,
    schemes: [requestScheme({ method: 'POST' })],
    responses: [mock({ responseText: '{"m":1}' })],
  });
  assert.equal(coveringMockOf(laneOff, laneOff.lanes.request.schemes[0]), undefined);
  const narrower = fullRule({
    schemes: [requestScheme({ method: 'POST' }, { conditions: [queryIs('source', 'qa')] })],
    responses: [mock({ responseText: '{"m":1}', conditions: [queryIs('source', 'dev')] })],
  });
  assert.equal(coveringMockOf(narrower, narrower.lanes.request.schemes[0]), undefined);
});

/* ---------------- D. 请求动作 ---------------- */

const input = (patch = {}) => ({
  url: SAMPLE_URL,
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-a': '1', 'X-Token': 'old' },
  body: '{"a":1,"nested":{"b":2},"rm":true}',
  ...patch,
});
const pairs = (url) => [...new URL(url).searchParams.entries()];

test('请求方案样本试算沿用引擎结果并生成可读字段差异', () => {
  const request = sample(SAMPLE_URL, { method: 'POST', body: { count: 1 } });
  const actions = {
    method: 'GET',
    query: [{ op: 'set', name: 'source', value: 'qa' }],
    headers: [{ op: 'set', name: 'x-token', value: 'new' }],
  };
  const preview = previewRequestActions(request, actions);

  assert.equal(preview.result.method, 'GET');
  assert.equal(preview.result.url, 'https://api.test/api/orders?source=qa&tag=a&tag=b');
  assert.equal(preview.result.bodyRemoved, true);
  assert.deepEqual(
    requestTrialLines(preview.result, request, 'restricted header').map(({ key, tone }) => ({ key, tone })),
    [
      { key: 'query.source', tone: 'change' },
      { key: 'x-token', tone: 'add' },
    ],
  );
});

test('D1 只改 URL（不含 query）：原 query 全部保留，query 操作不把参数追加到 hash 后面', () => {
  const result = applyRequestActions(input(), { url: 'https://qa.test/v2/orders' });
  assert.equal(result.url, 'https://qa.test/v2/orders?source=dev&tag=a&tag=b');
  assert.deepEqual(pairs(result.url), [
    ['source', 'dev'],
    ['tag', 'a'],
    ['tag', 'b'],
  ]);
  assert.deepEqual(
    result.changes.map((c) => c.type),
    ['url'],
  );
  const hashed = applyRequestActions(input({ url: 'https://api.test/a?keep=1#section' }), {
    query: [{ op: 'set', name: 'x', value: '2' }],
  });
  assert.equal(hashed.url, 'https://api.test/a?keep=1&x=2#section');
  assert.equal(new URL(hashed.url).search, '?keep=1&x=2');

  const hashRoute = applyRequestActions(input({ url: 'https://api.test/a#/route?foo=1&foo=2' }), {
    query: [{ op: 'set', name: 'x', value: '2' }],
  });
  assert.equal(hashRoute.url, 'https://api.test/a?x=2#/route?foo=1&foo=2');
  assert.equal(new URL(hashRoute.url).hash, '#/route?foo=1&foo=2');
  assert.deepEqual(validateRequestActions({ url: 'https://qa.test/v2#/route?v=2' }), []);
});

test('D2 目标 URL 带 query + 保留原 query：目标里的 query 被忽略', () => {
  const result = applyRequestActions(input(), { url: 'https://qa.test/v2/orders?v=2', querySource: 'original' });
  assert.deepEqual(pairs(result.url), [
    ['source', 'dev'],
    ['tag', 'a'],
    ['tag', 'b'],
  ]);
  assert.equal(result.url.startsWith('https://qa.test/v2/orders?'), true);
});

test('D3 目标 URL 带 query + 改用目标 query：原 query 丢弃', () => {
  const result = applyRequestActions(input(), { url: 'https://qa.test/v2/orders?v=2', querySource: 'target' });
  assert.deepEqual(pairs(result.url), [['v', '2']]);
});

test('D4 目标 URL 带 query 且未选择：不能保存；非 http(s) 目标也是非法', () => {
  assert.deepEqual(validateRequestActions({ url: 'https://qa.test/v2/orders?v=2' }), [{ code: 'url-has-query' }]);
  assert.deepEqual(validateRequestActions({ url: 'ftp://qa.test/v2' }), [{ code: 'url-invalid' }]);
  assert.deepEqual(validateRequestActions({ url: 'https://qa.test/v2/orders?v=2', querySource: 'original' }), []);
  assert.throws(
    () => applyRequestActions(input(), { url: 'https://qa.test/v2/orders?v=2' }),
    (error) => error instanceof RequestActionError && error.code === 'url-has-query',
  );
});

test('D5/D6/D7/D8 query 操作：设置替换同名全部值并保留首次位置，移除删除全部同名项，未操作的键值对与顺序不变', () => {
  const result = applyRequestActions(input(), {
    query: [
      { op: 'set', name: 'tag', value: 'one' },
      { op: 'set', name: 'new', value: 'n' },
    ],
  });
  assert.deepEqual(pairs(result.url), [
    ['source', 'dev'],
    ['tag', 'one'],
    ['new', 'n'],
  ]);
  const removed = applyRequestActions(input(), {
    query: [
      { op: 'remove', name: 'tag' },
      { op: 'remove', name: 'nope' },
    ],
  });
  assert.deepEqual(pairs(removed.url), [['source', 'dev']]);
  assert.equal(removed.url, 'https://api.test/api/orders?source=dev');
  assert.deepEqual(removed.changes, [{ type: 'query', op: 'remove', key: 'tag', before: ['a', 'b'] }]);
  const touched = applyRequestActions(input(), { query: [{ op: 'set', name: 'source', value: 'prod' }] });
  assert.equal(touched.url, 'https://api.test/api/orders?source=prod&tag=a&tag=b');
  // 没有任何 URL / query 动作：URL 原样（编码写法也不变）
  assert.equal(applyRequestActions(input({ url: 'https://api.test/a b?flag' }), {}).url, 'https://api.test/a b?flag');
  // 一旦重排 query：解码后的键值对不变，编码写法可能变化（已知差异）
  assert.equal(
    applyRequestActions(input({ url: 'https://api.test/a%20b?flag' }), {
      query: [{ op: 'set', name: 'k', value: 'v' }],
    }).url,
    'https://api.test/a%20b?flag=&k=v',
  );
});

test('D9 header：设置覆盖同名（大小写不敏感），移除按大小写不敏感删除', () => {
  const result = applyRequestActions(input(), {
    headers: [
      { op: 'set', name: 'X-TOKEN', value: 'new' },
      { op: 'remove', name: 'Content-Type' },
    ],
  });
  assert.deepEqual(result.headers, { 'x-a': '1', 'x-token': 'new' });
  assert.deepEqual(result.changes, [
    { type: 'header', op: 'set', key: 'x-token', after: 'new' },
    { type: 'header', op: 'remove', key: 'content-type' },
  ]);
  // 没有请求头动作：原对象不被改写
  const source = input();
  applyRequestActions(source, {});
  assert.deepEqual(source.headers, { 'content-type': 'application/json', 'x-a': '1', 'X-Token': 'old' });
});

test('D10 method 改为 GET：请求体不发送，Content-Type / Content-Length 移除，并标记请求体已移除', () => {
  const result = applyRequestActions(input(), { method: 'GET', body: { mode: 'replace', text: '{"ignored":true}' } });
  assert.equal(result.body, undefined);
  assert.equal(result.bodyRemoved, true);
  // 没有请求头动作：其余请求头连大小写都保持原样
  assert.deepEqual(result.headers, { 'x-a': '1', 'X-Token': 'old' });
  assert.deepEqual(
    result.changes.map((c) => c.type),
    ['method', 'body-removed'],
  );
  // 原本就没有请求体的 GET：不动它的请求头
  const get = applyRequestActions(input({ method: 'GET', body: undefined }), {
    query: [{ op: 'remove', name: 'tag' }],
  });
  assert.equal(get.bodyRemoved, false);
  assert.equal(get.headers['content-type'], 'application/json');
  // HEAD 同样
  assert.equal(applyRequestActions(input(), { method: 'HEAD' }).bodyRemoved, true);
  const emptyStringBody = applyRequestActions(
    input({ body: '', headers: { 'Content-Type': 'application/json', 'CONTENT-LENGTH': '0', accept: '*/*' } }),
    { method: 'GET' },
  );
  assert.equal(emptyStringBody.bodyRemoved, true);
  assert.deepEqual(emptyStringBody.headers, { accept: '*/*' });
});

test('D11 body 四种模式：keep / fields / replace / raw', () => {
  assert.equal(applyRequestActions(input(), { body: { mode: 'keep' } }).body, '{"a":1,"nested":{"b":2},"rm":true}');
  const fields = applyRequestActions(input(), {
    body: {
      mode: 'fields',
      fields: [
        { op: 'set', path: 'nested.c', value: 'true' },
        { op: 'set', path: 'a', value: '2' },
        { op: 'remove', path: 'rm' },
      ],
    },
  });
  assert.deepEqual(JSON.parse(fields.body), { a: 2, nested: { b: 2, c: true } });
  assert.deepEqual(fields.changes, [
    { type: 'body', op: 'set', key: 'nested.c', after: 'true' },
    { type: 'body', op: 'set', key: 'a', before: '1', after: '2' },
    { type: 'body', op: 'remove', key: 'rm' },
  ]);
  assert.equal(applyRequestActions(input(), { body: { mode: 'replace', text: '{"x":1}' } }).body, '{"x":1}');
  assert.equal(applyRequestActions(input(), { body: { mode: 'raw', text: 'hello=world' } }).body, 'hello=world');
  // 没有请求体时按空对象处理
  assert.deepEqual(
    JSON.parse(
      applyRequestActions(input({ body: undefined }), {
        body: { mode: 'fields', fields: [{ op: 'set', path: 'a', value: '1' }] },
      }).body,
    ),
    { a: 1 },
  );
  // 对象形态的请求体按 JSON 处理
  assert.equal(
    applyRequestActions(input({ body: { a: 1 } }), {
      body: { mode: 'fields', fields: [{ op: 'set', path: 'b', value: '2' }] },
    }).body,
    '{"a":1,"b":2}',
  );
  // FormData / URLSearchParams / 不可读 body 不能被伪装成空 JSON 对象覆盖
  assert.throws(
    () =>
      applyRequestActions(input({ body: new FormData() }), {
        body: { mode: 'fields', fields: [{ op: 'set', path: 'a', value: '1' }] },
      }),
    (error) => error.code === 'body-not-json',
  );
  assert.throws(
    () =>
      applyRequestActions(input({ body: new URLSearchParams('a=1') }), {
        body: { mode: 'fields', fields: [{ op: 'set', path: 'b', value: '2' }] },
      }),
    (error) => error.code === 'body-not-json',
  );
  assert.throws(
    () =>
      applyRequestActions(input({ bodyUnavailable: true }), {
        body: { mode: 'fields', fields: [{ op: 'set', path: 'a', value: '1' }] },
      }),
    (error) => error.code === 'body-not-json',
  );
});

test('D12 fields 校验：数组下标路径、值不是合法 JSON、原 body 不是 JSON 对象', () => {
  const issues = validateRequestActions({
    body: {
      mode: 'fields',
      fields: [
        { op: 'set', path: 'list[0].id', value: '1' },
        { op: 'set', path: 'a', value: '{bad' },
        { op: 'remove', path: '' },
      ],
    },
  });
  assert.deepEqual(issues, [
    { code: 'body-path', index: 0 },
    { code: 'body-json', index: 1 },
    { code: 'body-path', index: 2 },
  ]);
  for (const path of ['__proto__.polluted', 'a.constructor.prototype.polluted', 'a.prototype.polluted']) {
    assert.deepEqual(
      validateRequestActions({ body: { mode: 'fields', fields: [{ op: 'set', path, value: 'true' }] } }),
      [{ code: 'body-path', index: 0 }],
    );
  }
  assert.equal({}.polluted, undefined);
  assert.throws(
    () =>
      applyRequestActions(input({ body: 'a=1&b=2' }), {
        body: { mode: 'fields', fields: [{ op: 'set', path: 'a', value: '1' }] },
      }),
    (error) => error.code === 'body-not-json',
  );
  // 中间一层是标量：属于路径错误，不是静默覆盖
  assert.throws(
    () => applyRequestActions(input(), { body: { mode: 'fields', fields: [{ op: 'set', path: 'a.b', value: '1' }] } }),
    (error) => error.code === 'body-path' && error.index === 0,
  );
  assert.deepEqual(validateRequestActions({ body: { mode: 'replace', text: '{bad' } }), [{ code: 'body-json' }]);
  assert.deepEqual(validateRequestActions({ body: { mode: 'replace', text: '{"ok":true}' } }), []);
  // 传入样本后能发现“只有算过才知道”的问题
  assert.deepEqual(
    validateRequestActions(
      { body: { mode: 'fields', fields: [{ op: 'set', path: 'a', value: '1' }] } },
      input({ body: 'a=1' }),
    ),
    [{ code: 'body-not-json' }],
  );
});

test('D13 header 名含非法字符 / 值含换行：校验不通过；D14 受限请求头：通过但标记受限', () => {
  assert.deepEqual(
    validateRequestActions({
      headers: [
        { op: 'set', name: 'x a', value: '1' },
        { op: 'set', name: 'x-b', value: 'a\r\nb' },
      ],
    }),
    [
      { code: 'header-name', index: 0 },
      { code: 'header-value', index: 1 },
    ],
  );
  assert.throws(
    () => applyRequestActions(input(), { headers: [{ op: 'set', name: 'bad name', value: '1' }] }),
    (error) => error.code === 'header-name',
  );
  assert.equal(isRestrictedRequestHeader('Cookie'), true);
  assert.equal(isRestrictedRequestHeader('Host'), true);
  assert.equal(isRestrictedRequestHeader('Referer'), true);
  assert.equal(isRestrictedRequestHeader('Sec-Fetch-Mode'), true);
  assert.equal(isRestrictedRequestHeader('Origin'), true);
  assert.equal(isRestrictedRequestHeader('X-Token'), false);
  assert.equal(isRestrictedRequestHeader('Authorization'), false);
  const result = applyRequestActions(input(), {
    headers: [
      { op: 'set', name: 'cookie', value: 'a=1' },
      { op: 'set', name: 'authorization', value: 'Bearer x' },
    ],
  });
  assert.deepEqual(result.restrictedHeaders, ['cookie']);
  assert.deepEqual(
    requestActionCounts({
      url: 'https://a.test',
      method: 'GET',
      query: [{ op: 'remove', name: 'a' }],
      headers: [{ op: 'set', name: 'a', value: '1' }],
      body: {
        mode: 'fields',
        fields: [
          { op: 'set', path: 'a', value: '1' },
          { op: 'remove', path: 'b' },
        ],
      },
    }),
    { url: 1, method: 1, query: 1, headers: 1, body: 2, script: false },
  );
  assert.deepEqual(requestActionCounts({ script: { body: 'return 1' } }), {
    url: 0,
    method: 0,
    query: 0,
    headers: 0,
    body: 0,
    script: true,
  });
});

test('动作顺序：先 URL / query 基础，再 query 操作，然后请求头、method、请求体', () => {
  const result = applyRequestActions(input(), {
    url: 'https://qa.test/o',
    querySource: 'target',
    query: [{ op: 'remove', name: 'v' }],
    method: 'DELETE',
    headers: [{ op: 'remove', name: 'x-a' }],
    body: { mode: 'raw', text: 'x' },
  });
  assert.equal(result.url, 'https://qa.test/o');
  assert.equal(result.method, 'DELETE');
  assert.equal(result.body, 'x');
});

/* ---------------- I. 候选预检与样本推演 ---------------- */

test('I1/I2 候选按侧栏顺序列出，标出赢家与被遮挡；I6 未知数据如实标注', () => {
  const first = fullRule({
    key: 'first',
    request: '^https://api\\.test/api/',
    matchType: 'regex',
    schemes: [requestScheme({ method: 'POST' })],
    responses: [mock({ responseText: '{"first":1}' })],
  });
  const second = fullRule({ key: 'second', request: '/api/orders', responses: [transform()] });
  const other = fullRule({ key: 'other', request: '/api/profile', responses: [mock({ responseText: '{}' })] });
  const disabled = fullRule({ key: 'disabled', request: '/api/', open: false });
  const candidates = listParentCandidates(
    [group([other, first, second, disabled])],
    'https://app.test/checkout',
    sample(SAMPLE_URL),
  );
  assert.deepEqual(
    candidates.map((c) => [c.rule.key, c.order, c.active]),
    [
      ['first', 1, true],
      ['second', 2, true],
      ['disabled', 3, false],
    ],
  );
  const result = simulate({
    groups: [group([other, first, second])],
    pageUrl: 'https://app.test/checkout',
    sample: sample(SAMPLE_URL),
  });
  assert.equal(result.parent?.rule.key, 'first');
  assert.equal(result.order, 2);
  // 赢家就是它自己：没有遮挡警告
  assert.equal(result.winner, undefined);
  assert.equal(result.branch, 'mock');
  assert.equal(result.mock?.responseText, '{"first":1}');
  assert.equal(result.request?.actions.method, 'POST');
  assert.deepEqual(result.warnings, ['mock-shadows-request']);
  const unknown = simulate({
    groups: [group([first])],
    sample: sample(SAMPLE_URL, { headers: undefined, body: 'x', bodyUnavailable: true }),
  });
  assert.equal(unknown.headersUnknown, true);
  assert.equal(unknown.bodyUnknown, true);
});

test('I3 追加到已有规则且它的静态 Mock 会命中样本：由 Mock 返回，改写请求不会发送', () => {
  const existing = fullRule({
    key: 'existing',
    request: '/api/orders',
    responses: [mock({ responseText: '{"m":1}' })],
  });
  const result = simulate({
    groups: [group([existing])],
    sample: sample(SAMPLE_URL),
    draft: { kind: 'request', target: 'existing', scheme: requestScheme({ method: 'PUT' }) },
  });
  assert.equal(result.parent?.rule.key, 'existing');
  assert.equal(result.winner, undefined);
  assert.equal(result.branch, 'mock');
  assert.deepEqual(result.warnings, ['mock-shadows-request']);
  // 原规则对象不被推演改写
  assert.equal(requestSchemesOf(existing).length, 0);
});

test('I4 选择新建父规则，而已有规则会先命中：给出遮挡警告', () => {
  const existing = fullRule({
    key: 'existing',
    request: '^https://api\\.test/',
    matchType: 'regex',
    responses: [mock({ responseText: '{"m":1}' })],
  });
  const result = simulate({
    groups: [group([existing])],
    sample: sample(SAMPLE_URL),
    draft: {
      kind: 'request',
      target: 'new',
      groupId: 'nope',
      newGroupName: '新分组',
      match: { request: SAMPLE_URL },
      scheme: requestScheme({ method: 'PUT' }),
    },
  });
  assert.equal(result.created, true);
  assert.equal(result.parent?.rule.lanes.request.schemes.length, 1);
  assert.equal(result.parent?.rule.lanes.response.enabled, false);
  assert.equal(result.winner?.rule.key, 'existing');
  assert.deepEqual(result.warnings, ['parent-shadowed']);
  const clean = simulate({
    groups: [],
    sample: sample(SAMPLE_URL),
    draft: { kind: 'request', target: 'new', scheme: requestScheme({ method: 'PUT' }) },
  });
  assert.equal(clean.winner, undefined);
  assert.equal(clean.branch, 'rewrite');
  assert.equal(clean.request?.actions.method, 'PUT');
  assert.deepEqual(
    clean.changes?.changes.map((c) => c.type),
    ['method'],
  );
});

test('I5 真实 status 未指定 / 指定：JS 转换分别显示等待真实响应 / 命中或未命中', () => {
  const r = fullRule({ responses: [transform({ conditions: [statusIs(500)] })] });
  const pending = simulate({ groups: [group([r])], sample: sample(SAMPLE_URL) });
  assert.equal(pending.transformPending, true);
  assert.equal(pending.transform, undefined);
  assert.equal(pending.branch, 'real');
  assert.equal(
    simulate({ groups: [group([r])], sample: sample(SAMPLE_URL), statusAssume: 500 }).transform?.language,
    'javascript',
  );
  assert.equal(simulate({ groups: [group([r])], sample: sample(SAMPLE_URL), statusAssume: 200 }).transform, undefined);
  const hit = simulate({ groups: [group([r])], sample: sample(SAMPLE_URL), statusAssume: 500 });
  assert.equal(hit.transformPending, false);
});

test('样本试算：按引擎同一套算法算出差异；脚本模式标记为无法静态计算', () => {
  const structured = simulate({
    groups: [],
    sample: sample(SAMPLE_URL, { method: 'POST', body: '{"a":1}' }),
    draft: {
      kind: 'request',
      target: 'new',
      scheme: requestScheme({
        url: 'https://qa.test/v2/orders',
        method: 'GET',
        headers: [{ op: 'remove', name: 'accept' }],
      }),
    },
  });
  assert.equal(structured.changes?.url, 'https://qa.test/v2/orders?source=dev&tag=a&tag=b');
  assert.equal(structured.changes?.bodyRemoved, true);
  assert.equal(structured.changesError, undefined);
  const scripted = simulate({
    groups: [],
    sample: sample(SAMPLE_URL),
    draft: { kind: 'request', target: 'new', scheme: requestScheme({ script: { url: 'https://qa.test/x' } }) },
  });
  assert.equal(scripted.changesUnknown, true);
  const broken = simulate({
    groups: [],
    sample: sample(SAMPLE_URL, { method: 'POST', body: 'a=1&b=2' }),
    draft: {
      kind: 'request',
      target: 'new',
      scheme: requestScheme({ body: { mode: 'fields', fields: [{ op: 'set', path: 'a', value: '1' }] } }),
    },
  });
  assert.equal(broken.changesError, 'body-not-json');
});

/* ---------------- 存储与计划：新结构下的补丁、身份与冲突 ---------------- */

test('补丁按 id 定位请求方案；ensureRuleIdentities 给请求方案与条件补 id', () => {
  const before = [
    group([
      fullRule({
        key: 'r',
        schemes: [requestScheme({ method: 'POST' }, { id: 's1' })],
        responses: [mock({ id: 'v1' })],
      }),
    ]),
  ];
  const after = structuredClone(before);
  after[0].interfaceList[0].lanes.request.schemes[0].actions.method = 'PUT';
  const patches = diffRules(before, after);
  assert.deepEqual(
    patches.map((p) => p.path),
    [
      [
        { field: 'id', value: before[0].id },
        'interfaceList',
        { field: 'key', value: 'r' },
        'lanes',
        'request',
        'schemes',
        { field: 'id', value: 's1' },
        'actions',
        'method',
      ],
    ],
  );
  // 新增一个方案：只多出一条“按 id 新增”的补丁
  after[0].interfaceList[0].lanes.request.schemes.push(requestScheme({ method: 'DELETE' }, { id: 's2' }));
  const added = diffRules(before, after);
  assert.equal(added.length, 2);
  assert.deepEqual(added[0].path.at(-1), 'method');
  assert.deepEqual(added[1].path.at(-1), { field: 'id', value: 's2' });
  assert.equal(added[1].after.exists, true);
  // 删掉全部方案：一条“按 id 删除”的补丁；空数组与“没有这个字段”等价，不产生补丁
  const emptyLanes = structuredClone(before);
  emptyLanes[0].interfaceList[0].lanes.request.schemes = [];
  assert.deepEqual(
    diffRules(before, emptyLanes).map((p) => [p.kind, p.path.at(-1), p.after.exists]),
    [['value', { field: 'id', value: 's1' }, false]],
  );
  const bare = structuredClone(before);
  delete bare[0].interfaceList[0].lanes.request.schemes;
  assert.equal(diffRules(emptyLanes, bare).length, 0);
  const stamped = ensureRuleIdentities([
    group([
      fullRule({
        key: 'r',
        schemes: [requestScheme({ method: 'POST' }, { conditions: [queryIs('a', '1')] })],
        responses: [mock({ id: 'v1' })],
      }),
    ]),
  ])[0];
  const scheme = stamped.interfaceList[0].lanes.request.schemes[0];
  assert.ok(scheme.id && scheme.id !== 'v1');
  assert.ok(scheme.conditions[0].id);
  // 没有方案数组 / 被写成对象的旧数据不会让身份补全抛错
  const odd = ensureRuleIdentities([
    group([{ ...fullRule(), lanes: { request: { enabled: true, schemes: {} }, response: { enabled: true } } }]),
  ])[0];
  assert.deepEqual(odd.interfaceList[0].lanes.request.schemes, {});
});

test('追加响应方案：不补兜底、不重排；同条件冲突要明确处理；带请求改写的父规则无法确认', async () => {
  const { snapshotCapturedExchange } = await import('../src/utils/capture/capturedExchange.ts');
  const snapshot = await snapshotCapturedExchange({
    request: { url: SAMPLE_URL, method: 'GET', headers: [], postData: undefined },
    requestHeadersKnown: false,
    requestBodyAvailability: 'unavailable',
    response: { status: 200, headers: [] },
    cachedContent: 'new',
    responseBodyAvailability: 'available',
  });
  const scope = group([]);
  const target = fullRule({ key: 'r', request: '/api/orders', responses: [mock({ responseText: '{"a":1}' })] });
  // 两条无条件方案 = 同条件冲突：追加的那条永远不会执行
  assert.deepEqual(
    planResponseAddition({ group: scope, rule: target, draft: mock({ responseText: '{"b":2}' }), snapshot }).issues,
    ['same-conditions'],
  );
  const replaced = planResponseAddition({
    group: scope,
    rule: target,
    draft: mock({ responseText: '{"b":2}' }),
    snapshot,
    resolution: 'update',
  });
  assert.equal(replaced.action, 'updated');
  assert.equal(replaced.rule.responses.length, 1);
  // 排在后面的条件方案会被前面的“匹配全部”挡住：按未解决处理，目标规则不被改动
  const conditional = planResponseAddition({
    group: scope,
    rule: target,
    draft: mock({ responseText: '{"c":3}', conditions: [queryIs('source', 'dev')] }),
    snapshot,
  });
  assert.equal(conditional.action, 'unresolved');
  assert.deepEqual(conditional.issues, ['shadowed-sample']);
  assert.deepEqual(
    target.responses.map((v) => v.responseText),
    ['{"a":1}'],
  );
  // 停用新方案后可以保存：追加到末尾，已有方案的位置不变
  const disabled = planResponseAddition({
    group: scope,
    rule: target,
    draft: mock({ responseText: '{"c":3}', conditions: [queryIs('source', 'dev')] }),
    snapshot,
    resolution: 'disabled',
  });
  assert.equal(disabled.action, 'added');
  assert.equal(disabled.rule.responses.at(-1).open, false);
  const fresh = fullRule({ key: 'e', request: '/api/orders' });
  const first = planResponseAddition({
    group: scope,
    rule: fresh,
    draft: mock({ responseText: '{"first":1}', conditions: [queryIs('source', 'dev')] }),
    snapshot,
  });
  assert.equal(first.action, 'added');
  assert.equal(first.rule.responses.length, 1);
  assert.equal(fresh.responses.length, 0);
  // 父规则带请求改写：捕获到的可能是改写后的请求，原始请求是否命中无法确认
  const withRewrite = fullRule({ key: 'w', request: '/api/orders', schemes: [requestScheme({ method: 'POST' })] });
  assert.deepEqual(
    planResponseAddition({ group: scope, rule: withRewrite, draft: mock({ responseText: '{}' }), snapshot }).issues,
    ['parent-unknown'],
  );
  assert.deepEqual(
    planResponseAddition({
      group: scope,
      rule: withRewrite,
      draft: mock({ responseText: '{}' }),
      snapshot,
      acknowledgeUnknown: true,
    }).issues,
    [],
  );
});

test('复制规则：请求改写随规则一起复制；合并响应时同条件冲突要明确处理', () => {
  const source = fullRule({
    key: 'src',
    schemes: [requestScheme({ method: 'POST' }, { conditions: [queryIs('a', '1')] })],
    responses: [mock({ responseText: '{"a":1}' })],
  });
  const target = fullRule({ key: 'dst', request: source.request, responses: [mock({ responseText: '{"old":1}' })] });
  const copy = planRuleCopy({
    sourceGroup: group([]),
    sourceRule: source,
    targetGroup: group([target]),
    mode: 'copy-rule',
  });
  assert.equal(copy.action, 'created');
  assert.equal(copy.rule.lanes.request.schemes[0].actions.method, 'POST');
  assert.notEqual(copy.rule.lanes.request.schemes[0].id, source.lanes.request.schemes[0].id);
  assert.notEqual(
    copy.rule.lanes.request.schemes[0].conditions[0].id,
    source.lanes.request.schemes[0].conditions[0].id,
  );
  const merge = planRuleCopy({
    sourceGroup: group([]),
    sourceRule: source,
    targetGroup: group([target]),
    targetRuleKey: 'dst',
    mode: 'merge-responses',
  });
  assert.deepEqual(merge.issues, ['same-condition-response']);
  const updated = planRuleCopy({
    sourceGroup: group([]),
    sourceRule: source,
    targetGroup: group([target]),
    targetRuleKey: 'dst',
    mode: 'merge-responses',
    conflictAction: 'update',
  });
  assert.equal(updated.action, 'merged');
  assert.equal(updated.updated, 1);
  assert.equal(updated.rule.responses[0].responseText, '{"a":1}');
  const emptyTarget = fullRule({ key: 'dst', request: source.request });
  const appended = planRuleCopy({
    sourceGroup: group([]),
    sourceRule: source,
    targetGroup: group([emptyTarget]),
    targetRuleKey: 'dst',
    mode: 'copy-variant',
    sourceVariantId: source.responses[0].id,
  });
  assert.equal(appended.action, 'merged');
  assert.equal(appended.rule.responses.length, 1);
  assert.equal(requestSchemesOf(appended.rule).length, 0);
});
