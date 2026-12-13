import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultInterface } from '@ajax-tools/rule-engine';
import { planResponseAddition, verifyConditions, conditionSignature } from '../src/utils/rules/responsePlan.ts';
import { snapshotCapturedExchange } from '../src/utils/capture/capturedExchange.ts';
import { capturedRuleDraft } from '../src/utils/rules/capturedRuleDraft.ts';

const filter = (value, op = 'eq', key = 'id') => ({ id: crypto.randomUUID(), field: 'query', op, key, value });
const variant = (id, text, conditions = []) => ({
  id,
  open: true,
  conditions,
  conditionMode: 'all',
  responseText: text,
  language: 'json',
});
const group = { id: 'group', summaryText: 'group', headerClass: '', collapseActiveKeys: [], interfaceList: [] };
const rule = () => ({
  ...defaultInterface(),
  key: 'rule',
  request: '/orders',
  responses: [variant('eight', 'original', [filter('8')]), variant('default', 'fallback')],
});
const input = (draft, extra = {}) => ({ group, rule: rule(), draft, acknowledgeUnknown: true, ...extra });

test('path and host variant conditions use the same fields as the engine', async () => {
  const sample = await snapshot();
  const conditions = [
    { id: 'path', field: 'path', op: 'eq', value: '/orders' },
    { id: 'host', field: 'host', op: 'eq', value: 'api.test' },
  ];
  const result = planResponseAddition(
    input(variant('path-host', 'new', conditions), { rule: { ...rule(), responses: [] }, snapshot: sample }),
  );
  assert.equal(result.action, 'added');
  assert.deepEqual(result.issues, []);
});

async function snapshot(url = 'https://api.test/orders?id=9') {
  return snapshotCapturedExchange({
    request: { url, method: 'GET', headers: [], queryString: [] },
    response: { status: 200, headers: [] },
    cachedContent: 'new',
    requestBodyAvailability: 'unavailable',
    requestHeadersKnown: false,
  });
}

test('same conditions and response are skipped without changing original', () => {
  const source = rule();
  const before = JSON.stringify(source);
  const result = planResponseAddition(input(variant('copy', 'original', [filter('8')]), { rule: source }));
  assert.equal(result.action, 'duplicate');
  assert.equal(result.variantId, 'eight');
  assert.equal(JSON.stringify(source), before);
});

test('same conditions with different content needs explicit update or disabled alternative', () => {
  const draft = variant('copy', 'different', [filter('8')]);
  assert.deepEqual(planResponseAddition(input(draft)).issues, ['same-conditions']);
  const updated = planResponseAddition(input(draft, { resolution: 'update' }));
  assert.equal(updated.action, 'updated');
  assert.equal(updated.rule.responses[0].id, 'eight');
  assert.equal(updated.rule.responses[0].responseText, 'different');
  const disabled = planResponseAddition(input(draft, { resolution: 'disabled' }));
  assert.equal(disabled.action, 'added');
  assert.equal(disabled.rule.responses.find((item) => item.id === 'copy').open, false);
});

test('duplicate same-condition responses require an explicit update target', () => {
  const source = rule();
  source.responses = [
    { ...variant('first', 'old one', [filter('8')]), name: 'Variant one' },
    { ...variant('second', 'old two', [filter('8')]), name: 'Variant two' },
  ];
  const draft = variant('capture', 'new body', [filter('8')]);
  assert.deepEqual(planResponseAddition(input(draft, { rule: source, resolution: 'update' })).issues, [
    'missing-target',
  ]);
  const result = planResponseAddition(input(draft, { rule: source, resolution: 'update', updateVariantId: 'second' }));
  assert.equal(result.action, 'updated');
  assert.equal(result.variantId, 'second');
  assert.equal(result.rule.responses[0].responseText, 'old one');
  assert.equal(result.rule.responses[1].responseText, 'new body');
});

test('updating captured content preserves the existing variant name, conditions and enabled state', () => {
  const source = rule();
  source.responses = [
    {
      ...variant('keep-settings', 'old'),
      name: 'User response name',
      open: false,
      statusCode: '202',
      responseHeaders: 'x-old: yes',
      conditions: [filter('8')],
    },
  ];
  const draft = {
    ...variant('captured', 'new', [filter('8')]),
    name: '',
    open: true,
    statusCode: '200',
    responseHeaders: 'content-type: application/json',
  };
  const result = planResponseAddition(input(draft, { rule: source, resolution: 'update' }));
  assert.equal(result.action, 'updated');
  assert.deepEqual(
    Object.fromEntries(
      ['id', 'name', 'open', 'statusCode', 'responseHeaders'].map((key) => [key, result.rule.responses[0][key]]),
    ),
    {
      id: 'keep-settings',
      name: 'User response name',
      open: false,
      statusCode: '200',
      responseHeaders: 'content-type: application/json',
    },
  );
  assert.equal(result.rule.responses[0].conditions[0].value, '8');
});

test('same conditions in static mock and transform stages do not count as the same conflict', () => {
  const source = rule();
  source.responses = [{ ...variant('transform', 'return args.originalResponse;'), language: 'javascript' }];
  const draft = { ...variant('mock', 'static mock'), conditions: [] };
  const result = planResponseAddition(input(draft, { rule: source }));
  assert.equal(result.action, 'added');
  assert.deepEqual(result.issues, []);
  assert.deepEqual(
    result.rule.responses.map((item) => item.id),
    ['transform', 'mock'],
  );
});

test('unconditional response next to an existing unconditional scheme needs an explicit choice', () => {
  const draft = variant('copy', 'different');
  assert.deepEqual(planResponseAddition(input(draft)).issues, ['same-conditions']);
  // 明确更新：替换已有的无条件方案（两条无条件方案按顺序只有前一条会生效，不能悄悄并存）
  const updated = planResponseAddition(input(draft, { resolution: 'update' }));
  assert.equal(updated.action, 'updated');
  assert.deepEqual(
    updated.rule.responses.map((item) => [item.id, item.responseText]),
    [
      ['eight', 'original'],
      ['default', 'different'],
    ],
  );
  // 停用追加：原有响应保持不动，新方案停在末尾
  const alternative = planResponseAddition(input(draft, { resolution: 'disabled' }));
  assert.equal(alternative.action, 'added');
  assert.deepEqual(
    alternative.rule.responses.map((item) => [item.id, item.open, item.responseText]),
    [
      ['eight', true, 'original'],
      ['default', true, 'fallback'],
      ['copy', false, 'different'],
    ],
  );
});

test('new variant is appended at the end without reordering; an earlier unconditional scheme shadows it', async () => {
  const sample = await snapshot();
  const result = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { snapshot: sample }));
  assert.equal(result.action, 'unresolved');
  assert.deepEqual(
    result.rule.responses.map((item) => item.id),
    ['eight', 'default', 'nine'],
  );
  assert.deepEqual(result.issues, ['shadowed-sample']);
  // 父规则里没有会接住这条样本的方案时，新方案按顺序命中
  const scoped = { ...rule(), responses: [variant('eight', 'original', [filter('8')])] };
  const added = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { rule: scoped, snapshot: sample }));
  assert.equal(added.action, 'added');
  assert.deepEqual(
    added.rule.responses.map((item) => item.id),
    ['eight', 'nine'],
  );
});

test('earlier overlapping condition is detected using actual variant picker', async () => {
  const target = rule();
  target.responses[0].conditions = [filter('1', 'gt')];
  const result = planResponseAddition(
    input(variant('nine', 'new', [filter('9')]), { rule: target, snapshot: await snapshot() }),
  );
  assert.deepEqual(result.issues, ['shadowed-sample']);
});

test('parent rejection cannot be bypassed by accepting unknown, but disabled alternative can be saved', async () => {
  const target = rule();
  target.filters = [filter('8')];
  const sample = await snapshot();
  const result = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { rule: target, snapshot: sample }));
  assert.deepEqual(result.issues, ['parent-rejects']);
  const disabled = planResponseAddition(
    input(variant('nine', 'new', [filter('9')]), { rule: target, snapshot: sample, resolution: 'disabled' }),
  );
  assert.equal(disabled.action, 'added');
});

test('unknown header/body/status are evaluated conservatively with all and any', async () => {
  const sample = await snapshot();
  const missing = { ...filter('test'), field: 'body' };
  const passing = filter('9');
  assert.equal(verifyConditions([missing], 'all', sample), 'unknown');
  assert.equal(verifyConditions([missing, passing], 'all', sample), 'unknown');
  assert.equal(verifyConditions([missing, passing], 'any', sample), 'pass');
  assert.equal(verifyConditions([missing, filter('8')], 'all', sample), 'reject');
  assert.equal(verifyConditions([{ ...filter('404'), field: 'status' }], 'all', sample), 'unknown');
});

test('missing sample requires explicit acknowledgement, never reports verified', () => {
  const result = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { acknowledgeUnknown: false }));
  assert.equal(result.parent, 'unknown');
  assert.deepEqual(result.issues, ['parent-unknown']);
});

test('invalid and response-only conditions cannot be silently normalized away', () => {
  const invalid = planResponseAddition(input(variant('new', 'new', [filter('[', 'regex')])));
  assert(invalid.issues.includes('invalid-condition'));
  const status = planResponseAddition(input(variant('new', 'new', [{ ...filter('404'), field: 'status' }])));
  assert(status.issues.includes('invalid-condition'));
});

test('stream and binary schemes can join an ordinary HTTP rule: one parent rule holds every content shape', () => {
  // 父规则里只有带条件的方案：新方案无条件，不会与已有方案同条件
  const target = { ...rule(), responses: [variant('eight', 'original', [filter('8')])] };
  const ws = planResponseAddition(
    input({ ...variant('new', '< {"a":1}\n'), language: 'websocket', streamKind: 'ws' }, { rule: target }),
  );
  assert.deepEqual([ws.action, ws.issues], ['added', []]);
  assert.equal(ws.rule.responses.at(-1).language, 'websocket');
  const binary = planResponseAddition(
    input({ ...variant('new', ''), binaryKey: 'blob', language: 'binary' }, { rule: target }),
  );
  assert.deepEqual([binary.action, binary.issues], ['added', []]);
  const disabled = planResponseAddition(
    input({ ...variant('new', ''), binaryKey: 'blob', language: 'binary' }, { rule: target, resolution: 'disabled' }),
  );
  assert.equal(disabled.action, 'added');
  assert.equal(disabled.rule.responses.at(-1).open, false);
});

test('condition signature ignores presentation ids and all/any row order but preserves grouping mode', () => {
  const left = [filter('8'), filter('1', 'eq', 'page')];
  assert.equal(
    conditionSignature(left, 'all'),
    conditionSignature(
      [...left].reverse().map((item) => ({ ...item, id: 'other' })),
      'all',
    ),
  );
  assert.notEqual(conditionSignature(left, 'all'), conditionSignature(left, 'any'));
});

test('flat response fields on a rule are not read: the captured scheme becomes the only response scheme and the input stays untouched', async () => {
  const target = {
    ...defaultInterface(),
    key: 'flat',
    request: '/orders',
    responseText: 'legacy',
    replacementStatusCode: '404',
  };
  const sample = await snapshot();
  const draft = capturedRuleDraft(sample, 'captured').responses[0];
  draft.conditions = [filter('9')];
  const before = JSON.stringify(target);
  const result = planResponseAddition({ group, rule: target, draft, snapshot: sample });
  assert.equal(result.action, 'added');
  assert.deepEqual(
    result.rule.responses.map((item) => [item.responseText, item.statusCode, item.executionMode]),
    [['new', '200', 'mock']],
  );
  assert.equal(JSON.stringify(target), before);
});
