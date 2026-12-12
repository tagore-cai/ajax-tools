import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planRuleImport, uniqueImportedRules } from '../src/utils/rules/ruleImportPlan.ts';
import { defaultInterface } from '@ajax-tools/rule-engine';

const rule = () => ({
  ...defaultInterface(),
  key: 'rule',
  request: '/orders',
  responses: [{ id: 'fallback', name: '', open: true, conditions: [], responseText: 'original', language: 'json' }],
});
const group = (rules, pageUrlFilter = '') => ({
  id: crypto.randomUUID(),
  summaryText: 'Group',
  headerClass: '',
  collapseActiveKeys: [],
  interfaceList: rules,
  pageUrlFilter,
});

test('same URL does not discard different responses or request filters during import', () => {
  const existing = rule();
  const changedResponse = structuredClone(existing);
  changedResponse.responses[0].responseText = 'other';
  const changedFilter = structuredClone(existing);
  changedFilter.filters = [{ field: 'query', op: 'eq', key: 'id', value: '1' }];
  assert.equal(
    uniqueImportedRules([existing], [changedResponse, changedFilter, structuredClone(existing)]).rules.length,
    2,
  );
});

test('rules that only differ by leftover flat fields or by request rewrite are not the same rule', () => {
  const existing = rule();
  // 旧扁平字段不再被读取：带着它与不带它，管请求的方式一样
  const leftover = { ...structuredClone(existing), replacementUrl: 'https://other.test/' };
  assert.equal(uniqueImportedRules([existing], [leftover]).rules.length, 0);
  // 请求改写是规则动作的一部分：不同就是不同的规则
  const rewritten = structuredClone(existing);
  rewritten.lanes.request.schemes = [
    { id: 'scheme', enabled: true, conditions: [], conditionMode: 'all', actions: { method: 'POST' } },
  ];
  assert.equal(uniqueImportedRules([existing], [rewritten]).rules.length, 1);
});

test('import drops legacy rules without lanes and reports how many were ignored', () => {
  const existing = rule();
  const legacy = structuredClone(existing);
  delete legacy.lanes;
  const result = uniqueImportedRules([existing], [legacy, legacy, structuredClone(existing)]);
  assert.deepEqual([result.rules.length, result.dropped], [0, 2]);
  const plan = planRuleImport([group([existing])], [group([legacy])]);
  assert.deepEqual([plan.added, plan.dropped, plan.list.length], [0, 1, 1]);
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
