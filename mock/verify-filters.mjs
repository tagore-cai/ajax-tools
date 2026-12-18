#!/usr/bin/env node
/**
 * 筛选条件 / 文本类型 / 二进制分类 / 组规则 的逻辑回归。
 *
 * 直接 import src 下的 TS（Node 26 原生剥离类型 + mock/ts-loader.mjs 补扩展名），
 * 不依赖构建产物，跑得比浏览器用例快一个数量级。
 *
 * 用法：node --import ./mock/ts-loader.mjs mock/verify-filters.mjs
 */

import {
  parsePath,
  getByPath,
  normalizeBody,
  queryOf,
  headerOf,
  matchesFilter,
  matchFilters,
  splitFilters,
  hasInvalidRegex,
} from '@ajax-tools/rule-engine';
import { groupMatchesPage } from '@ajax-tools/rule-engine';
import { detectTextKind, formatTextByKind, parseStreamFrames, textKindOf } from '../src/utils/rules/textKind.ts';
import { defaultContentTypeOfTextKind, withContentTypeHeader } from '../src/utils/rules/textKind.ts';
import { binaryKindOf, formatBytes } from '../src/utils/rules/binaryKind.ts';
import { nextIframeVisible } from '../src/utils/ui/sidePanel.ts';
import { normalizeRule, binaryKeysOf } from '@ajax-tools/rule-engine';
import { parentFilters, parentMatches, pickStaticMock, pickTransform, selectParent } from '@ajax-tools/rule-engine';
import { matchRuleUrl, matchPageUrl } from '@ajax-tools/rule-engine';
import { isValidStatusCode, parseStatusCode, statusCodeState } from '@ajax-tools/rule-engine';

let failed = 0;
function check(label, ok, detail = '') {
  if (!ok) {
    failed += 1;
  }
  console.log((ok ? '✔' : '✘') + ' ' + label + (detail ? '：' + detail : ''));
}
const eq = (label, actual, expected) =>
  check(
    label,
    JSON.stringify(actual) === JSON.stringify(expected),
    JSON.stringify(actual) + ' ≠ ' + JSON.stringify(expected),
  );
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
const ownData = Object.create({ inherited: 'leak' });
ownData.own = 'ok';
eq('按路径读取 own 属性', getByPath(ownData, 'own'), 'ok');
eq('按路径不读原型链属性', getByPath(ownData, 'inherited'), undefined);
eq('空对象不读 constructor', getByPath({}, 'constructor'), undefined);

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
eq('query 重复裸键保留数组', queryOf('https://a.com/x?tag=alpha&tag=beta'), { tag: ['alpha', 'beta'] });
eq('query 方括号数组', queryOf('https://a.com/x?tag[]=red&tag[]=blue'), { tag: ['red', 'blue'] });
eq('query 数字下标数组', queryOf('https://a.com/x?ids[0]=7&ids[1]=8'), { ids: ['7', '8'] });
eq('query 嵌套对象', queryOf('https://a.com/x?filter[user][id]=42&filter[user][name]=Ada'), {
  filter: { user: { id: '42', name: 'Ada' } },
});
eq('hash route query', queryOf('https://a.com/x#/route?foo=1&tag=a&tag=b'), {
  foo: '1',
  tag: ['a', 'b'],
});
eq(
  '普通 query 与 hash query 合并且 hash 同名覆盖',
  queryOf('https://a.com/x?foo=old&keep=yes#/route?foo=new&extra=1'),
  {
    foo: 'new',
    keep: 'yes',
    extra: '1',
  },
);
eq('非路由 fragment 不拆 query', queryOf('https://a.com/x#section?foo=1'), {});
eq('相对 URL 仍可解析 query', queryOf('/api/items?page=2'), { page: '2' });
const dangerous = queryOf('https://a.com/x?__proto__[polluted]=yes&constructor[prototype][polluted]=yes');
check('query 解析结果使用 null prototype', Object.getPrototypeOf(dangerous) === null);
check('query 解析不污染 Object.prototype', {}.polluted === undefined);
eq('query 中普通 constructor 键仍可读取', queryOf('https://a.com/x?constructor=literal').constructor, 'literal');
eq(
  'header 大小写不敏感',
  headerOf({ headers: { 'Content-Type': 'application/json' } }, 'content-type'),
  'application/json',
);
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
check(
  '页面筛选的 protocol 从页面 URL 解析',
  matchesFilter(f('protocol', 'eq', 'https'), { url: 'https://shop.example.com/orders' }),
);
check('header eq', matchesFilter(f('header', 'eq', 'application/json', 'content-type'), subject));
check('header contains', matchesFilter(f('header', 'contains', 'abc', 'x-trace'), subject));
check('header regex', matchesFilter(f('header', 'regex', '/^abc-\\d+$/', 'X-Trace'), subject));
check('query eq', matchesFilter(f('query', 'eq', 'web', 'from'), subject));
check('query 缺失 neq 命中', matchesFilter(f('query', 'neq', 'x', 'nope'), subject));
const multi = {
  url: 'https://api.example.com/items?tag=alpha&tag=beta&amount=5&amount=15&filter[user][id]=42',
};
check('query 数组 eq 任一命中', matchesFilter(f('query', 'eq', 'beta', 'tag'), multi));
check('query 数组 eq 无值命中', !matchesFilter(f('query', 'eq', 'gamma', 'tag'), multi));
check('query 数组 neq 有值相等不命中', !matchesFilter(f('query', 'neq', 'alpha', 'tag'), multi));
check('query 数组 neq 全部不等才命中', matchesFilter(f('query', 'neq', 'gamma', 'tag'), multi));
check('query 数组 contains 任一命中', matchesFilter(f('query', 'contains', 'et', 'tag'), multi));
check('query 数组 ncontains 有值包含不命中', !matchesFilter(f('query', 'ncontains', 'et', 'tag'), multi));
check('query 数组 ncontains 全部不包含才命中', matchesFilter(f('query', 'ncontains', 'zeta', 'tag'), multi));
check('query 数组 gt 任一满足', matchesFilter(f('query', 'gt', '10', 'amount'), multi));
check('query 数组 lt 任一满足', matchesFilter(f('query', 'lt', '10', 'amount'), multi));
check('query 数组 regex 任一命中', matchesFilter(f('query', 'regex', '/^be/', 'tag'), multi));
check('query 嵌套 bracket 路径', matchesFilter(f('query', 'eq', '42', 'filter[user][id]'), multi));
check('query 嵌套点路径', matchesFilter(f('query', 'eq', '42', 'filter.user.id'), multi));
check(
  'hash route 路径与 query 分离',
  matchesFilter(f('hash', 'eq', '/route'), { url: 'https://a.com/x#/route?foo=1' }) &&
    !matchesFilter(f('hash', 'contains', 'foo=1'), { url: 'https://a.com/x#/route?foo=1' }) &&
    matchesFilter(f('query', 'eq', '1', 'foo'), { url: 'https://a.com/x#/route?foo=1' }),
);
check(
  '普通 fragment 完整保留',
  matchesFilter(f('hash', 'eq', 'section?foo=1'), { url: 'https://a.com/x#section?foo=1' }),
);
check(
  '普通 query 与 hash query 同名时 hash 优先',
  matchesFilter(f('query', 'eq', 'route', 'source'), {
    url: 'https://a.com/x?source=outer#/route?source=route',
  }) &&
    !matchesFilter(f('query', 'eq', 'outer', 'source'), {
      url: 'https://a.com/x?source=outer#/route?source=route',
    }),
);
check(
  '空 query 参数也算存在',
  matchesFilter(f('query', 'exists', '', 'debug'), { url: 'https://a.com/x#/route?debug=' }),
);
check('body 路径 eq 数字', matchesFilter(f('body', 'eq', '42', 'a.b[0].c'), subject));
check('body 路径 contains', matchesFilter(f('body', 'contains', 'hello', 'name'), subject));
check('body 路径 gt', matchesFilter(f('body', 'gt', '9', 'n'), subject));
check('body 路径 lt', matchesFilter(f('body', 'lt', '11', 'n'), subject));
check('body 路径 regex', matchesFilter(f('body', 'regex', '/^hello/', 'name'), subject));
check('body 数组下标', matchesFilter(f('body', 'eq', '3', 'list[2]'), subject));
check('缺失 eq 不命中', !matchesFilter(f('body', 'eq', 'x', 'none.deep'), subject));
check('缺失 ncontains 命中', matchesFilter(f('body', 'ncontains', 'x', 'none.deep'), subject));
check(
  '不可读正文不被 neq 或 ncontains 误判成字段不存在',
  !matchesFilter(f('body', 'neq', 'x', 'none'), { url: subject.url, bodyUnavailable: true }) &&
    !matchesFilter(f('body', 'ncontains', 'x', 'none'), { url: subject.url, bodyUnavailable: true }),
);
check('status gt', matchesFilter(f('status', 'gt', '200'), { ...subject, status: 500 }));
check('status lt', !matchesFilter(f('status', 'lt', '200'), { ...subject, status: 500 }));
check(
  '带 g 标记的 URL 正则重复判断不交替',
  matchRuleUrl({ request: '/api/item/g', matchType: 'regex' }, 'https://x.com/api/item') &&
    matchRuleUrl({ request: '/api/item/g', matchType: 'regex' }, 'https://x.com/api/item'),
);
check(
  '条件筛选的全局正则重复判断不交替',
  matchesFilter(f('body', 'regex', '/hello/g', 'name'), subject) &&
    matchesFilter(f('body', 'regex', '/hello/g', 'name'), subject),
);
check(
  '带 y 标记的页面正则重复判断不交替',
  matchPageUrl('/^https/y', 'https://x.com/a') && matchPageUrl('/^https/y', 'https://x.com/a'),
);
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
check(
  '无组规则=命中',
  groupMatchesPage({ summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [] }, page),
);
check(
  '页面 URL 正则命中',
  groupMatchesPage(
    { summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], pageUrlFilter: '/order/' },
    page,
  ),
);
check(
  '页面 URL 正则不命中',
  !groupMatchesPage(
    { summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [], pageUrlFilter: '/cart/' },
    page,
  ),
);
check(
  '组筛选命中（path 前缀）',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('path', 'starts', '/order')],
    },
    page,
  ),
);
check(
  '组筛选不命中（path 前缀）',
  !groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('path', 'starts', '/cart')],
    },
    page,
  ),
);
check(
  '组筛选不命中（host 不符）',
  !groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('host', 'eq', 'other.com')],
    },
    page,
  ),
);
check(
  '组筛选 HTTPS 协议命中页面 scheme',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('protocol', 'eq', 'https')],
    },
    page,
  ),
);
check(
  '页面未知时全部命中',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('path', 'starts', '/cart')],
    },
    '',
  ),
);
// 组匹配只认 URL 维度：老数据里的非页面字段必须被忽略，否则会把整组藏起来
check(
  '老数据 method 字段被忽略',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('method', 'eq', 'POST')],
    },
    page,
  ),
);
check(
  '老数据 status 字段被忽略',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('status', 'eq', '500')],
    },
    page,
  ),
);
check(
  'host 包含',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('host', 'contains', 'shop')],
    },
    page,
  ),
);
check(
  'path 开头是不误伤 /my-order/',
  !groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('path', 'starts', '/order')],
    },
    'https://x.com/my-order/list',
  ),
);
check(
  'path 结尾是',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('path', 'ends', '/list')],
    },
    page,
  ),
);
check(
  'hash 不带 #',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('hash', 'eq', '/route')],
    },
    'https://x.com/a#/route',
  ),
);
check(
  'query 存在',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('query', 'exists', '', 'debug')],
    },
    'https://x.com/a?debug=1',
  ),
);
check(
  'query 不存在',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('query', 'nexists', '', 'debug')],
    },
    'https://x.com/a',
  ),
);
check(
  'AND 组合全满足',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('host', 'contains', 'shop'), f('path', 'starts', '/order')],
      filterMode: 'all',
    },
    page,
  ),
);
check(
  'AND 有一条不满足即不命中',
  !groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('host', 'contains', 'shop'), f('path', 'starts', '/cart')],
      filterMode: 'all',
    },
    page,
  ),
);
check(
  'OR 任一满足',
  groupMatchesPage(
    {
      summaryText: 'g',
      collapseActiveKeys: [],
      headerClass: '',
      interfaceList: [],
      filter: [f('path', 'starts', '/cart'), f('path', 'starts', '/order')],
      filterMode: 'any',
    },
    page,
  ),
);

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
eq('默认 content-type：JSON', defaultContentTypeOfTextKind('json'), 'application/json');
eq('默认 content-type：SSE（不带 charset）', defaultContentTypeOfTextKind('sse'), 'text/event-stream');
eq('默认 content-type：TXT', defaultContentTypeOfTextKind('text'), 'text/plain');
eq('默认 content-type：HTML', defaultContentTypeOfTextKind('html'), 'text/html');
eq('默认 content-type：XML', defaultContentTypeOfTextKind('xml'), 'application/xml');
eq('默认 content-type：CSS', defaultContentTypeOfTextKind('css'), 'text/css');
eq('默认 content-type：MD', defaultContentTypeOfTextKind('markdown'), 'text/markdown');
eq('默认 content-type：BIN', defaultContentTypeOfTextKind('binary'), 'application/octet-stream');
eq('默认 content-type：WS 移除', defaultContentTypeOfTextKind('websocket'), '');
eq('默认 content-type：JS 不改', defaultContentTypeOfTextKind('javascript'), undefined);
eq('切类型：空头补 content-type', withContentTypeHeader('', 'application/json'), 'content-type: application/json');
eq(
  '切类型：覆盖旧 content-type 且保留其它头',
  withContentTypeHeader('Content-Type: application/json\ncache-control: no-store', 'text/event-stream'),
  'Content-Type: text/event-stream\ncache-control: no-store',
);
eq(
  '切类型：没有 content-type 时追加',
  withContentTypeHeader('cache-control: no-store', 'text/html'),
  'cache-control: no-store\ncontent-type: text/html',
);
eq(
  '切类型：WS 移除 content-type、保留其它头',
  withContentTypeHeader('content-type: text/event-stream\nx-a: 1', ''),
  'x-a: 1',
);
eq('切类型：WS 无头时保持空串', withContentTypeHeader('', ''), '');
eq('JSON 美化', formatTextByKind('{"a":1}', 'json'), '{\n    "a": 1\n}');
const sseIn = 'event: message\ndata: {"n":1}\n\ndata: [DONE]';
const sseOut = formatTextByKind(sseIn, 'sse');
check(
  'SSE 规范帧：事件间空行',
  sseOut.includes('event: message\ndata: {\ndata:     "n": 1\ndata: }\n\ndata: [DONE]'),
  sseOut,
);
const wsIn = '<{"a":1}\n>  {"b":2}\n';
const wsOut = formatTextByKind(wsIn, 'websocket');
eq('WS 规范帧', wsOut, '< {"a":1}\n> {"b":2}\n');
eq('纯文本不变', formatTextByKind('  x  ', 'text'), '  x  ');
const frames = parseStreamFrames('event: tick\ndata: 1\n\ndata: 2\n\n', 'sse');
eq('SSE 帧数', frames.length, 2);
eq('SSE 帧名', frames[0].label, 'tick');
const wf = parseStreamFrames('< one\n> two\n', 'websocket');
eq(
  'WS 帧方向',
  wf.map((x) => x.direction),
  ['recv', 'send'],
);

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

/* ---------- 10. 响应方案 ---------- */
console.log('\n[10] 响应方案');
// 新模型不再为规则自动生成兜底方案：旧扁平字段不再被读成方案，没有 responses 就是「响应区没有方案」
const legacy = { key: 'r1', responseText: '{"a":1}', language: 'json' };
const n1 = normalizeRule(legacy);
check('旧扁平字段不再被读成方案', n1.responses.length === 0, JSON.stringify(n1.responses.length));
check('归一化幂等（同一个数组引用）', normalizeRule(n1).responses === n1.responses);

const v = (id, conditions, text, open = true) => ({
  id,
  open,
  conditions,
  responseText: text,
  language: 'json',
  executionMode: 'mock',
});
const js = (id, conditions = []) => ({
  ...v(id, conditions, 'return 1'),
  language: 'javascript',
  executionMode: 'transform',
});
const cond = (field, key, op, value) => ({ id: 'c-' + field + key, field, key, op, value });
const withResponses = (responses, extra = {}) => ({
  key: 'r',
  open: true,
  matchType: 'normal',
  matchMethod: '',
  request: '/api/order',
  lanes: { request: { enabled: true, schemes: [] }, response: { enabled: true } },
  responses,
  ...extra,
});
const subj = (url) => ({ url, method: 'GET', protocol: 'http' });

const variants = [
  v('a', [cond('query', 'id', 'eq', '999')], 'A'),
  v('b', [cond('query', 'amount', 'gt', '100')], 'B'),
  v('c', [], 'C'),
];
check(
  '第一个满足的生效（命中 a）',
  pickStaticMock(withResponses(variants), subj('https://x.com/a?id=999'))?.id === 'a',
);
check(
  '第一个不满足则往下（命中 b）',
  pickStaticMock(withResponses(variants), subj('https://x.com/a?amount=200'))?.id === 'b',
);
check('都不满足则到无条件方案', pickStaticMock(withResponses(variants), subj('https://x.com/a'))?.id === 'c');
check(
  '关掉的方案跳过',
  pickStaticMock(withResponses([v('a', [], 'A', false), v('c', [], 'C')]), subj('https://x.com/a'))?.id === 'c',
);
check(
  '全关掉返回 undefined',
  pickStaticMock(withResponses([v('a', [], 'A', false)]), subj('https://x.com/a')) === undefined,
);
check('空数组返回 undefined', pickStaticMock(withResponses([]), subj('https://x.com/a')) === undefined);

/*
 * 顺序就是优先级，新模型不再重排、不再挑「兜底」：
 * 无条件方案排在前面就会接住所有请求（旧引擎会把它挪到最后，那次修复的 bug 在新模型里不复存在）。
 */
const unconditionalFirst = [v('c', [], 'C'), v('a', [cond('query', 'id', 'eq', '999')], 'A')];
check(
  '无条件方案在前就接住全部（顺序即优先级，不重排）',
  pickStaticMock(withResponses(unconditionalFirst), subj('https://x.com/a?id=999'))?.id === 'c',
);
check(
  '两个无条件都有内容时取更靠前的',
  pickStaticMock(withResponses([v('a', [], 'A'), v('b', [], 'B')]), subj('https://x.com/a'))?.id === 'a',
);
check(
  '有内容时不会被前面的空行占位',
  pickStaticMock(withResponses([v('空', [], ''), v('有内容', [], 'REAL')]), subj('https://x.com/a'))?.id === '有内容',
);
check(
  '只有空行时不算配置（不参与匹配）',
  pickStaticMock(withResponses([v('空', [], '')]), subj('https://x.com/a')) === undefined,
);
// 「只改状态码、响应体留空」「只改响应头」「二进制文件」都必须仍然生效
const statusOnly = { ...v('只改状态码', [], ''), statusCode: '200' };
const headersOnly = { ...v('只改响应头', [], ''), responseHeaders: 'x-test: active' };
const binaryOnly = { ...v('二进制', [], ''), binaryKey: 'bin-1' };
const explicitEmpty = { ...v('明确空响应', [], ''), bodyMode: 'replace' };
for (const [label, variant] of [
  ['空响应体但有状态码覆写', statusOnly],
  ['空响应体但只改响应头', headersOnly],
  ['空响应体但有二进制文件', binaryOnly],
  ['replace + 空正文 = 明确返回空响应', explicitEmpty],
]) {
  check(label + ' → 仍算已配置', pickStaticMock(withResponses([variant]), subj('https://x.com/a'))?.id === variant.id);
}

check('JS 方案不进静态 Mock 的选择', pickStaticMock(withResponses([js('t')]), subj('https://x.com/a')) === undefined);
check('JS 方案由转换阶段选出', pickTransform(withResponses([js('t')]), subj('https://x.com/a'), 200)?.id === 't');
check(
  '未写 executionMode 时按语言推导（JavaScript = 转换）',
  pickTransform(withResponses([{ ...js('t'), executionMode: undefined }]), subj('https://x.com/a'), 200)?.id === 't',
);

/*
 * 归一化不得给 conditions / responses 赋**新数组**：它在 computed 里被调用，
 * computed 内写响应性属性 = 触发失效 = 重算 = 再写 → 主线程死循环（侧栏永远加载不完）。这条断言是那次卡死的回归锁。
 */
check(
  'normalize 不重复赋 conditions 引用',
  (() => {
    const rule = normalizeRule(withResponses([v('a', [cond('query', 'id', 'eq', '1')], 'A'), v('c', [], 'C')]));
    const before = rule.responses.map((row) => row.conditions);
    normalizeRule(rule);
    normalizeRule(rule);
    return rule.responses.every((row, i) => row.conditions === before[i]);
  })(),
);
check(
  'normalize 给缺 conditions 的方案补空数组',
  normalizeRule(withResponses([{ id: 'x', open: true, responseText: 'a', language: 'json' }])).responses[0].conditions
    .length === 0,
);

const keys = binaryKeysOf({
  responses: [v('a', [], ''), { ...v('b', [], ''), binaryKey: 'bin-1' }],
  binaryKey: 'bin-legacy',
});
check(
  '收集全部 binaryKey（方案上的 + 规则级残留的，删 IDB 记录前不能漏）',
  keys.length === 2 && keys.includes('bin-1') && keys.includes('bin-legacy'),
  JSON.stringify(keys),
);

/* ---------- 11. 规则选择：全局顺序 first-match ---------- */
console.log('\n[11] 规则选择（全局顺序 first-match）');
const group = { summaryText: 'g', collapseActiveKeys: [], headerClass: '', interfaceList: [] };
const r = (key, extra = {}) => ({ rule: withResponses([v(key, [], 'x')], { key, ...extra }), group });
const ctx = (url, method = 'GET') => ({
  pageUrl: 'https://shop.example.com/order',
  requestUrl: url,
  method,
  subject: { url, method, protocol: 'http' },
});

check(
  '排在前面的规则胜出（eq 不再压过 contains）',
  selectParent(
    [r('宽', { request: '/api/order' }), r('窄', { request: 'https://x/api/order/detail', matchType: 'eq' })],
    ctx('https://x/api/order/detail'),
  )?.rule.key === '宽',
);
check(
  '只有一条时顺序不变',
  selectParent([r('宽', { request: '/api/order' })], ctx('https://x/api/order/detail'))?.rule.key === '宽',
);
check(
  '前面都不命中时往后找',
  selectParent([r('无关', { request: '/nope' }), r('后', { request: '/order' })], ctx('https://x/api/order'))?.rule
    .key === '后',
);
check(
  '没有任何规则命中返回 undefined',
  selectParent([r('无关', { request: '/nope' })], ctx('https://x/api/order')) === undefined,
);
check(
  '方案全部关闭的规则不会抢走有效规则',
  selectParent(
    [r('关闭方案', { responses: [{ ...v('disabled', [], 'x'), open: false }] }), r('有效')],
    ctx('https://x/api/order'),
  )?.rule.key === '有效',
);
check(
  '方案全空的规则（占位行）不会抢走有效规则',
  selectParent([r('占位', { responses: [v('blank', [], '')] }), r('有效')], ctx('https://x/api/order'))?.rule.key ===
    '有效',
);
check(
  '响应分区关闭且没有请求方案的规则不会抢走有效规则',
  selectParent(
    [r('关响应', { lanes: { request: { enabled: true, schemes: [] }, response: { enabled: false } } }), r('有效')],
    ctx('https://x/api/order'),
  )?.rule.key === '有效',
);
check(
  '规则级条件不满足的规则不会抢走有效规则',
  selectParent(
    [r('条件', { filters: [cond('query', 'id', 'eq', '100')], filterMode: 'all' }), r('有效')],
    ctx('https://x/api/order?id=9'),
  )?.rule.key === '有效',
);
// 规则选中后，三个执行点都只在它里面找：方案条件不满足就原样通过，不回退到后面的规则
const conditionalOnly = r('条件方案', { responses: [v('conditional', [cond('query', 'id', 'eq', '100')], 'x')] });
check(
  '规则选中后方案没命中：不回退到后面的规则',
  selectParent([conditionalOnly, r('有效')], ctx('https://x/api/order?id=9'))?.rule.key === '条件方案',
);
check(
  '没命中方案时静态 Mock 为空（真实请求透传）',
  pickStaticMock(conditionalOnly.rule, ctx('https://x/api/order?id=9').subject) === undefined,
);
check(
  '关掉的规则不参与选择',
  selectParent(
    [r('窄', { request: 'https://x/api/order/detail', matchType: 'eq', open: false }), r('宽')],
    ctx('https://x/api/order/detail'),
  )?.rule.key === '宽',
);
check(
  '方法不匹配的规则不参与选择',
  selectParent(
    [r('窄', { request: 'https://x/api/order/detail', matchType: 'eq', matchMethod: 'POST' }), r('宽')],
    ctx('https://x/api/order/detail', 'GET'),
  )?.rule.key === '宽',
);
check(
  '没有 lanes 的旧结构规则不参与选择',
  selectParent(
    [
      {
        rule: {
          key: '旧',
          open: true,
          matchType: 'normal',
          matchMethod: '',
          request: '/api/order',
          responseText: 'x',
          language: 'json',
        },
        group,
      },
      r('新'),
    ],
    ctx('https://x/api/order'),
  )?.rule.key === '新',
);

/* ---------- 12. status 条件 ---------- */
console.log('\n[12] status 条件');
// 父规则在发请求前就定下来，只用发送前可知的字段：status 行在父级没有意义，读取时忽略，
// 也不再像旧引擎那样把判定推迟到响应阶段（那会让一条规则抢走别的规则却什么都不做）。
const ANY_STATUS = [cond('query', 'id', 'eq', '7'), cond('status', '', 'eq', '404')];
const withStatus = (extra = {}) => r('s', { filterMode: 'any', filters: ANY_STATUS, ...extra });
const qNo = { url: 'https://x/api/order?id=9', method: 'GET', protocol: 'http' };

eq(
  '父规则条件里的 status 行读取时丢弃',
  parentFilters(withStatus().rule).map((row) => row.field),
  ['query'],
);
check(
  'any + status：请求侧没过 → 父规则不匹配（不推迟到响应阶段）',
  !parentMatches(withStatus(), ctx('https://x/api/order?id=9')),
);
check('any + status：请求侧已过 → 命中', parentMatches(withStatus(), ctx('https://x/api/order?id=7')));
check(
  'all + status：同样只看请求侧',
  parentMatches(withStatus({ filterMode: 'all' }), ctx('https://x/api/order?id=7')) &&
    !parentMatches(withStatus({ filterMode: 'all' }), ctx('https://x/api/order?id=9')),
);

// status 只在 JS 转换方案里有意义：那时真实响应已经回来
const byStatus = withResponses([js('t', [cond('status', '', 'eq', '404')])]);
check('JS 转换：status 命中才选中', pickTransform(byStatus, qNo, 404)?.id === 't');
check('JS 转换：status 不命中不选中', pickTransform(byStatus, qNo, 200) === undefined);
check('status 未知（响应异常）时不选中带 status 条件的方案', pickTransform(byStatus, qNo, undefined) === undefined);
check(
  '静态 Mock 不认 status 条件（发请求前拿不到）',
  pickStaticMock(withResponses([v('m', [cond('status', '', 'eq', '404')], 'M')]), qNo)?.id === 'm',
);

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
