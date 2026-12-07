import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planRuleImport, uniqueImportedRules } from '../src/utils/rules/ruleImportPlan.ts';
import { defaultInterface } from '../src/utils/rules/constants.ts';

const rule = () => ({ ...defaultInterface(), key: 'rule', request: '/orders', responses: [{ id: 'fallback', name: '', open: true, conditions: [], responseText: 'original', language: 'json' }] });
const group = (rules, pageUrlFilter = '') => ({ id: crypto.randomUUID(), summaryText: 'Group', headerClass: '', collapseActiveKeys: [], interfaceList: rules, pageUrlFilter });

test('same URL does not discard different responses or request filters during import', () => {
  const existing = rule();
  const changedResponse = structuredClone(existing); changedResponse.responses[0].responseText = 'other';
  const changedFilter = structuredClone(existing); changedFilter.filters = [{ field: 'query', op: 'eq', key: 'id', value: '1' }];
  assert.equal(uniqueImportedRules([existing], [changedResponse, changedFilter, structuredClone(existing)]).length, 2);
});

test('import retains identical rules under different page scope and deduplicates true copies', () => {
  const existing = group([rule()], 'site-a');
  const imported = [group([rule()], 'site-b'), group([rule()], 'site-a'), group([rule()], 'site-b')];
  const before = structuredClone(existing);
  const result = planRuleImport([existing], imported);
  assert.equal(result.added, 1);
  assert.equal(result.list.length, 2);
  assert.equal(result.list[1].pageUrlFilter, 'site-b');
  assert.deepEqual(existing, before);
});
