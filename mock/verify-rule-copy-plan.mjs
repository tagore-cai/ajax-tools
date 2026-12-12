import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultInterface } from '@ajax-tools/rule-engine';
import { planRuleCopy, sameRuleExecution } from '../src/utils/rules/ruleCopyPlan.ts';

function variant(id, text, conditions = [], extra = {}) {
  return { id, name: id, open: true, conditions, conditionMode: 'all', responseText: text, language: 'json', ...extra };
}

function fixture() {
  const rule = {
    ...defaultInterface(),
    key: 'source',
    request: '^https://api.test/orders$',
    matchType: 'regex',
    matchMethod: 'GET',
    alias: 'Orders',
    filters: [{ id: 'filter', field: 'query', key: 'env', op: 'eq', value: 'dev' }],
    responses: [
      variant('success', '{"ok":true}', [{ id: 'condition', field: 'query', key: 'id', op: 'eq', value: '1' }]),
      variant('fallback', '{"default":true}'),
    ],
  };
  const group = {
    id: 'source-group',
    summaryText: 'Source',
    headerClass: '',
    collapseActiveKeys: ['source'],
    interfaceList: [rule],
  };
  return { rule, group };
}

function targetGroup(rule) {
  return {
    id: 'target-group',
    summaryText: 'Target',
    headerClass: '',
    collapseActiveKeys: [],
    interfaceList: rule ? [structuredClone(rule)] : [],
  };
}

test('complete copy creates independent ids and preserves every response state/order', () => {
  const { rule, group } = fixture();
  rule.responses[1].open = false;
  const before = structuredClone(rule);
  const result = planRuleCopy({ sourceGroup: group, sourceRule: rule, targetGroup: targetGroup(), mode: 'copy-rule' });
  assert.equal(result.action, 'created');
  assert.equal(result.added, 2);
  assert.notEqual(result.rule.key, rule.key);
  assert.deepEqual(
    result.rule.responses.map((item) => item.responseText),
    ['{"ok":true}', '{"default":true}'],
  );
  assert.equal(result.rule.responses[1].open, false);
  assert.notEqual(result.rule.responses[0].id, rule.responses[0].id);
  assert.notEqual(result.rule.responses[0].conditions[0].id, rule.responses[0].conditions[0].id);
  assert.deepEqual(rule, before);
});

test('complete duplicate ignores alias, rule key, source url and filter ids', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule);
  target.key = 'different';
  target.alias = 'another alias';
  target.sourceUrl = 'https://old.example/orders';
  target.filters[0].id = 'other-filter';
  assert(sameRuleExecution(rule, target));
  const result = planRuleCopy({
    sourceGroup: group,
    sourceRule: rule,
    targetGroup: targetGroup(target),
    mode: 'copy-rule',
  });
  assert.equal(result.action, 'skipped');
  assert.equal(result.added, 0);
});

test('single variant copy preserves parent config warning and explicit acknowledgement', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule);
  target.filters[0].value = 'production';
  target.responses[0].responseText = 'target';
  const base = {
    sourceGroup: group,
    sourceRule: rule,
    sourceVariantId: 'success',
    targetGroup: targetGroup(target),
    targetRuleKey: target.key,
    mode: 'copy-variant',
  };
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
  const target = structuredClone(rule);
  target.filters[0].value = 'production';
  target.responses = [variant('target-default', 'target-default')];
  const base = {
    sourceGroup: group,
    sourceRule: rule,
    sourceVariantId: 'success',
    targetGroup: targetGroup(target),
    targetRuleKey: target.key,
    mode: 'copy-variant',
  };
  const result = planRuleCopy({ ...base, acknowledgeParentMismatch: true });
  assert.equal(result.action, 'merged');
  assert.equal(result.added, 1);
  assert.equal(result.rule.filters[0].value, 'production');
});

test('same conditions same response skip; different response needs explicit update or disabled alternative', () => {
  const { rule, group } = fixture();
  const sameBase = {
    sourceGroup: group,
    sourceRule: rule,
    sourceVariantId: 'success',
    targetGroup: targetGroup(structuredClone(rule)),
    targetRuleKey: rule.key,
    mode: 'copy-variant',
  };
  assert.equal(planRuleCopy(sameBase).action, 'skipped');
  const target = structuredClone(rule);
  target.responses[0].responseText = 'target';
  const base = { ...sameBase, targetGroup: targetGroup(target) };
  assert(planRuleCopy(base).issues.includes('same-condition-response'));
  const update = planRuleCopy({ ...base, conflictAction: 'update' });
  assert.equal(update.action, 'merged');
  assert.equal(update.updated, 1);
  const disabled = planRuleCopy({ ...base, conflictAction: 'disabled' });
  assert.equal(disabled.added, 1);
  assert.equal(disabled.rule.responses.find((item) => item.id !== 'success' && item.conditions.length).open, false);
  const same = structuredClone(target);
  same.responses[0].responseText = rule.responses[0].responseText;
  assert.equal(planRuleCopy({ ...base, targetGroup: targetGroup(same) }).action, 'skipped');
});

test('merging responses: two different unconditional schemes conflict and need update or a disabled alternative', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule);
  target.responses[1].responseText = 'target-default';
  const base = {
    sourceGroup: group,
    sourceRule: rule,
    targetGroup: targetGroup(target),
    targetRuleKey: target.key,
    mode: 'merge-responses',
  };
  const conflict = planRuleCopy(base);
  assert.deepEqual(conflict.issues, ['same-condition-response']);
  // 相同的那条已跳过并计数；冲突的那条必须由用户决定
  assert.equal(conflict.skipped, 1);
  // 保留目标的无条件方案：来源的那条停用后追加到末尾（两条启用的无条件方案按顺序只有前一条生效）
  const keep = planRuleCopy({ ...base, conflictAction: 'disabled' });
  assert.deepEqual([keep.action, keep.added], ['merged', 1]);
  assert.deepEqual(keep.rule.responses.map((item) => [item.id, item.open, item.responseText]).slice(0, 2), [
    ['success', true, '{"ok":true}'],
    ['fallback', true, 'target-default'],
  ]);
  const appended = keep.rule.responses[2];
  assert.deepEqual([appended.open, appended.conditions.length, appended.responseText], [false, 0, '{"default":true}']);
  // 用来源方案替换目标的无条件方案：顺序不变
  const replace = planRuleCopy({ ...base, conflictAction: 'update' });
  assert.equal(replace.updated, 1);
  assert.deepEqual(
    replace.rule.responses.map((item) => [item.id, item.responseText]),
    [
      ['success', '{"ok":true}'],
      ['fallback', '{"default":true}'],
    ],
  );
});

test('copy-rule carries request schemes with fresh ids and keeps lane switches', () => {
  const { rule, group } = fixture();
  rule.lanes.request.schemes = [
    {
      id: 'scheme',
      enabled: true,
      conditions: [{ id: 'condition', field: 'query', key: 'id', op: 'eq', value: '1' }],
      conditionMode: 'all',
      actions: { url: 'https://other.test/orders', querySource: 'target', queryBase: [['a', '1']] },
    },
  ];
  rule.lanes.response.enabled = false;
  const before = structuredClone(rule);
  const result = planRuleCopy({ sourceGroup: group, sourceRule: rule, targetGroup: targetGroup(), mode: 'copy-rule' });
  assert.equal(result.action, 'created');
  assert.deepEqual(result.rule.lanes.response, { enabled: false });
  const copy = result.rule.lanes.request.schemes[0];
  assert.notEqual(copy.id, 'scheme');
  assert.notEqual(copy.conditions[0].id, 'condition');
  assert.deepEqual(copy.actions, rule.lanes.request.schemes[0].actions);
  assert.deepEqual(rule, before);
  // 请求改写不同就是不同的规则，不会被当成重复副本跳过
  const withoutScheme = structuredClone(rule);
  withoutScheme.lanes.request.schemes = [];
  assert(!sameRuleExecution(rule, withoutScheme));
  // 分区开关属于“怎么执行”，不属于父规则匹配范围
  const otherSwitch = structuredClone(rule);
  otherSwitch.lanes.response.enabled = true;
  assert(
    planRuleCopy({
      sourceGroup: group,
      sourceRule: rule,
      targetGroup: targetGroup(otherSwitch),
      targetRuleKey: otherSwitch.key,
      mode: 'copy-variant',
      sourceVariantId: 'success',
    }).action === 'skipped',
  );
});

test('same method/path but different scheme, filters or page scope cannot merge; request rewrite is not part of the scope', () => {
  const { rule, group } = fixture();
  const mismatches = [
    { ...structuredClone(rule), request: '^http://api.test/orders$' },
    { ...structuredClone(rule), filters: [{ id: 'other', field: 'query', key: 'env', op: 'eq', value: 'prod' }] },
    { ...structuredClone(rule), pageUrlFilter: '^https://elsewhere.test' },
  ];
  for (const target of mismatches) {
    const result = planRuleCopy({
      sourceGroup: group,
      sourceRule: rule,
      sourceVariantId: 'success',
      targetGroup: targetGroup(target),
      targetRuleKey: target.key,
      mode: 'copy-variant',
    });
    assert(result.issues.includes('parent-mismatch'));
  }
  // 请求改写不属于“什么时候管”：目标规则多一条请求改写方案，响应方案照样可以合并
  const rewritten = structuredClone(rule);
  rewritten.lanes.request.schemes = [
    { id: 'scheme', enabled: true, conditions: [], conditionMode: 'all', actions: { method: 'POST' } },
  ];
  const merged = planRuleCopy({
    sourceGroup: group,
    sourceRule: rule,
    sourceVariantId: 'success',
    targetGroup: targetGroup(rewritten),
    targetRuleKey: rewritten.key,
    mode: 'copy-variant',
  });
  assert.deepEqual(merged.issues, []);
  assert.equal(merged.action, 'skipped');
});

test('method and disabled states participate in complete copy semantics', () => {
  const { rule, group } = fixture();
  const target = structuredClone(rule);
  target.matchMethod = 'POST';
  assert(!sameRuleExecution(rule, target));
  target.matchMethod = rule.matchMethod;
  target.responses[0].open = false;
  assert(!sameRuleExecution(rule, target));
  assert.equal(
    planRuleCopy({ sourceGroup: group, sourceRule: rule, targetGroup: targetGroup(target), mode: 'copy-rule' }).action,
    'created',
  );
});
