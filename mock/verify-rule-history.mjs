import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultInterface } from '@ajax-tools/rule-engine';
import {
  applyInverseRulePatches,
  cloneRules,
  ruleHistoryPatches as diffRules,
} from '../src/utils/storage/ruleMutations.ts';

function fixture() {
  return [
    {
      id: 'group',
      summaryText: 'Orders',
      headerClass: '',
      collapseActiveKeys: [],
      interfaceList: [
        {
          ...defaultInterface(),
          key: 'rule',
          alias: 'Orders',
          responses: [{ id: 'fallback', open: true, conditions: [], responseText: '{"ok":true}', language: 'json' }],
        },
      ],
    },
  ];
}

test('inverse patches undo a committed addition without changing unrelated edits', () => {
  const before = fixture();
  const after = cloneRules(before);
  after[0].interfaceList[0].responses.unshift({
    id: 'variant',
    open: true,
    conditions: [{ id: 'condition', field: 'query', key: 'id', op: 'eq', value: '7' }],
    responseText: '{"id":7}',
    language: 'json',
  });
  const patches = diffRules(before, after);
  const live = cloneRules(after);
  live[0].summaryText = 'Renamed later';
  const undone = applyInverseRulePatches(live, patches);
  assert(undone);
  assert.equal(undone[0].interfaceList[0].responses.length, 1);
  assert.equal(undone[0].summaryText, 'Renamed later');
});

test('inverse patches reject edits to the operation-owned fields', () => {
  const before = fixture();
  const after = cloneRules(before);
  after[0].interfaceList[0].responses[0].responseText = '{"ok":false}';
  const patches = diffRules(before, after);
  const live = cloneRules(after);
  live[0].interfaceList[0].responses[0].responseText = '{"changed-after-commit":true}';
  assert.equal(applyInverseRulePatches(live, patches), undefined);
});

test('inverse patches restore an updated response while preserving later edits to other fields', () => {
  const before = fixture();
  const after = cloneRules(before);
  after[0].interfaceList[0].responses[0].responseText = '{"ok":false}';
  const patches = diffRules(before, after);
  const live = cloneRules(after);
  live[0].interfaceList[0].alias = 'Later alias';
  const undone = applyInverseRulePatches(live, patches);
  assert(undone);
  assert.equal(undone[0].interfaceList[0].responses[0].responseText, '{"ok":true}');
  assert.equal(undone[0].interfaceList[0].alias, 'Later alias');
});

test('undo refuses a response that was moved after insertion', () => {
  const before = fixture();
  const after = cloneRules(before);
  after[0].interfaceList[0].responses.unshift({
    id: 'variant',
    open: true,
    conditions: [{ id: 'condition', field: 'query', key: 'id', op: 'eq', value: '7' }],
    responseText: 'variant',
    language: 'json',
  });
  const live = cloneRules(after);
  live[0].interfaceList[0].responses.reverse();
  assert.equal(applyInverseRulePatches(live, diffRules(before, after)), undefined);
});

test('undo preserves the placement of responses added by later operations', () => {
  const before = fixture();
  const after = cloneRules(before);
  after[0].interfaceList[0].responses.unshift({
    id: 'variant',
    open: true,
    conditions: [{ id: 'condition', field: 'query', key: 'id', op: 'eq', value: '7' }],
    responseText: 'variant',
    language: 'json',
  });
  const live = cloneRules(after);
  live[0].interfaceList[0].responses.splice(1, 0, {
    id: 'later',
    open: true,
    conditions: [{ id: 'later-condition', field: 'query', key: 'id', op: 'eq', value: '8' }],
    responseText: 'later',
    language: 'json',
  });
  const undone = applyInverseRulePatches(live, diffRules(before, after));
  assert.deepEqual(
    undone[0].interfaceList[0].responses.map((variant) => variant.id),
    ['later', 'fallback'],
  );
});
