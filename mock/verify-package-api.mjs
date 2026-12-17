#!/usr/bin/env node
/**
 * 工作区包的公开 API 契约（运行期部分）。
 *
 * 类型契约在 packages/<pkg>/test/api.types.ts 由 `pnpm compile` 保证；
 * 这里保证三个包的入口确实导出这些运行时成员，且没有把应用层能力混进包。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as common from '@ajax-tools/common-utils';
import * as core from '@ajax-tools/interceptor-core';
import * as rules from '@ajax-tools/rule-engine';

const COMMON_EXPORTS = [
  'parseUrlParts',
  'parseQueryString',
  'queryOf',
  'searchEntriesOf',
  'hashQueryEntriesOf',
  'isValidHeaderName',
  'headerValue',
  'hasHeader',
  'normalizeHeaders',
  'setHeader',
  'removeHeader',
  'mergeHeaders',
  'parseHeaderLines',
];
const CORE_EXPORTS = [
  'AjaxInterceptor',
  'XhrInterceptor',
  'FetchInterceptor',
  'EventSourceInterceptor',
  'WebSocketInterceptor',
  'InterceptorManager',
  'parseUrlParams',
  'formatHeaders',
  'parseSseEvents',
  'parseWsFrames',
  'looksLikeStreamText',
  'toText',
  'isBinaryBody',
  'bytesToBase64',
  'base64ToBlob',
  'encodeBody',
  'encodeBodyAsync',
  'readRequestBody',
  'createSseParser',
  'headerValue',
  'isEventStreamMime',
  'acceptsEventStream',
  'isSseNetworkRequest',
  'isNoBodyResponse',
  'mockContentType',
  'buildMockHeaders',
];
const RULE_EXPORTS = [
  'defaultInterface',
  'defaultRequestScheme',
  'defaultAjaxDataList',
  'createLanes',
  'isCurrentRule',
  'requestSchemesOf',
  'responseSchemesOf',
  'hasScriptActions',
  'hasRequestActions',
  'isRequestSchemeConfigured',
  'isResponseSchemeConfigured',
  'ruleHasActiveScheme',
  'laneSummaryOf',
  'dropLegacyRules',
  'ruleKindOf',
  'variantKindOf',
  'executionModeOf',
  'executionModeForLanguage',
  'matchRuleUrl',
  'matchPageUrl',
  'strToRegExp',
  'testRegExp',
  'isValidRegex',
  'matchesFilter',
  'matchFilters',
  'queryOf',
  'headerOf',
  'parsePath',
  'getByPath',
  'normalizeBody',
  'splitFilters',
  'hasInvalidRegex',
  'groupMatchesPage',
  'sanitizePageFilters',
  'unmatchedGroupCount',
  'parseStatusCode',
  'isValidStatusCode',
  'statusCodeState',
  'newVariantId',
  'defaultVariant',
  'normalizeRule',
  'normalizeRules',
  'binaryKeysOf',
  'applyRequestActions',
  'validateRequestActions',
  'requestActionCounts',
  'createRequestActions',
  'RequestActionError',
  'selectParent',
  'pickRequestScheme',
  'pickStaticMock',
  'pickTransform',
  'parentFilters',
  'simulate',
  'listParentCandidates',
  'subjectOfSample',
  'coveringMockOf',
];

test('common-utils 入口导出共享 URL/query 解析能力', () => {
  for (const name of COMMON_EXPORTS) assert.equal(typeof common[name], 'function', `缺少导出 ${name}`);
  assert.deepEqual(JSON.parse(JSON.stringify(common.queryOf('https://a.test/#/route?tag=a&tag=b'))), {
    tag: ['a', 'b'],
  });
});

test('interceptor-core 入口导出拦截链、Mock 协议与协议工具', () => {
  for (const name of CORE_EXPORTS) assert.equal(typeof core[name], 'function', `缺少导出 ${name}`);
  const engine = core.AjaxInterceptor.create();
  assert.equal(typeof engine.addInterceptor, 'function');
  assert.equal(typeof engine.start, 'function');
  assert.equal(typeof engine.stop, 'function');
  assert.equal(typeof engine.isStarted(), 'boolean');
});

test('rule-engine 入口导出模型默认值、选择、请求动作与推演', () => {
  for (const name of RULE_EXPORTS) assert.equal(typeof rules[name], 'function', `缺少导出 ${name}`);
  assert.ok(Array.isArray(rules.HTTP_METHOD_MAP));
  assert.ok(Array.isArray(rules.COLOR_MAP));
  const rule = rules.defaultInterface();
  assert.deepEqual(rule.lanes, { request: { enabled: true, schemes: [] }, response: { enabled: true } });
  assert.deepEqual(rule.responses, []);
});

test('包边界：不向内核泄漏捕获协议 / 规则存储 / i18n', () => {
  for (const name of ['captureInterceptor', 'startNetworkCapture', 'emit', 'getState', 'writeRules', 't']) {
    assert.equal(name in common, false, `common-utils 不应导出 ${name}`);
  }
  for (const name of ['captureInterceptor', 'startNetworkCapture', 'emit', 'getState', 'writeRules', 't']) {
    assert.equal(name in core, false, `interceptor-core 不应导出 ${name}`);
  }
  for (const name of ['t', 'setLocale', 'planRuleCopy', 'writeRules', 'captureInterceptor']) {
    assert.equal(name in rules, false, `rule-engine 不应导出 ${name}`);
  }
});

test('核心引擎可在无扩展环境创建并启停', () => {
  const engine = core.AjaxInterceptor.create({
    enableFetch: false,
    enableXHR: false,
    enableEventSource: false,
    enableWebSocket: false,
  });
  engine.start();
  assert.equal(engine.isStarted(), true);
  engine.stop();
  assert.equal(engine.isStarted(), false);
});
