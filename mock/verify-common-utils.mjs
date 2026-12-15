#!/usr/bin/env node
/**
 * 共享 URL/query 语义回归。
 *
 * 直接加载 workspace TS 源码，支持定向执行，不依赖扩展构建或浏览器。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  hashQueryEntriesOf,
  parseQueryString,
  parseUrlParts,
  queryOf,
  searchEntriesOf,
} from '@ajax-tools/common-utils';

const plain = (value) => JSON.parse(JSON.stringify(value));

test('解析 #/route?foo=1 时，路由与查询严格分层', () => {
  const parts = parseUrlParts('https://example.com/app?outer=0#/route?foo=1&tag=a&tag=b');
  assert.ok(parts);
  assert.equal(parts.search, '?outer=0');
  assert.equal(parts.hashPath, '/route');
  assert.equal(parts.hashSearch, '?foo=1&tag=a&tag=b');
  assert.deepEqual(plain(queryOf(parts.href)), { outer: '0', foo: '1', tag: ['a', 'b'] });
  assert.deepEqual(plain(queryOf('https://example.com/app#/route?foo=1')), { foo: '1' });
});

test('普通 fragment 中出现的问号不会被误判为路由查询', () => {
  const parts = parseUrlParts('https://example.com/app#section?foo=1');
  assert.ok(parts);
  assert.equal(parts.hashPath, 'section?foo=1');
  assert.equal(parts.hashSearch, '');
  assert.deepEqual(parts.hashQueryEntries, []);
  assert.deepEqual(plain(queryOf(parts.href)), {});
});

test('编码问号与空 hash 都按原始结构处理', () => {
  const encoded = parseUrlParts('https://example.com/#/route?x=%3F&empty=');
  assert.ok(encoded);
  assert.equal(encoded.hashPath, '/route');
  assert.equal(encoded.hashSearch, '?x=%3F&empty=');
  assert.deepEqual(encoded.hashQueryEntries, [
    { name: 'x', value: '?' },
    { name: 'empty', value: '' },
  ]);

  const empty = parseUrlParts('https://example.com/app#');
  assert.ok(empty);
  assert.equal(empty.hashPath, '');
  assert.equal(empty.hashSearch, '');
});

test('search entries 保留顺序、重复键、空值以及表单解码结果', () => {
  const url = 'https://a.test/path?tag=one&mid=1&tag=two&q=a+b&debug=#ignored';
  assert.deepEqual(searchEntriesOf(url), [
    { name: 'tag', value: 'one' },
    { name: 'mid', value: '1' },
    { name: 'tag', value: 'two' },
    { name: 'q', value: 'a b' },
    { name: 'debug', value: '' },
  ]);
  assert.deepEqual(hashQueryEntriesOf('https://a.test/p?z=0#/route?tag=a&tag=b&plus=a+b&empty='), [
    { name: 'tag', value: 'a' },
    { name: 'tag', value: 'b' },
    { name: 'plus', value: 'a b' },
    { name: 'empty', value: '' },
  ]);
});

test('标准 query 与 hash route query 合并时 hash 顶层同名键覆盖', () => {
  const query = queryOf('https://a.test/p?foo=outer&keep=1&filter[a]=1#/route?foo=route&added=2');
  assert.deepEqual(plain(query), {
    foo: 'route',
    keep: '1',
    filter: { a: '1' },
    added: '2',
  });
  assert.equal(Object.getPrototypeOf(query), null);

  const nestedOverride = queryOf('https://a.test/p?filter[a]=outer&filter[b]=kept#/route?filter[a]=route');
  assert.deepEqual(plain(nestedOverride), { filter: { a: 'route' } });
});

test('qs 覆盖重复参数、bracket 数组、索引数组和嵌套对象', () => {
  const query = queryOf(
    'https://a.test/p?tag=a&tag=b&tags[]=x&tags[]=y&ids[0]=1&ids[1]=2&filter[user][id]=9&filter[user][name]=web',
  );
  assert.deepEqual(plain(query), {
    tag: ['a', 'b'],
    tags: ['x', 'y'],
    ids: ['1', '2'],
    filter: { user: { id: '9', name: 'web' } },
  });
});

test('parseQueryString 接受前导问号，并安全保留数据键', () => {
  const query = parseQueryString('?constructor=value&toString=text');
  assert.equal(Object.getPrototypeOf(query), null);
  assert.equal(Object.hasOwn(query, 'constructor'), true);
  assert.equal(Object.hasOwn(query, 'toString'), true);
  assert.equal(query.constructor, 'value');
  assert.equal(query.toString, 'text');

  assert.deepEqual(plain(parseQueryString('')), {});
});

test('原型污染载荷不会改写 Object.prototype', () => {
  const query = queryOf(
    'https://a.test/p?__proto__[polluted]=yes&constructor[prototype][polluted]=yes&toString[bad]=1',
  );
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.prototype.bad, undefined);
  assert.equal(Object.getPrototypeOf(query), null);
});

test('超限参数不抛异常，安全降级为浅层重复键解析', () => {
  const params = Array.from({ length: 2005 }, (_, index) => `p${index}=${index}`);
  const query = queryOf(`https://a.test/p?${params.join('&')}`);
  assert.equal(Object.getPrototypeOf(query), null);
  assert.equal(query.p0, '0');
  assert.equal(query.p2004, '2004');
});

test('相对 URL 的解析与 base 行为明确', () => {
  assert.equal(parseUrlParts('/api/orders?x=1'), null);
  const relative = parseUrlParts('/api/orders?x=1#/route?y=2', 'https://app.test/root/');
  assert.ok(relative);
  assert.equal(relative.base, 'https://app.test/api/orders');
  assert.equal(relative.hashPath, '/route');
  assert.deepEqual(plain(queryOf('/api/orders?x=1#/route?y=2')), { x: '1', y: '2' });
  assert.deepEqual(searchEntriesOf('/api/orders?tag=a&tag=b'), [
    { name: 'tag', value: 'a' },
    { name: 'tag', value: 'b' },
  ]);
});

test('非法 URL 返回明确的空结果', () => {
  assert.equal(parseUrlParts('http://['), null);
  assert.deepEqual(plain(queryOf('http://[')), {});
  assert.deepEqual(searchEntriesOf('http://['), []);
  assert.deepEqual(hashQueryEntriesOf('http://['), []);
});
