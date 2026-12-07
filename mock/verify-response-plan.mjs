import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultInterface } from '../src/utils/rules/constants.ts';
import { planResponseAddition, verifyConditions, conditionSignature } from '../src/utils/rules/responsePlan.ts';
import { snapshotCapturedExchange } from '../src/components/unetwork/capturedExchange.ts';
import { capturedRuleDraft } from '../src/utils/rules/capturedRuleDraft.ts';

const filter = (value, op = 'eq', key = 'id') => ({ id: crypto.randomUUID(), field: 'query', op, key, value });
const variant = (id, text, conditions = []) => ({ id, open: true, conditions, conditionMode: 'all', responseText: text, language: 'json' });
const group = { id: 'group', summaryText: 'group', headerClass: '', collapseActiveKeys: [], interfaceList: [] };
const rule = () => ({ ...defaultInterface(), key: 'rule', request: '/orders', responses: [variant('eight', 'original', [filter('8')]), variant('default', 'fallback')] });
const input = (draft, extra = {}) => ({ group, rule: rule(), draft, acknowledgeUnknown: true, ...extra });

test('path and host variant conditions use the same fields as the engine', async () => {
  const sample = await snapshot();
  const conditions = [{ id: 'path', field: 'path', op: 'eq', value: '/orders' }, { id: 'host', field: 'host', op: 'eq', value: 'api.test' }];
  const result = planResponseAddition(input(variant('path-host', 'new', conditions), { snapshot: sample }));
  assert.equal(result.action, 'added');
  assert.deepEqual(result.issues, []);
});

async function snapshot(url = 'https://api.test/orders?id=9') {
  return snapshotCapturedExchange({ request: { url, method: 'GET', headers: [], queryString: [] }, response: { status: 200, headers: [] }, cachedContent: 'new', requestBodyAvailability: 'unavailable', requestHeadersKnown: false });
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

test('unconditional response cannot replace fallback without explicit choice', () => {
  const draft = variant('copy', 'different');
  assert.deepEqual(planResponseAddition(input(draft)).issues, ['default-conflict']);
  const replaced = planResponseAddition(input(draft, { resolution: 'replace-default' }));
  assert.equal(replaced.action, 'updated');
  assert.equal(replaced.rule.responses.at(-1).id, 'default');
  assert.equal(replaced.rule.responses.at(-1).responseText, 'different');
  const alternative = planResponseAddition(input(draft, { resolution: 'disabled' }));
  assert.equal(alternative.rule.responses.at(-1).responseText, 'fallback');
});

test('new condition variant is placed before fallback and sample selects it', async () => {
  const sample = await snapshot();
  const result = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { snapshot: sample }));
  assert.equal(result.action, 'added');
  assert.deepEqual(result.rule.responses.map((item) => item.id), ['eight', 'nine', 'default']);
});

test('earlier overlapping condition is detected using actual variant picker', async () => {
  const target = rule(); target.responses[0].conditions = [filter('1', 'gt')];
  const result = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { rule: target, snapshot: await snapshot() }));
  assert.deepEqual(result.issues, ['shadowed-sample']);
});

test('parent rejection cannot be bypassed by accepting unknown, but disabled alternative can be saved', async () => {
  const target = rule(); target.filters = [filter('8')];
  const sample = await snapshot();
  const result = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { rule: target, snapshot: sample }));
  assert.deepEqual(result.issues, ['parent-rejects']);
  const disabled = planResponseAddition(input(variant('nine', 'new', [filter('9')]), { rule: target, snapshot: sample, resolution: 'disabled' }));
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

test('stream and ordinary HTTP cannot be merged while binary HTTP can', () => {
  const ws = planResponseAddition(input({ ...variant('new', 'new'), language: 'websocket', streamKind: 'ws' }));
  assert(ws.issues.includes('incompatible-type'));
  const binary = planResponseAddition(input({ ...variant('new', ''), binaryKey: 'blob' }, { resolution: 'disabled' }));
  assert.equal(binary.action, 'added');
});

test('condition signature ignores presentation ids and all/any row order but preserves grouping mode', () => {
  const left = [filter('8'), filter('1', 'eq', 'page')];
  assert.equal(conditionSignature(left, 'all'), conditionSignature([...left].reverse().map((item) => ({ ...item, id: 'other' })), 'all'));
  assert.notEqual(conditionSignature(left, 'all'), conditionSignature(left, 'any'));
});

test('legacy single-response conversion retains fallback and does not modify input object', async () => {
  const target = { ...defaultInterface(), key: 'legacy', request: '/orders', responseText: 'legacy', replacementStatusCode: '404' };
  const sample = await snapshot();
  const draft = capturedRuleDraft(sample, 'captured').responses[0];
  draft.conditions = [filter('9')];
  const result = planResponseAddition({ group, rule: target, draft, snapshot: sample });
  assert.equal(result.action, 'added');
  assert.equal(result.rule.responses.at(-1).responseText, 'legacy');
  assert.equal(result.rule.responses.at(-1).statusCode, '404');
  assert.equal(target.responses, undefined);
});
