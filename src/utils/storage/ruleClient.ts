import { browser } from 'wxt/browser';
import type { AjaxDataListObject } from '../../types';
import { cloneRules, conflictingRulePatchPaths, diffRules, ensureRuleIdentities, RULE_PROTOCOL_VERSION, type RuleMutation, type RuleMutationResult, type RuleSnapshot } from './ruleMutations';

let baseline: RuleSnapshot | undefined;

export class RuleConflictError extends Error {
  readonly snapshot: RuleSnapshot;
  readonly conflicts: string[];

  constructor(snapshot: RuleSnapshot, conflicts: string[] = []) {
    super('rule-conflict');
    this.snapshot = snapshot;
    this.conflicts = conflicts;
  }
}

export async function readRules(): Promise<RuleSnapshot> {
  const response = await browser.runtime.sendMessage({ type: 'ajaxTools_rules', version: RULE_PROTOCOL_VERSION, action: 'read' }) as { snapshot?: RuleSnapshot; error?: string } | undefined;
  if (!response?.snapshot || !Array.isArray(response.snapshot.list)) throw new Error(response?.error ?? 'rule-protocol-unavailable');
  baseline = cloneRules(response.snapshot);
  return cloneRules(response.snapshot);
}

export function cachedRuleSnapshot(): RuleSnapshot | undefined {
  return baseline ? cloneRules(baseline) : undefined;
}

export async function writeRules(list: AjaxDataListObject[], options: { base?: RuleSnapshot; replace?: boolean; operationId?: string } = {}): Promise<RuleSnapshot> {
  const base = options.base ?? baseline ?? await readRules();
  const desired = ensureRuleIdentities(list);
  const mutation: RuleMutation = {
    version: RULE_PROTOCOL_VERSION,
    operationId: options.operationId ?? crypto.randomUUID(),
    basedOnRevision: base.revision,
    patches: options.replace ? [] : diffRules(base.list, desired),
    ...(options.replace ? { replacement: desired } : {}),
  };
  const result = await browser.runtime.sendMessage({ type: 'ajaxTools_rules', action: 'mutate', mutation }) as RuleMutationResult | undefined;
  if (!result || result.operationId !== mutation.operationId) throw new Error('rule-result-unknown');
  if (result.status === 'conflict') throw new RuleConflictError(result.snapshot, conflictingRulePatchPaths(result.snapshot.list, mutation.patches));
  if (result.status === 'failed') throw new Error('rule-' + result.code);
  baseline = cloneRules(result.snapshot);
  return cloneRules(result.snapshot);
}
