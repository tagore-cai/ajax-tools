import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planCapturedAdd } from '../src/utils/rules/capturedAddPlan.ts';
import { capturedFieldTemplate, capturedSuggestions } from '../src/utils/rules/capturedSuggestions.ts';

function snapshot(
  captureId,
  text,
  status = 200,
  availability = text === undefined ? 'unavailable' : text.length ? 'available' : 'empty',
) {
  return {
    captureId,
    capturedAt: 1,
    request: {
      family: 'http',
      origin: 'https://api.test',
      pathname: '/orders',
      method: 'GET',
      url: `https://api.test/orders?id=${captureId}`,
      queryEntries: [{ name: 'id', value: captureId }],
      headers: [],
      body: { availability: 'empty', isBase64: false, text: '' },
    },
    response: {
      availability,
      text,
      mime: 'application/json',
      isBase64: false,
      status,
      headers: [{ name: 'content-type', value: 'application/json' }],
    },
  };
}

const group = () => ({
  id: 'target',
  summaryText: 'Target',
  headerClass: '',
  collapseActiveKeys: [],
  interfaceList: [],
});

test('new independent rules reject invalid regex and response-only conditions', () => {
  for (const condition of [
    { id: 'bad', field: 'query', key: 'id', op: 'regex', value: '[' },
    { id: 'status', field: 'status', op: 'eq', value: '200' },
  ]) {
    const result = planCapturedAdd(
      [group()],
      [snapshot('1', 'ok')],
      [{ groupId: 'target', choices: [{ captureId: '1', conditions: [condition], createIndependent: true }] }],
    );
    assert.equal(result.ready, false);
    assert.deepEqual(result.items[0].issues, ['invalid-condition']);
    assert.equal(result.list[0].interfaceList.length, 0);
  }
});

test('batch preview adds unavailable-body samples as editable rules without blocking', () => {
  const samples = [snapshot('1', '{"id":1}'), snapshot('2', ''), snapshot('3', undefined)];
  const choices = samples.map((sample, index) => ({
    captureId: sample.captureId,
    conditions: [{ id: `c${index}`, field: 'query', key: 'id', op: 'eq', value: sample.captureId }],
    resolution: 'append',
  }));
  const plan = planCapturedAdd([group()], samples, [{ groupId: 'target', choices }]);
  assert.equal(plan.ready, true);
  assert.deepEqual(
    plan.items.map((item) => item.action),
    ['created', 'added', 'added'],
  );
  // 正文读不到的样本生成空内容规则，保留状态码，用户可随后手动填写
  const unreadable = plan.list[0].interfaceList[0].responses.find((variant) =>
    variant.conditions.some((condition) => condition.value === '3'),
  );
  assert.equal(unreadable?.responseText, '');
  assert.equal(unreadable?.bodyMode, 'replace');
  choices[2].resolution = 'skip';
  const approved = planCapturedAdd([group()], samples, [{ groupId: 'target', choices }]);
  assert.equal(approved.ready, true);
  assert.deepEqual(
    approved.items.map((item) => item.action),
    ['created', 'added', 'skipped'],
  );
  assert.equal(approved.list[0].interfaceList.length, 1);
  assert(
    approved.list[0].interfaceList[0].responses.some(
      (variant) => variant.responseText === '' && variant.bodyMode === 'replace',
    ),
  );
});

test('whitespace response is preserved and an explicitly empty response has replace semantics', () => {
  const samples = [snapshot('space', ' \n'), snapshot('empty', '')];
  const plan = planCapturedAdd([group()], samples, [
    {
      groupId: 'target',
      choices: samples.map((sample) => ({
        captureId: sample.captureId,
        conditions: [],
        resolution: 'append',
        createIndependent: true,
      })),
    },
  ]);
  assert.equal(plan.ready, true);
  assert.equal(plan.list[0].interfaceList[0].responses[0].responseText, ' \n');
  assert.equal(plan.list[0].interfaceList[1].responses[0].responseText, '');
  assert.equal(plan.list[0].interfaceList[1].responses[0].bodyMode, 'replace');
});

test('parameter suggestions require both varying values and differing response samples', () => {
  const first = snapshot('suggest-1', '{"id":1}');
  const second = snapshot('suggest-2', '{"id":2}');
  first.request.url = 'https://api.test/orders?id=1';
  first.request.queryEntries = [{ name: 'id', value: '1' }];
  second.request.url = 'https://api.test/orders?id=2';
  second.request.queryEntries = [{ name: 'id', value: '2' }];
  assert(capturedSuggestions([first, second]).some((suggestion) => suggestion.fields.includes('query:id')));
  second.response.text = first.response.text;
  assert.deepEqual(capturedSuggestions([first, second]), []);
  second.response.text = '{"id":2}';
  first.request.queryEntries.push({ name: 'fixed', value: 'same' });
  second.request.queryEntries.push({ name: 'fixed', value: 'same' });
  assert(!capturedSuggestions([first, second]).some((suggestion) => suggestion.fields.includes('query:fixed')));
  const conditions = capturedFieldTemplate(second, ['query:id']).conditions;
  assert.equal(conditions[0]?.value, '2');
});

test('new group draft identity remains stable across preview passes', () => {
  const sample = snapshot('new-group', '{"id":1}');
  const destination = {
    newGroupId: 'draft-group',
    choices: [{ captureId: sample.captureId, conditions: [], createIndependent: true, resolution: 'append' }],
  };
  const first = planCapturedAdd([], [sample], [destination]);
  const second = planCapturedAdd(first.list.slice(0, 0), [sample], [destination]);
  assert.equal(first.list[0].id, 'draft-group');
  assert.equal(second.list[0].id, 'draft-group');
});

test('explicit independent target overrides an old exact target selection', () => {
  const sample = snapshot('independent', '{"id":1}');
  const existing = {
    ...group(),
    interfaceList: [
      {
        key: 'exact-rule',
        matchType: 'regex',
        matchMethod: 'GET',
        request: '^https://api\\.test/orders(?:\\?[^#]*)?(?:#.*)?$',
        responses: [],
      },
    ],
  };
  const result = planCapturedAdd(
    [existing],
    [sample],
    [
      {
        groupId: 'target',
        choices: [
          {
            captureId: sample.captureId,
            targetRuleKey: 'exact-rule',
            createIndependent: true,
            conditions: [],
          },
        ],
      },
    ],
  );
  assert.equal(result.ready, true);
  assert.equal(result.items[0].action, 'created');
  assert.equal(result.list[0].interfaceList.length, 2);
});

test('same URL existing rules: auto target first exact instead of creating another parent', () => {
  const exactRequest = '^https://api\\.test/orders(?:\\?[^#]*)?(?:#.*)?$';
  const first = {
    key: 'first',
    open: true,
    request: exactRequest,
    requestDes: 'first',
    alias: 'first',
    matchType: 'regex',
    matchMethod: 'GET',
    responseText: '',
    language: 'json',
    lanes: { request: { enabled: true, schemes: [] }, response: { enabled: true } },
    responses: [],
  };
  const second = { ...first, key: 'second', requestDes: 'second', alias: 'second' };
  const groupWithRules = { ...group(), interfaceList: [first, second] };
  const plan = planCapturedAdd(
    [groupWithRules],
    [snapshot('1', '{"ok":true}')],
    [{ groupId: 'target', choices: [{ captureId: '1', conditions: [], resolution: 'append' }] }],
  );
  assert.equal(plan.ready, true);
  assert.deepEqual(
    plan.items.map((item) => ({ action: item.action, ruleKey: item.ruleKey })),
    [{ action: 'added', ruleKey: 'first' }],
  );
  assert.equal(plan.list[0].interfaceList.length, 2);
  assert.equal(plan.list[0].interfaceList[0].responses.length, 1);
  assert.equal(plan.list[0].interfaceList[1].responses.length, 0);
});
