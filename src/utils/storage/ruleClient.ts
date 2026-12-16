import { browser } from 'wxt/browser';
import type { AjaxDataListObject } from '../../types';
import {
  cloneRules,
  conflictingRulePatchPaths,
  diffRules,
  ensureRuleIdentities,
  RULE_PROTOCOL_VERSION,
  type RuleMutation,
  type RuleMutationResult,
  type RuleSnapshot,
} from './ruleMutations';
import { getRuleOperation, listRuleOperations, type RuleOperationRecord } from './responseCache';
import { dropLegacyRules } from '@ajax-tools/rule-engine';
import { t } from '../i18n';
import { debugLog } from '../debug';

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
  const response = (await browser.runtime.sendMessage({
    type: 'ajaxTools_rules',
    version: RULE_PROTOCOL_VERSION,
    action: 'read',
  })) as { snapshot?: RuleSnapshot; error?: string } | undefined;
  if (!response?.snapshot || !Array.isArray(response.snapshot.list)) {
    throw new Error(response?.error ?? 'rule-protocol-unavailable');
  }
  baseline = cloneRules(response.snapshot);
  return cloneRules(response.snapshot);
}

export function cachedRuleSnapshot(): RuleSnapshot | undefined {
  return baseline ? cloneRules(baseline) : undefined;
}

export async function writeRules(
  list: AjaxDataListObject[],
  options: {
    base?: RuleSnapshot;
    replace?: boolean;
    operationId?: string;
    operation?: Pick<RuleOperationRecord, 'kind' | 'summary' | 'resourceKeys'>;
  } = {},
): Promise<RuleSnapshot> {
  const base = options.base ?? baseline ?? (await readRules());
  // 旧结构的规则不落库：任何写入路径（导入、恢复备份、批量添加）都在这里收敛到新模型
  const desired = ensureRuleIdentities(dropLegacyRules(list).list);
  const journalPatches = diffRules(base.list, desired);
  const resourceKeys = new Set(options.operation?.resourceKeys ?? []);
  const collectResources = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(collectResources);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'binaryKey' && typeof item === 'string') {
        resourceKeys.add(item);
      } else {
        collectResources(item);
      }
    }
  };
  collectResources(journalPatches);
  const mutation: RuleMutation = {
    version: RULE_PROTOCOL_VERSION,
    operationId: options.operationId ?? crypto.randomUUID(),
    basedOnRevision: base.revision,
    patches: options.replace ? [] : journalPatches,
    ...(options.replace ? { replacement: desired } : {}),
    ...(options.operation
      ? {
          history: {
            kind: options.operation.kind,
            summary: options.operation.summary,
            resourceKeys: [...resourceKeys],
          },
        }
      : {}),
  };
  debugLog('ruleClient.mutate', {
    operationId: mutation.operationId,
    basedOnRevision: mutation.basedOnRevision,
    patchCount: mutation.patches?.length,
    replacement: !!mutation.replacement,
    history: mutation.history ? { kind: mutation.history.kind, resourceKeys: mutation.history.resourceKeys } : null,
  });
  let result = (await browser.runtime.sendMessage({ type: 'ajaxTools_rules', action: 'mutate', mutation })) as
    RuleMutationResult | undefined;
  debugLog('ruleClient.mutate', '后台响应:', result ? { status: result.status, code: (result as { code?: string }).code, operationId: result.operationId } : result);
  if (
    result?.status === 'failed' &&
    result.code === 'history-budget' &&
    mutation.history &&
    window.confirm(t('operationBudgetConfirm'))
  ) {
    mutation.history.allowWithoutUndo = true;
    result = (await browser.runtime.sendMessage({ type: 'ajaxTools_rules', action: 'mutate', mutation })) as
      RuleMutationResult | undefined;
  }
  if (!result || result.operationId !== mutation.operationId) throw new Error('rule-result-unknown');
  if (result.status === 'conflict') {
    throw new RuleConflictError(result.snapshot, conflictingRulePatchPaths(result.snapshot.list, mutation.patches));
  }
  if (result.status === 'failed') throw new Error('rule-' + result.code);
  baseline = cloneRules(result.snapshot);
  return cloneRules(result.snapshot);
}

export async function undoRuleOperation(operationId: string): Promise<RuleSnapshot> {
  const operation = await getRuleOperation(operationId);
  if (!operation) throw new Error('operation-not-found');
  if (operation.status === 'undone') return readRules();
  if (operation.status !== 'committed' || operation.expiresAt <= Date.now() || !operation.patches.length) {
    throw new Error('operation-not-undoable');
  }
  const current = await readRules();
  const mutation: RuleMutation = {
    version: RULE_PROTOCOL_VERSION,
    operationId: `undo:${operation.id}`,
    basedOnRevision: current.revision,
    patches: [],
    undo: { id: operation.id },
  };
  const result = (await browser.runtime.sendMessage({ type: 'ajaxTools_rules', action: 'mutate', mutation })) as
    RuleMutationResult | undefined;
  if (!result || result.operationId !== mutation.operationId) throw new Error('rule-result-unknown');
  if (result.status === 'conflict') throw new RuleConflictError(result.snapshot, operation.conflictPaths ?? []);
  if (result.status === 'failed') throw new Error('rule-' + result.code);
  baseline = cloneRules(result.snapshot);
  return cloneRules(result.snapshot);
}

export async function recentRuleOperations(): Promise<RuleOperationRecord[]> {
  await readRules();
  return listRuleOperations();
}
