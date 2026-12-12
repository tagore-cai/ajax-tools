import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultInterface } from '@ajax-tools/rule-engine';
import {
  cloneRules,
  diffRules,
  applyRulePatches,
  ensureRuleIdentities,
  createRuleMutationQueue,
  RULE_PROTOCOL_VERSION,
} from '../src/utils/storage/ruleMutations.ts';

function fixture() {
  return [
    {
      id: 'group1',
      summaryText: 'first',
      headerClass: '',
      collapseActiveKeys: [],
      interfaceList: [
        {
          ...defaultInterface(),
          key: 'rule1',
          responses: [{ id: 'variant1', open: true, conditions: [], responseText: 'one', language: 'json' }],
        },
        { ...defaultInterface(), key: 'rule2', responseText: 'two' },
      ],
    },
    { id: 'group2', summaryText: 'second', headerClass: '', collapseActiveKeys: [], interfaceList: [] },
  ];
}

function operation(base, desired, operationId = crypto.randomUUID()) {
  return {
    version: RULE_PROTOCOL_VERSION,
    operationId,
    basedOnRevision: base.revision,
    patches: diffRules(base.list, ensureRuleIdentities(desired)),
  };
}

function store(initial = fixture()) {
  let data = { list: cloneRules(initial), revision: 0, operations: [] };
  let writes = 0;
  let fail = false;
  const queue = createRuleMutationQueue(
    async () => cloneRules(data),
    async (state) => {
      if (fail) throw new Error('injected');
      writes += 1;
      data = cloneRules(state);
    },
  );
  return {
    queue,
    data: () => cloneRules(data),
    writes: () => writes,
    fail: (value) => {
      fail = value;
    },
  };
}

test('stable identities persist once, fix duplicates and retain execution config', async () => {
  const source = fixture();
  delete source[0].id;
  source[1].id = undefined;
  source[1].interfaceList.push(cloneRules(source[0].interfaceList[0]));
  const storage = store(source);
  const first = await storage.queue.read();
  const second = await storage.queue.read();
  assert.deepEqual(first, second);
  assert.equal(storage.writes(), 1);
  assert.equal(new Set(first.list.map((group) => group.id)).size, 2);
  assert.notEqual(first.list[0].interfaceList[0].key, first.list[1].interfaceList[0].key);
  assert.notEqual(first.list[0].interfaceList[0].responses[0].id, first.list[1].interfaceList[0].responses[0].id);
  assert.equal(first.list[1].interfaceList[0].responses[0].responseText, 'one');
});

test('independent edits from stale panels rebase without dropping either change', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const first = cloneRules(base.list);
  first[0].interfaceList[0].alias = 'renamed';
  const second = cloneRules(base.list);
  second[0].interfaceList[1].responseText = 'changed';
  const results = await Promise.all([
    storage.queue.mutate(operation(base, first)),
    storage.queue.mutate(operation(base, second)),
  ]);
  assert(results.every((result) => result.status === 'committed'));
  assert.equal(storage.data().list[0].interfaceList[0].alias, 'renamed');
  assert.equal(storage.data().list[0].interfaceList[1].responseText, 'changed');
  assert.equal(storage.data().revision, 2);
});

test('different fields and different variants of same rule merge independently', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const first = cloneRules(base.list);
  first[0].interfaceList[0].alias = 'renamed';
  const second = cloneRules(base.list);
  second[0].interfaceList[0].responses[0].responseText = 'changed';
  await storage.queue.mutate(operation(base, first));
  assert.equal((await storage.queue.mutate(operation(base, second))).status, 'committed');
  const rule = storage.data().list[0].interfaceList[0];
  assert.equal(rule.alias, 'renamed');
  assert.equal(rule.responses[0].responseText, 'changed');
});

test('same field edit conflicts and does not publish unrelated partial patches', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const first = cloneRules(base.list);
  first[0].summaryText = 'external';
  const second = cloneRules(base.list);
  second[0].summaryText = 'local';
  second[1].summaryText = 'must not publish';
  await storage.queue.mutate(operation(base, first));
  const result = await storage.queue.mutate(operation(base, second));
  assert.equal(result.status, 'conflict');
  assert.equal(storage.data().list[0].summaryText, 'external');
  assert.equal(storage.data().list[1].summaryText, 'second');
  assert.equal(storage.writes(), 1);
});

test('group reorder does not redirect a stale stable-id rule edit', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const reordered = cloneRules(base.list).reverse();
  const edited = cloneRules(base.list);
  edited[0].interfaceList[0].responseText = 'original-group';
  assert.equal((await storage.queue.mutate(operation(base, reordered))).status, 'committed');
  assert.equal((await storage.queue.mutate(operation(base, edited))).status, 'committed');
  assert.equal(storage.data().list[1].id, 'group1');
  assert.equal(storage.data().list[1].interfaceList[0].responseText, 'original-group');
});

test('delete conflicts with editing deleted object and never recreates it', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const removed = cloneRules(base.list);
  removed[0].interfaceList.splice(0, 1);
  const edit = cloneRules(base.list);
  edit[0].interfaceList[0].alias = 'changed';
  assert.equal((await storage.queue.mutate(operation(base, removed))).status, 'committed');
  assert.equal((await storage.queue.mutate(operation(base, edit))).status, 'conflict');
  assert.equal(storage.data().list[0].interfaceList.length, 1);
});

test('deleting an object changed since preview conflicts rather than dropping later edits', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const edited = cloneRules(base.list);
  edited[0].interfaceList[0].alias = 'changed';
  const removed = cloneRules(base.list);
  removed.splice(0, 1);
  await storage.queue.mutate(operation(base, edited));
  assert.equal((await storage.queue.mutate(operation(base, removed))).status, 'conflict');
  assert.equal(storage.data().list.length, 2);
});

test('distinct additions survive concurrent writes; same new object id conflicts', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const first = cloneRules(base.list);
  first[1].interfaceList.push({ ...defaultInterface(), key: 'created1' });
  const second = cloneRules(base.list);
  second[1].interfaceList.push({ ...defaultInterface(), key: 'created2' });
  await storage.queue.mutate(operation(base, first));
  assert.equal((await storage.queue.mutate(operation(base, second))).status, 'committed');
  assert.deepEqual(
    storage.data().list[1].interfaceList.map((rule) => rule.key),
    ['created1', 'created2'],
  );
  assert.equal((await storage.queue.mutate(operation(base, first))).status, 'conflict');
});

test('operation id is persisted with data and retry survives background restart', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const desired = cloneRules(base.list);
  desired[0].summaryText = 'saved';
  const mutation = operation(base, desired, 'idempotent');
  await storage.queue.mutate(mutation);
  const queue = createRuleMutationQueue(
    async () => storage.data(),
    async () => {
      throw new Error('should not write twice');
    },
  );
  assert.equal((await queue.mutate(mutation)).status, 'committed');
  assert.equal(storage.writes(), 1);
});

test('storage failure publishes nothing and queue still accepts subsequent operations', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const desired = cloneRules(base.list);
  desired[0].summaryText = 'saved';
  const mutation = operation(base, desired);
  storage.fail(true);
  assert.equal((await storage.queue.mutate(mutation)).status, 'failed');
  assert.equal(storage.data().revision, 0);
  storage.fail(false);
  assert.equal((await storage.queue.mutate(mutation)).status, 'committed');
});

test('replacement requires current revision and never silently merges backup restore', async () => {
  const storage = store();
  const base = await storage.queue.read();
  const desired = cloneRules(base.list);
  desired[0].summaryText = 'edited';
  await storage.queue.mutate(operation(base, desired));
  const replace = { ...operation(base, []), replacement: [] };
  assert.equal((await storage.queue.mutate(replace)).status, 'conflict');
  replace.basedOnRevision = storage.data().revision;
  assert.equal((await storage.queue.mutate(replace)).status, 'committed');
  assert.deepEqual(storage.data().list, []);
});

test('insert and reorder reproduce desired order while retaining atomic validation', () => {
  const base = fixture();
  const desired = cloneRules(base);
  desired[0].interfaceList.splice(1, 0, { ...defaultInterface(), key: 'inserted' });
  desired.reverse();
  assert.deepEqual(applyRulePatches(base, diffRules(base, desired)), desired);
  const changed = cloneRules(base);
  changed.push({ ...cloneRules(base[1]), id: 'unexpected' });
  assert.equal(applyRulePatches(changed, diffRules(base, desired)), undefined);
});

test('incompatible protocol is rejected without touching storage', async () => {
  const storage = store();
  const base = await storage.queue.read();
  assert.equal((await storage.queue.mutate({ ...operation(base, base.list), version: 999 })).code, 'protocol');
  assert.equal(storage.writes(), 0);
});
