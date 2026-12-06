import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultInterface } from '../src/utils/rules/constants.ts';
import { planRuleCopy, sameRuleExecution } from '../src/utils/rules/ruleCopyPlan.ts';

function variant(id, text, conditions = [], extra = {}) {
  return { id, name: id, open: true, conditions, conditionMode: 'all', responseText: text, language: 'json', ...extra };
}

function fixture() {
  const rule = { ...defaultInterface(), key: 'source', request: '^https://api.test/orders$', matchType: 'regex', matchMethod: 'GET', alias: 'Orders', filters: [{ id: 'filter', field: 'query', key: 'env', op: 'eq', value: 'dev' }], responses: [variant('success', '{"ok":true}', [{ id: 'condition', field: 'query', key: 'id', op: 'eq', value: '1' }]), variant('fallback', '{"default":true}')] };
  const group = { id: 'source-group', summaryText: 'Source', headerClass: '', collapseActiveKeys: ['source'], interfaceList: [rule] };
  return { rule, group };
}

function targetGroup(rule) {
  return { id: 'target-group', summaryText: 'Target', headerClass: '', collapseActiveKeys: [], interfaceList: rule ? [structuredClone(rule)] : [] };
}

test('complete copy creates independent ids and preserves every response state/order', () => {
  const { rule, group } = fixture();
  rule.responses[1].open = false;
  const before = structuredClone(rule);
  const result = planRuleCopy({ sourceGroup: group, sourceRule: rule, targetGroup: targetGroup(), mode: 'copy-rule' });
  assert.equal(result.action, 'created');
  assert.equal(result.added, 2);
  assert.notEqual(result.rule.key, rule.key);
  assert.deepEqual(result.rule.responses.map((item) => item.responseText), ['{"ok":true}', '{"default":true}']);
  assert.equal(result.rule.responses[1].open, false);
  assert.notEqual(result.rule.responses[0].id, rule.responses[0].id);
  assert.notEqual(result.rule.responses[0].conditions[0].id, rule.responses[0].conditions[0].id);
  assert.deepEqual(rule, before);
});

test('complete duplicate ignores alias, rule key, source url and filter ids', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule);
  target.key = 'different'; target.alias = 'another alias'; target.sourceUrl = 'https://old.example/orders'; target.filters[0].id = 'other-filter';
  assert(sameRuleExecution(rule, target));
  const result = planRuleCopy({ sourceGroup: group, sourceRule: rule, targetGroup: targetGroup(target), mode: 'copy-rule' });
  assert.equal(result.action, 'skipped');
  assert.equal(result.added, 0);
});

test('single variant copy preserves parent config warning and explicit acknowledgement', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule); target.filters[0].value = 'production';
  target.responses[0].responseText = 'target';
  const base = { sourceGroup: group, sourceRule: rule, sourceVariantId: 'success', targetGroup: targetGroup(target), targetRuleKey: target.key, mode: 'copy-variant' };
  assert(planRuleCopy(base).issues.includes('parent-mismatch'));
  const accepted = planRuleCopy({ ...base, acknowledgeParentMismatch: true });
  assert.equal(accepted.action, 'unresolved');
  assert(accepted.issues.includes('same-condition-response'));
  const resolved = planRuleCopy({ ...base, acknowledgeParentMismatch: true, conflictAction: 'disabled' });
  assert.equal(resolved.action, 'merged');
  assert.equal(resolved.rule.filters[0].value, 'production');
});

test('single variant into rule with changed parent scope appends but leaves target filters untouched', () => {
  const { rule, group } = fixture();
  rule.responses[0].conditions = [{ id: 'c2', field: 'query', key: 'id', op: 'eq', value: '2' }];
  const target = structuredClone(rule); target.filters[0].value = 'production'; target.responses = [variant('target-default', 'target-default')];
  const base = { sourceGroup: group, sourceRule: rule, sourceVariantId: 'success', targetGroup: targetGroup(target), targetRuleKey: target.key, mode: 'copy-variant' };
  const result = planRuleCopy({ ...base, acknowledgeParentMismatch: true });
  assert.equal(result.action, 'merged');
  assert.equal(result.added, 1);
  assert.equal(result.rule.filters[0].value, 'production');
});

test('same conditions same response skip; different response needs explicit update or disabled alternative', () => {
  const { rule, group } = fixture();
  const sameBase = { sourceGroup: group, sourceRule: rule, sourceVariantId: 'success', targetGroup: targetGroup(structuredClone(rule)), targetRuleKey: rule.key, mode: 'copy-variant' };
  assert.equal(planRuleCopy(sameBase).action, 'skipped');
  const target = structuredClone(rule); target.responses[0].responseText = 'target';
  const base = { ...sameBase, targetGroup: targetGroup(target) };
  assert(planRuleCopy(base).issues.includes('same-condition-response'));
  const update = planRuleCopy({ ...base, conflictAction: 'update' });
  assert.equal(update.action, 'merged');
  assert.equal(update.updated, 1);
  const disabled = planRuleCopy({ ...base, conflictAction: 'disabled' });
  assert.equal(disabled.added, 1);
  assert.equal(disabled.rule.responses.find((item) => item.id !== 'success' && item.conditions.length).open, false);
  const same = structuredClone(target); same.responses[0].responseText = rule.responses[0].responseText;
  assert.equal(planRuleCopy({ ...base, targetGroup: targetGroup(same) }).action, 'skipped');
});

test('fallback conflict requires explicit retain, replace, or disabled alternative', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule); target.responses[1].responseText = 'target-default';
  const base = { sourceGroup: group, sourceRule: rule, targetGroup: targetGroup(target), targetRuleKey: target.key, mode: 'merge-responses' };
  assert(planRuleCopy(base).issues.includes('fallback-conflict'));
  const keep = planRuleCopy({ ...base, fallbackAction: 'keep-target' });
  assert.equal(keep.skipped, 2);
  assert.equal(keep.rule.responses.at(-1).responseText, 'target-default');
  const replace = planRuleCopy({ ...base, fallbackAction: 'replace-target' });
  assert.equal(replace.updated, 1);
  assert.equal(replace.rule.responses.at(-1).responseText, '{"default":true}');
  const disabled = planRuleCopy({ ...base, fallbackAction: 'disabled-source' });
  assert.equal(disabled.added, 1);
  assert.equal(disabled.rule.responses.find((item) => item.responseText === '{"default":true}').open, false);
});

test('same method/path but different scheme, filters, request rewrite or page scope cannot merge', () => {
  const { rule, group } = fixture();
  const mismatches = [
    { ...structuredClone(rule), request: '^http://api.test/orders$' },
    { ...structuredClone(rule), filters: [{ id: 'other', field: 'query', key: 'env', op: 'eq', value: 'prod' }] },
    { ...structuredClone(rule), replacementUrl: 'https://other.test/' },
    { ...structuredClone(rule), pageUrlFilter: '^https://elsewhere.test' },
  ];
  for (const target of mismatches) {
    const result = planRuleCopy({ sourceGroup: group, sourceRule: rule, sourceVariantId: 'success', targetGroup: targetGroup(target), targetRuleKey: target.key, mode: 'copy-variant' });
    assert(result.issues.includes('parent-mismatch'));
  }
});

test('method and disabled states participate in complete copy semantics', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule); target.matchMethod = 'POST';
  assert(!sameRuleExecution(rule, target));
  target.matchMethod = rule.matchMethod; target.responses[0].open = false;
  assert(!sameRuleExecution(rule, target));
  assert.equal(planRuleCopy({ sourceGroup: group, sourceRule: rule, targetGroup: targetGroup(target), mode: 'copy-rule' }).action, 'created');
});
