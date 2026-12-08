#!/usr/bin/env node
/**
 * 筛选条件 / 文本类型 / 二进制分类 / 组规则 的逻辑回归。
 *
 * 直接 import src 下的 TS（Node 26 原生剥离类型 + mock/ts-loader.mjs 补扩展名），
 * 不依赖构建产物，跑得比浏览器用例快一个数量级。
 *
 * 用法：node --import ./mock/ts-loader.mjs mock/verify-filters.mjs
 */

import { parsePath, getByPath, normalizeBody, queryOf, headerOf, matchesFilter, matchFilters, splitFilters, hasInvalidRegex } from '../src/utils/rules/filter.ts';
import { groupMatchesPage } from '../src/utils/rules/groupScope.ts';
import { detectTextKind, formatTextByKind, parseStreamFrames, textKindOf } from '../src/utils/rules/textKind.ts';
import { binaryKindOf, formatBytes } from '../src/utils/rules/binaryKind.ts';
import { nextIframeVisible } from '../src/utils/ui/sidePanel.ts';
import { normalizeRule, isFallbackVariant, binaryKeysOf } from '../src/utils/rules/variant.ts';
import { pickVariant, hasConditionalVariants } from '../src/utils/rules/variantPick.ts';
import { defersToStatus, filtersPassAtResponse, requestFiltersPass, ruleMatchesAtResponse, selectRule, selectRuleAtResponse, selectRuleVerdict, ruleSpecificity } from '../src/utils/rules/select.ts';
import { matchRuleUrl, matchPageUrl } from '../src/utils/rules/match.ts';
import { isValidStatusCode, parseStatusCode, statusCodeState } from '../src/utils/rules/status.ts';

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) failed += 1;
  console.log((ok ? '✔' : '✘') + ' ' + label + (detail ? '：' + detail : ''));
}
const eq = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected),
  JSON.stringify(actual) + ' ≠ ' + JSON.stringify(expected));
const f = (field, op, value, key) => ({ id: field + '-' + op, field, op, value, key });

/* ---------- 1. jq 风格路径 ---------- */
console.log('\n[1] 路径取值');
eq('a.b', parsePath('a.b'), ['a', 'b']);
eq('a.b[0].c', parsePath('a.b[0].c'), ['a', 'b', 0, 'c']);
eq('a[0].b', parsePath('a[0].b'), ['a', 0, 'b']);
eq('$.a.b', parsePath('$.a.b'), ['a', 'b']);
eq('["a.b"]', parsePath('["a.b"].c'), ['a.b', 'c']);
eq('空路径', parsePath(''), []);
const data = { a: { b: [{ c: 42 }] }, list: [10, 20], 'x.y': 1 };
eq('取值 a.b[0].c', getByPath(data, 'a.b[0].c'), 42);
eq('取值 list[1]', getByPath(data, 'list[1]'), 20);
eq('取值 ["x.y"]', getByPath(data, '["x.y"]'), 1);
eq('缺失返回 undefined', getByPath(data, 'a.nope.c'), undefined);
eq('根路径返回自身', getByPath(data, ''), data);

/* ---------- 2. 请求体归一化 ---------- */
console.log('\n[2] 请求体归一化');
eq('JSON 字符串', normalizeBody('{"a":{"b":1}}'), { a: { b: 1 } });
eq('表单字符串', normalizeBody('x=1&y=2'), { x: '1', y: '2' });
eq('纯文本', normalizeBody('hello world'), 'hello world');
eq('URLSearchParams', normalizeBody(new URLSearchParams('k=v')), { k: 'v' });
eq('对象原样', normalizeBody({ z: 1 }), { z: 1 });

/* ---------- 3. query / header ---------- */
console.log('\n[3] query / header');
eq('query 解析', queryOf('https://a.com/x?page=2&q=hi'), { page: '2', q: 'hi' });
eq('query 无问号', queryOf('https://a.com/x'), {});
eq('header 大小写不敏感', headerOf({ headers: { 'Content-Type': 'application/json' } }, 'content-type'), 'application/json');
eq('header 数组形式', headerOf({ headers: [['X-A', '1']] }, 'x-a'), '1');
eq('header 缺失', headerOf({ headers: {} }, 'x-b'), undefined);

/* ---------- 4. 操作符矩阵 ---------- */
console.log('\n[4] 操作符');
const subject = {
  url: 'https://api.example.com/order/create?from=web',
  method: 'POST',
  protocol: 'fetch',
  headers: { 'Content-Type': 'application/json', 'X-Trace': 'abc-123' },
  body: '{"a":{"b":[{"c":42}]},"n":10,"list":[1,2,3],"name":"hello world"}',
};
check('url eq', matchesFilter(f('url', 'eq', subject.url), subject));
check('url neq', matchesFilter(f('url', 'neq', 'https://other'), subject));
check('url contains', matchesFilter(f('url', 'contains', '/order/'), subject));
check('url ncontains', matchesFilter(f('url', 'ncontains', '/cart/'), subject));
check('url regex', matchesFilter(f('url', 'regex', '/order\\/create/'), subject));
check('method eq', matchesFilter(f('method', 'eq', 'POST'), subject));
check('method neq', matchesFilter(f('method', 'neq', 'GET'), subject));
check('protocol eq', matchesFilter(f('protocol', 'eq', 'fetch'), subject));
check('页面筛选的 protocol 从页面 URL 解析', matchesFilter(f('protocol', 'eq', 'https'), { url: 'https://shop.example.com/orders' }));
check('header eq', matchesFilter(f('header', 'eq', 'application/json', 'content-type'), subject));
check('header contains', matchesFilter(f('header', 'contains', 'abc', 'x-trace'), subject));
check('header regex', matchesFilter(f('header', 'regex', '/^abc-\\d+$/', 'X-Trace'), subject));
check('query eq', matchesFilter(f('query', 'eq', 'web', 'from'), subject));
check('query 缺失 neq 命中', matchesFilter(f('query', 'neq', 'x', 'nope'), subject));
check('body 路径 eq 数字', matchesFilter(f('body', 'eq', '42', 'a.b[0].c'), subject));
check('body 路径 contains', matchesFilter(f('body', 'contains', 'hello', 'name'), subject));
check('body 路径 gt', matchesFilter(f('body', 'gt', '9', 'n'), subject));
check('body 路径 lt', matchesFilter(f('body', 'lt', '11', 'n'), subject));
check('body 路径 regex', matchesFilter(f('body', 'regex', '/^hello/', 'name'), subject));
check('body 数组下标', matchesFilter(f('body', 'eq', '3', 'list[2]'), subject));
check('缺失 eq 不命中', !matchesFilter(f('body', 'eq', 'x', 'none.deep'), subject));
check('缺失 ncontains 命中', matchesFilter(f('body', 'ncontains', 'x', 'none.deep'), subject));
check('不可读正文不被 neq 或 ncontains 误判成字段不存在', !matchesFilter(f('body', 'neq', 'x', 'none'), { url: subject.url, bodyUnavailable: true }) && !matchesFilter(f('body', 'ncontains', 'x', 'none'), { url: subject.url, bodyUnavailable: true }));
check('status gt', matchesFilter(f('status', 'gt', '200'), { ...subject, status: 500 }));
check('status lt', !matchesFilter(f('status', 'lt', '200'), { ...subject, status: 500 }));
check('带 g 标记的 URL 正则重复判断不交替', matchRuleUrl({ request: '/api/item/g', matchType: 'regex' }, 'https://x.com/api/item') && matchRuleUrl({ request: '/api/item/g', matchType: 'regex' }, 'https://x.com/api/item'));
check('条件筛选的全局正则重复判断不交替', matchesFilter(f('body', 'regex', '/hello/g', 'name'), subject) && matchesFilter(f('body', 'regex', '/hello/g', 'name'), subject));
check('带 y 标记的页面正则重复判断不交替', matchPageUrl('/^https/y', 'https://x.com/a') && matchPageUrl('/^https/y', 'https://x.com/a'));
check('非法正则不命中', !matchesFilter(f('url', 'regex', '/[/'), subject));

/* ---------- 5. 组合 / 拆分 ---------- */
console.log('\n[5] 组合与拆分');
const filters = [f('method', 'eq', 'POST'), f('body', 'contains', 'hello', 'name')];
check('全部满足', matchFilters(filters, subject, 'all'));
check('任一满足', matchFilters([f('method', 'eq', 'GET'), f('body', 'contains', 'hello', 'name')], subject, 'any'));
check('任一不满足', !matchFilters([f('method', 'eq', 'GET'), f('body', 'contains', 'nope', 'name')], subject, 'any'));
check('空条件恒真', matchFilters([], subject));
const split = splitFilters([f('method', 'eq', 'POST'), f('status', 'gt', '200'), f('body', 'eq', '1')]);
eq('拆出请求侧', split.request.length, 2);
eq('拆出响应侧', split.response.length, 1);
check('非法正则检测', hasInvalidRegex([f('url', 'regex', '/[/')]));
check('合法正则检测', !hasInvalidRegex([f('url', 'regex', '/ok/')]));

/* ---------- 6. 组规则（页面 URL） ---------- */
console.log('\n[6] 组规则');
const page = 'https://shop.example.com/order/list';
check('无组规则=命中', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [] }, page));
check('页面 URL 正则命中', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], pageUrlFilter: '/order/' }, page));
check('页面 URL 正则不命中', !groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], pageUrlFilter: '/cart/' }, page));
check('组筛选命中（path 前缀）', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('path', 'starts', '/order')] }, page));
check('组筛选不命中（path 前缀）', !groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('path', 'starts', '/cart')] }, page));
check('组筛选不命中（host 不符）', !groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('host', 'eq', 'other.com')] }, page));
check('组筛选 HTTPS 协议命中页面 scheme', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('protocol', 'eq', 'https')] }, page));
check('页面未知时全部命中', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('path', 'starts', '/cart')] }, ''));
// 组匹配只认 URL 维度：老数据里的非页面字段必须被忽略，否则会把整组藏起来
check('老数据 method 字段被忽略', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('method', 'eq', 'POST')] }, page));
check('老数据 status 字段被忽略', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('status', 'eq', '500')] }, page));
check('host 包含', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('host', 'contains', 'shop')] }, page));
check('path 开头是不误伤 /my-order/', !groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('path', 'starts', '/order')] }, 'https://x.com/my-order/list'));
check('path 结尾是', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('path', 'ends', '/list')] }, page));
check('hash 不带 #', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('hash', 'eq', '/route')] }, 'https://x.com/a#/route'));
check('query 存在', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('query', 'exists', '', 'debug')] }, 'https://x.com/a?debug=1'));
check('query 不存在', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('query', 'nexists', '', 'debug')] }, 'https://x.com/a'));
check('AND 组合全满足', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('host', 'contains', 'shop'), f('path', 'starts', '/order')], filterMode: 'all' }, page));
check('AND 有一条不满足即不命中', !groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('host', 'contains', 'shop'), f('path', 'starts', '/cart')], filterMode: 'all' }, page));
check('OR 任一满足', groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], filter: [f('path', 'starts', '/cart'), f('path', 'starts', '/order')], filterMode: 'any' }, page));

/* ---------- 7. 文本类型与格式化 ---------- */
console.log('\n[7] 文本类型');
eq('mime JSON', detectTextKind('{}', 'application/json'), 'json');
eq('mime SSE', detectTextKind('event: message\ndata: 1\n\n', 'text/event-stream'), 'sse');
eq('内容 JSON', detectTextKind('{"a":1}'), 'json');
eq('内容 SSE', detectTextKind('event: message\ndata: {"a":1}\n\n'), 'sse');
eq('内容 WS', detectTextKind('< {"a":1}\n> {"b":2}\n'), 'websocket');
eq('内容 JS', detectTextKind('return { ok: true }'), 'javascript');
eq('内容文本', detectTextKind('hello world'), 'text');
eq('规则类型：binaryKey', textKindOf({ binaryKey: 'k' }), 'binary');
eq('规则类型：sse', textKindOf({ language: 'sse' }), 'sse');
eq('规则类型：ws', textKindOf({ language: 'websocket' }), 'websocket');
eq('规则类型：js', textKindOf({ language: 'javascript' }), 'javascript');
eq('规则类型：默认 text', textKindOf({ language: 'text/plain' }), 'text');
eq('JSON 美化', formatTextByKind('{"a":1}', 'json'), '{\n    "a": 1\n}');
const sseIn = 'event: message\ndata: {"n":1}\n\ndata: [DONE]';
const sseOut = formatTextByKind(sseIn, 'sse');
check('SSE 规范帧：事件间空行', sseOut.includes('event: message\ndata: {\ndata:     "n": 1\ndata: }\n\ndata: [DONE]'), sseOut);
const wsIn = '<{"a":1}\n>  {"b":2}\n';
const wsOut = formatTextByKind(wsIn, 'websocket');
eq('WS 规范帧', wsOut, '< {"a":1}\n> {"b":2}\n');
eq('纯文本不变', formatTextByKind('  x  ', 'text'), '  x  ');
const frames = parseStreamFrames('event: tick\ndata: 1\n\ndata: 2\n\n', 'sse');
eq('SSE 帧数', frames.length, 2);
eq('SSE 帧名', frames[0].label, 'tick');
const wf = parseStreamFrames('< one\n> two\n', 'websocket');
eq('WS 帧方向', wf.map((x) => x.direction), ['recv', 'send']);

/* ---------- 8. 二进制分类 ---------- */
console.log('\n[8] 二进制分类');
eq('图片', binaryKindOf('image/png'), 'image');
eq('视频', binaryKindOf('video/mp4'), 'video');
eq('音频', binaryKindOf('audio/mpeg'), 'audio');
eq('PDF', binaryKindOf('application/pdf'), 'pdf');
eq('压缩包 mime', binaryKindOf('application/zip'), 'archive');
eq('压缩包扩展名', binaryKindOf('', 'a.7z'), 'archive');
eq('未知', binaryKindOf('application/octet-stream', 'a.bin'), 'other');
eq('大小格式', formatBytes(2048), '2.0 KB');

/* ---------- 9. 侧栏开关 / URL 匹配语义 ---------- */
console.log('\n[9] 侧栏开关与 URL 匹配');
eq('收起 → 展开', nextIframeVisible(false), true);
eq('展开 → 收起', nextIframeVisible(true), false);
eq('未设置 → 展开', nextIframeVisible(undefined), true);
check('normal=包含', matchRuleUrl({ matchType: 'normal', request: '/api/' }, 'https://a.com/api/x'));
check('eq=完整相等', matchRuleUrl({ matchType: 'eq', request: 'https://a.com/api/x' }, 'https://a.com/api/x'));
check('eq 不等不命中', !matchRuleUrl({ matchType: 'eq', request: 'https://a.com/api/x' }, 'https://a.com/api/x?q=1'));
check('neq', matchRuleUrl({ matchType: 'neq', request: 'https://a.com/api/x' }, 'https://a.com/api/y'));
check('ncontains', matchRuleUrl({ matchType: 'ncontains', request: '/cart/' }, 'https://a.com/api/x'));
check('regex', matchRuleUrl({ matchType: 'regex', request: '/x$/' }, 'https://a.com/api/x'));

/* ---------- 10. 响应变体 ---------- */
console.log('\n[10] 响应变体');
const legacy = { key: 'r1', responseText: '{"a":1}', language: 'json' };
const n1 = normalizeRule(legacy);
check('老数据归一化出 1 个变体', n1.responses.length === 1, JSON.stringify(n1.responses.length));
check('老数据响应体进变体', n1.responses[0].responseText === '{"a":1}');
check('老数据语言进变体', n1.responses[0].language === 'json');
check('默认变体无条件是兜底', isFallbackVariant(n1.responses[0]));
check('归一化幂等', normalizeRule(n1).responses.length === 1);

const legacyWithFilter = {
  key: 'r2', responseText: 'x', language: 'json',
  filters: [{ id: 'f1', field: 'query', key: 'id', op: 'eq', value: '9' }],
  filterMode: 'any',
};
const n2 = normalizeRule(legacyWithFilter);
check('规则级条件不搬到变体（兜底永远无条件）', n2.responses[0].conditions.length === 0, JSON.stringify(n2.responses[0].conditions));
check('规则级 filters 留在规则上', (n2.filters ?? []).length === 1);

const v = (id, conditions, text, open = true) => ({ id, open, conditions, responseText: text, language: 'json' });
const cond = (field, key, op, value) => ({ id: 'c-' + field + key, field, key, op, value });

const variants = [
  v('a', [cond('query', 'id', 'eq', '999')], 'A'),
  v('b', [cond('query', 'amount', 'gt', '100')], 'B'),
  v('c', [], 'C'),
];
const subj = (url) => ({ url, method: 'GET', protocol: 'http' });
check('第一个满足的生效（命中 a）', pickVariant(variants, subj('https://x.com/a?id=999'))?.id === 'a');
check('第一个不满足则往下（命中 b）', pickVariant(variants, subj('https://x.com/a?amount=200'))?.id === 'b');
check('都不满足则兜底', pickVariant(variants, subj('https://x.com/a'))?.id === 'c');
check('关掉的变体跳过', pickVariant([v('a', [], 'A', false), v('c', [], 'C')], subj('https://x.com/a'))?.id === 'c');
check('全关掉返回 undefined', pickVariant([v('a', [], 'A', false)], subj('https://x.com/a')) === undefined);
check('空数组返回 undefined', pickVariant([], subj('https://x.com/a')) === undefined);
check('有条件变体判定', hasConditionalVariants(variants) === true);
check('全兜底判定', hasConditionalVariants([v('c', [], 'C')]) === false);

/* 兜底排在第一位时，条件变体曾经永远不可达（本次修复的核心 bug） */
const fallbackFirst = [v('c', [], 'C'), v('a', [cond('query', 'id', 'eq', '999')], 'A')];
check(
  '兜底在数组开头也不吞掉条件变体',
  pickVariant(fallbackFirst, subj('https://x.com/a?id=999'))?.id === 'a',
  String(pickVariant(fallbackFirst, subj('https://x.com/a?id=999'))?.id),
);
check(
  'normalize 只把已配置兜底移到最后',
  (() => {
    const n = normalizeRule({ responses: [v('c', [], 'C'), v('a', [cond('query', 'id', 'eq', '1')], 'A')] });
    return n.responses[n.responses.length - 1].id === 'c' && n.responses[0].id === 'a';
  })(),
);
check(
  '给第二条空变体加条件时保持用户行序',
  (() => {
    const rows = [v('blank-one', [], ''), v('blank-two', [], '')];
    rows[1].conditions = [cond('query', 'id', 'eq', '2')];
    const normalized = normalizeRule({ responses: rows });
    return normalized.responses.map((row) => row.id).join(',') === 'blank-one,blank-two';
  })(),
);
check(
  '移动已配置兜底时保留空行和条件行的相对顺序',
  (() => {
    const rows = [v('fallback', [], 'C'), v('blank', [], ''), v('conditional', [cond('query', 'id', 'eq', '1')], 'A')];
    const normalized = normalizeRule({ responses: rows });
    return normalized.responses.map((row) => row.id).join(',') === 'blank,conditional,fallback';
  })(),
);
check(
  'normalize 幂等（顺序已规范时不重排）',
  (() => {
    const n = normalizeRule({ responses: [v('a', [cond('query', 'id', 'eq', '1')], 'A'), v('c', [], 'C')] });
    const again = normalizeRule(n);
    return again.responses === n.responses;
  })(),
);
/*
 * 归一化不得给 conditions / responses 赋**新数组**：它在 computed（RuleItem.variants）里被调用，
 * computed 内写响应式属性 = 触发失效 = 重算 = 再写 → 主线程死循环，
 * 表现是侧栏页面永远加载不完（DOMContentLoaded 都不触发）。这条断言就是那次卡死的回归锁。
 */
check(
  'normalize 不重复赋 conditions 引用',
  (() => {
    const rule = normalizeRule({ responses: [v('a', [cond('query', 'id', 'eq', '1')], 'A'), v('c', [], 'C')] });
    const before = rule.responses.map((row) => row.conditions);
    normalizeRule(rule);
    normalizeRule(rule);
    return rule.responses.every((row, i) => row.conditions === before[i]);
  })(),
);
check(
  'normalize 清洗 status 时才换引用',
  (() => {
    const rule = normalizeRule({ responses: [v('a', [cond('status', '', 'eq', '500'), cond('query', 'id', 'eq', '1')], 'A')] });
    return rule.responses[0].conditions.length === 1 && rule.responses[0].conditions[0].field === 'query';
  })(),
);
check(
  '变体条件里的 status 被清洗（请求阶段拿不到状态码）',
  normalizeRule({ responses: [v('a', [cond('status', '', 'eq', '500')], 'A')] }).responses[0].conditions.length === 0,
);

/* 兜底必须是「无条件且有内容」：老 UI push 的空行不能把有内容的兜底顶掉 */
const legacyEmptySecond = [v('有内容', [], 'REAL'), v('空行', [], '')];
check(
  '空行不抢兜底位（存量 mock 不被加个分支就弄坏）',
  pickVariant(legacyEmptySecond, subj('https://x.com/a'))?.id === '有内容',
  String(pickVariant(legacyEmptySecond, subj('https://x.com/a'))?.id),
);
check(
  '两个无条件都有内容时取更靠后的',
  pickVariant([v('a', [], 'A'), v('b', [], 'B')], subj('https://x.com/a'))?.id === 'b',
);
check(
  '只有空行时仍然命中（只改请求 / 只改状态码的规则要靠它执行）',
  pickVariant([v('空', [], '')], subj('https://x.com/a'))?.id === '空',
);
check(
  '有内容时不会被前面的空行抢位',
  pickVariant([v('空', [], ''), v('有内容', [], 'REAL')], subj('https://x.com/a'))?.id === '有内容',
);
// 「只改状态码、响应体留空」的规则必须仍然生效：response() 阶段要求先命中一条规则
const statusOnly = { ...v('只改状态码', [], ''), statusCode: '200' };
const headersOnly = { ...v('只改响应头', [], ''), responseHeaders: 'x-test: active' };
check('只改响应头的兜底不会被后面的空行覆盖', pickVariant([headersOnly, v('空', [], '')], subj('https://x.com/a'))?.id === headersOnly.id);
check('空响应体但有状态码覆写 → 仍算有效兜底', pickVariant([statusOnly], subj('https://x.com/a'))?.id === '只改状态码');
const binaryOnly = { ...v('二进制兜底', [], ''), binaryKey: 'bin-1' };
check('空响应体但有二进制文件 → 仍算有效兜底', pickVariant([binaryOnly], subj('https://x.com/a'))?.id === '二进制兜底');
check('归一化不再给新行伪造条件', (() => {
  const rule = normalizeRule({ responses: [v('兜底', [], 'F'), v('空行', [], '')] });
  return rule.responses.every((row) => row.conditions.length === 0);
})());

const n3 = normalizeRule({ replacementStatusCode: '418', responseText: 'x', language: 'json' });
check('老数据规则级状态码搬进兜底变体', n3.responses[0].statusCode === '418', JSON.stringify(n3.responses[0].statusCode));

const n4 = normalizeRule({ headers: 'content-type: application/json', responseText: 'x', language: 'json' });
check('老数据 k:v 形式的 headers 搬成变体响应头', n4.responses[0].responseHeaders === 'content-type: application/json');
const n5 = normalizeRule({ headers: '{"x-token":"t"}', responseText: 'x', language: 'json' });
check('JSON 形式的 headers 不搬迁（是请求头）', n5.responses[0].responseHeaders === undefined);

const keys = binaryKeysOf({
  responses: [v('a', [], '', true), { ...v('b', [], '', true), binaryKey: 'bin-1' }],
  binaryKey: 'bin-legacy',
});
check('收集全部 binaryKey', keys.length === 2 && keys.includes('bin-1') && keys.includes('bin-legacy'), JSON.stringify(keys));

/* ---------- 11. 规则选择：精确命中优先 ---------- */
console.log('\n[11] 规则选择（nginx 式精确优先）');
const group = { summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [] };
const r = (key, extra = {}) => ({ rule: { key, open: true, matchType: 'normal', matchMethod: '', request: '/api/order', ...extra }, group });
const ctx = (url, method = 'GET') => ({
  pageUrl: 'https://shop.example.com/order', requestUrl: url, method,
  subject: { url, method, protocol: 'http' },
});

check(
  'eq 压过排在它前面的 contains',
  selectRule([r('宽', { request: '/api/order' }), r('窄', { request: 'https://x/api/order/detail', matchType: 'eq' })],
    ctx('https://x/api/order/detail'))?.rule.key === '窄',
);
check(
  'contains 在前时仍然命中（只有一条时顺序不变）',
  selectRule([r('宽', { request: '/api/order' })], ctx('https://x/api/order/detail'))?.rule.key === '宽',
);
check(
  '同精确度回到列表顺序（旧的 find 语义）',
  selectRule([r('先', { request: '/api/order' }), r('后', { request: '/order' })], ctx('https://x/api/order'))?.rule.key === '先',
);
check(
  'regex 压过 contains',
  selectRule([r('宽', { request: '/api' }), r('正则', { request: '/detail$/', matchType: 'regex' })],
    ctx('https://x/api/order/detail'))?.rule.key === '正则',
);
check(
  'ncontains（排除式）不会抢在 contains 前面',
  selectRule([r('排除', { request: '/health', matchType: 'ncontains' }), r('包含', { request: '/api' })],
    ctx('https://x/api/order'))?.rule.key === '包含',
);
check(
  'neq 比 ncontains 精确',
  ruleSpecificity({ matchType: 'neq' }) > ruleSpecificity({ matchType: 'ncontains' }),
);
check('没有任何规则命中返回 undefined', selectRule([r('无关', { request: '/nope' })], ctx('https://x/api/order')) === undefined);
check('变体全部关闭的精确规则不会抢走有效规则', selectRule([r('关闭变体', { request: 'https://x/api/order', matchType: 'eq', responses: [{ ...v('disabled', [], 'x'), open: false }] }), r('有效')], ctx('https://x/api/order'))?.rule.key === '有效');
check('没有匹配变体的精确规则不会抢走有效规则', selectRule([r('条件变体', { request: 'https://x/api/order?id=9', matchType: 'eq', responses: [v('conditional', [cond('query', 'id', 'eq', '100')], 'x')] }), r('有效')], ctx('https://x/api/order?id=9'))?.rule.key === '有效');
check(
  '关掉的规则不参与选择',
  selectRule([r('窄', { request: 'https://x/api/order/detail', matchType: 'eq', open: false }), r('宽')],
    ctx('https://x/api/order/detail'))?.rule.key === '宽',
);
check(
  '方法不匹配的规则不参与选择',
  selectRule([r('窄', { request: 'https://x/api/order/detail', matchType: 'eq', matchMethod: 'POST' }), r('宽')],
    ctx('https://x/api/order/detail', 'GET'))?.rule.key === '宽',
);

/* ---------- 12. any + status：判定推迟到响应阶段 ---------- */
console.log('\n[12] 规则级 status 的两段判定');
// 回归的 bug：请求侧条件与 status 条件被拆成两次独立求值，
// 「query.id=7 或 status=404」在请求 id=9 时先被请求侧判否 → 整条规则不生效，
// 响应阶段根本没机会看到那个 404。UI 里 any 和 status 都能选，等于配了个死条件。
const ANY_STATUS = [cond('query', 'id', 'eq', '7'), cond('status', '', 'eq', '404')];
const withStatus = (extra = {}) => ({ key: 's', open: true, matchType: 'normal', matchMethod: '', request: '/api/order', responseText: '{"a":1}', language: 'json', filterMode: 'any', filters: ANY_STATUS, ...extra });
const qNo = { url: 'https://x/api/order?id=9', method: 'GET', protocol: 'http' };
const qYes = { url: 'https://x/api/order?id=7', method: 'GET', protocol: 'http' };

check('any：请求侧没过 → 推迟到响应阶段', defersToStatus(withStatus(), qNo));
check('any：请求侧已过 → 不必推迟', !defersToStatus(withStatus(), qYes));
check('all：永不推迟（status 必须与请求侧同时成立）', !defersToStatus(withStatus({ filterMode: 'all' }), qNo));
check('推迟判定要存上下文：请求侧单独看仍是不满足', !requestFiltersPass(withStatus(), qNo));
check('响应阶段：status 命中就把规则救回来', filtersPassAtResponse(withStatus(), qNo, { ...qNo, status: 404 }));
check('响应阶段：status 不命中才真正判否', !filtersPassAtResponse(withStatus(), qNo, { ...qNo, status: 200 }));
check('响应阶段：请求侧已过则与 status 无关', filtersPassAtResponse(withStatus(), qYes, { ...qYes, status: 200 }));
check('all：两组都要过', !filtersPassAtResponse(withStatus({ filterMode: 'all' }), qNo, { ...qNo, status: 404 }));
check('all：两组都过才生效', filtersPassAtResponse(withStatus({ filterMode: 'all' }), qYes, { ...qYes, status: 404 }));

/* 只有「响应阶段有事可做」才值得推迟，否则抢掉别的规则却什么都不干 */
check('只替换 URL 的规则不推迟（请求阶段错过就没了）', !defersToStatus(withStatus({ responseText: '', replacementUrl: 'https://y/z' }), qNo));
check('只覆写请求头的规则不推迟', !defersToStatus(withStatus({ responseText: '', headers: '{"a":1}' }), qNo));
check('只改状态码的规则要推迟', defersToStatus(withStatus({ responseText: '', replacementStatusCode: '200' }), qNo));
check('变体里的响应体同样算（真相已不在扁平字段）', defersToStatus(withStatus({ responseText: '', responses: [v('分流', [], '{"v":1}')] }), qNo));
check('空变体压过残留的旧响应体 → 不推迟', !defersToStatus(withStatus({ responseText: '{"old":1}', responses: [v('空', [], '')] }), qNo));
check('全关掉的变体不算内容', !defersToStatus(withStatus({ responseText: '', responses: [v('关', [], '{"o":1}', false)] }), qNo));
check('流规则不推迟（mock 只能在请求阶段声明）', !defersToStatus(withStatus({ responseText: 'data: x', language: 'sse', streamKind: 'sse' }), qNo));
check('二进制规则不推迟（同步拼不回 Blob）', !defersToStatus(withStatus({ responseText: '', binaryKey: 'b1', language: 'binary' }), qNo));

/* 选择：精确度仍是主导，推迟只在同精确度时靠后 */
check('同精确度下，确定命中的规则压过待定的规则', (() => {
  const hit = selectRuleVerdict(
    [{ rule: withStatus({ key: '待定' }), group }, { rule: withStatus({ key: '确定', filters: [] }), group }],
    ctx('https://x/api/order?id=9'));
  return hit?.candidate.rule.key === '确定' && hit.deferred === false;
})());
check('推迟不改变 URL 精确度的主导地位', (() => {
  const hit = selectRuleVerdict(
    [{ rule: withStatus({ key: '窄且待定', matchType: 'regex', request: '/detail' }), group }, { rule: r('宽'), group }],
    ctx('https://x/api/order/detail?id=9'));
  return hit?.candidate.rule.key === '窄且待定' && hit.deferred === true;
})());
check('请求侧已过的规则不算推迟', (() => {
  const hit = selectRuleVerdict([{ rule: withStatus(), group }], ctx('https://x/api/order?id=7'));
  return hit?.deferred === false;
})());

/* 响应阶段重选：待定规则最终落空时，不能把别的规则一起带走 */
const deferCtx = ctx('https://x/api/order?id=9');
check('status 不符 → 待定规则在响应阶段落选', selectRuleAtResponse([{ rule: withStatus(), group }], deferCtx, { ...qNo, status: 200 }) === undefined);
check('status 相符 → 待定规则仍在响应阶段选中', selectRuleAtResponse([{ rule: withStatus(), group }], deferCtx, { ...qNo, status: 404 })?.rule.key === 's');
check('流规则不参与响应阶段的选择', !ruleMatchesAtResponse(r('流', { responseText: 'data: 1', language: 'sse', streamKind: 'sse' }), deferCtx, { ...qNo, status: 200 }));
check('普通规则在响应阶段照常命中', ruleMatchesAtResponse(r('普通'), deferCtx, { ...qNo, status: 200 }));

/* ---------- 13. 状态码解析 ---------- */
console.log('\n[13] 状态码校验');
// 引擎直接 Number(用户填的字符串) 赋给 response.status：'abc'→NaN、'1'→1、'999'→999，
// 页面拿到非法状态（fetch 抛错 / 白屏），面板却毫无迹象。现在统一走 parseStatusCode。
check('200 合法', isValidStatusCode('200'));
check('1xx 状态不可用于响应 mock', !isValidStatusCode('100') && !isValidStatusCode('101') && !isValidStatusCode('199'));
check('边界 599 合法', isValidStatusCode('599'));
check('99 非法', !isValidStatusCode('99'));
check('600 非法', !isValidStatusCode('600'));
check('1000 非法（4 位数不是状态码）', !isValidStatusCode('1000'));
check('空串非法', !isValidStatusCode(''));
check('abc 非法', !isValidStatusCode('abc'));
check('NaN 非法', !isValidStatusCode(NaN));
check('半截的 1 非法', !isValidStatusCode('1'));
check('小数非法', !isValidStatusCode('200.5'));
check('两侧空白容错', isValidStatusCode(' 404 '));
check('数字入参也支持', isValidStatusCode(204));
check('parse 取整并去空白', parseStatusCode(' 301 ') === 301, String(parseStatusCode(' 301 ')));
check('parse 非法返回 undefined（= 不改）', parseStatusCode('abc') === undefined);
check('parse 空值返回 undefined（不是 0）', parseStatusCode('') === undefined);
check('undefined 入参不抛错', parseStatusCode(undefined) === undefined && statusCodeState(undefined) === 'empty');
check('状态：没填 = empty', statusCodeState('') === 'empty');
check('状态：合法 = ok', statusCodeState('404') === 'ok');
check('状态：填了但不合法 = invalid', statusCodeState('999') === 'invalid');

console.log(failed === 0 ? '\n全部通过' : '\n' + failed + ' 项失败');
process.exit(failed === 0 ? 0 : 1);
