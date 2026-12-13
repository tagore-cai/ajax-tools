import assert from 'node:assert/strict';
import { e2eExitCode, failedE2EResults } from './e2eResult.mjs';

const cases = [
  { id: 'configured', rule: { key: 'configured-rule' } },
  { id: 'raw', rule: undefined },
];
const results = [
  { id: 'configured', state: 'miss' },
  { id: 'raw', state: 'miss' },
  { id: 'configured', state: 'pass' },
];

assert.deepEqual(failedE2EResults(results, cases), [results[0]]);
assert.equal(e2eExitCode(results, cases, []), 1);
assert.equal(e2eExitCode([results[1], results[2]], cases, []), 0);
assert.equal(e2eExitCode([results[2]], cases, [{ case: 'configured:fetch', text: 'uncaught' }]), 1);

console.log('全部通过（有规则的 miss 与页面异常失败，无规则 miss 保留为有效结果）');
