import type { AjaxDataListObject, DefaultInterfaceObject, RuleFilter } from '../../types';
import type { CapturedExchangeSnapshot } from './capturedExchange';
import { capturedRuleDraft } from '../../utils/rules/capturedRuleDraft';
import { readRules, writeRules } from '../../utils/storage/ruleClient';
import { cloneRules } from '../../utils/storage/ruleMutations';
import { putEntry, removeEntry, removeUnreferencedRuleResources } from '../../utils/storage/responseCache';
import { binaryKeysOf } from '../../utils/rules/variant';
import { base64ToBlob } from '../../lib/ajaxInterceptor/utils/encoding';
import { t } from '../../utils/i18n';
import type { GroupTarget } from '../ui/GroupPicker.vue';
import { planResponseAddition, type ResponseResolution } from '../../utils/rules/responsePlan';

export type PendingRule = CapturedExchangeSnapshot;

export function pathOfUrl(url: string): string {
  try { return new URL(url).pathname; } catch { return url.split('?')[0] ?? url; }
}

async function prepareRules(snapshots: CapturedExchangeSnapshot[]): Promise<{ rules: DefaultInterfaceObject[]; resourceKeys: string[] }> {
  const rules = snapshots.map((snapshot) => capturedRuleDraft(snapshot, crypto.randomUUID()));
  const resourceKeys: string[] = [];
  try {
    for (const [index, snapshot] of snapshots.entries()) {
      if (!snapshot.response.isBase64) continue;
      const rule = rules[index]!;
      const key = 'bin-' + crypto.randomUUID();
      const mime = snapshot.response.mime || 'application/octet-stream';
      const blob = base64ToBlob(snapshot.response.text!, mime);
      const binaryMeta = { name: `capture-${index + 1}.bin`, size: blob.size, mime };
      await putEntry<'blob'>({ key, type: 'blob', blob, hostname: new URL(snapshot.request.url).hostname, ruleKey: rule.key, mime, url: snapshot.request.url });
      resourceKeys.push(key);
      rule.binaryKey = key;
      rule.binaryMeta = binaryMeta;
      rule.responses![0]!.binaryKey = key;
      rule.responses![0]!.binaryMeta = binaryMeta;
    }
    return { rules, resourceKeys };
  } catch (error) {
    await Promise.allSettled(resourceKeys.map((key) => removeEntry(key)));
    throw error;
  }
}

export async function commitBatchAdd(snapshots: CapturedExchangeSnapshot[], target: GroupTarget, expectedGroups?: AjaxDataListObject[], conditions?: RuleFilter[][]): Promise<AjaxDataListObject[]> {
  if (!snapshots.length) return [];
  const { rules, resourceKeys } = await prepareRules(snapshots);
  for (const [index, rule] of rules.entries()) {
    if (conditions?.[index]) rule.responses![0]!.conditions = cloneRules(conditions[index]!);
  }
  let publishing = false;
  try {
    const state = await readRules();
    const list = cloneRules(state.list);
    if (target.target >= 0) {
      const expected = target.groupId ? expectedGroups?.find((group) => group.id === target.groupId) : expectedGroups?.[target.target];
      const groupId = target.groupId ?? expected?.id;
      const group = list.find((entry) => entry.id === groupId);
      if (!group || expected && JSON.stringify(group) !== JSON.stringify(expected)) throw new Error('stale-target');
      group.collapsed = false;
      group.interfaceList.push(...rules);
      group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, ...rules.map((rule) => rule.key)])];
    } else if (target.target === -1) {
      list.push({ summaryText: target.name.trim() || t('newGroupName'), collapsed: false, collapseActiveKeys: rules.map((rule) => rule.key), headerClass: 'ajax-tools-color-blue', interfaceList: rules });
    } else throw new Error('invalid-target');
    publishing = true;
    return (await writeRules(list, { base: state, operation: { kind: 'captured-batch', summary: `${t('captureBatchHistorySummary')} · ${snapshots.length}`, resourceKeys } })).list;
  } catch (error) {
    if (!publishing) await Promise.allSettled(resourceKeys.map((key) => removeEntry(key)));
    throw error;
  }
}

export function commitAddRule(snapshot: PendingRule, target: GroupTarget, expectedGroups: AjaxDataListObject[], conditions: RuleFilter[] = []): Promise<AjaxDataListObject[]> {
  return commitBatchAdd([snapshot], target, expectedGroups, [conditions]);
}

export async function commitCapturedPlan(input: {
  snapshot: CapturedExchangeSnapshot;
  targetGroupId: string;
  expectedGroup: AjaxDataListObject;
  targetRuleKey?: string;
  conditions: RuleFilter[];
  resolution?: ResponseResolution;
  acknowledgeUnknown?: boolean;
}): Promise<{ list: AjaxDataListObject[]; action: string }> {
  const { rules, resourceKeys } = await prepareRules([input.snapshot]);
  let committed = false;
  try {
    const base = await readRules();
    const list = cloneRules(base.list);
    const group = list.find((entry) => entry.id === input.targetGroupId);
    if (!group || JSON.stringify(group) !== JSON.stringify(input.expectedGroup)) throw new Error('stale-target');
    if (!input.targetRuleKey) {
      const rule = rules[0]!;
      rule.responses![0]!.conditions = cloneRules(input.conditions);
      rule.responses![0]!.conditionMode = 'all';
      group.interfaceList.push(rule);
      group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, rule.key])];
      group.collapsed = false;
      const result = await writeRules(list, { base, operation: { kind: 'captured-add', summary: t('captureAddHistorySummary'), resourceKeys } });
      committed = true;
      return { list: result.list, action: 'created-rule' };
    }
    const target = group.interfaceList.find((rule) => rule.key === input.targetRuleKey);
    if (!target) throw new Error('stale-target');
    const plan = planResponseAddition({ group, rule: target, draft: { ...rules[0]!.responses![0]!, conditions: cloneRules(input.conditions), conditionMode: 'all' }, snapshot: input.snapshot, resolution: input.resolution, acknowledgeUnknown: input.acknowledgeUnknown });
    if (plan.issues.length) throw new Error('plan:' + plan.issues.join(','));
    if (plan.action === 'duplicate' || plan.action === 'skipped') {
      committed = true;
      return { list: base.list, action: plan.action };
    }
    group.interfaceList[group.interfaceList.findIndex((rule) => rule.key === input.targetRuleKey)] = plan.rule;
    group.collapsed = false;
    group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, target.key])];
    const result = await writeRules(list, { base, operation: { kind: 'captured-add', summary: t('captureAddHistorySummary'), resourceKeys } });
    committed = true;
    return { list: result.list, action: plan.action };
  } finally {
    if (!committed) {
      const current = await readRules().catch(() => undefined);
      if (current) await removeUnreferencedRuleResources(resourceKeys, new Set(current.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf))));
    }
  }
}
