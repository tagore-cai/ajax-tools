import type { AjaxDataListObject, DefaultInterfaceObject } from '../../types';
import type { CapturedExchangeSnapshot } from './capturedExchange';
import { capturedRuleDraft } from '../../utils/rules/capturedRuleDraft';
import { readRules, writeRules } from '../../utils/storage/ruleClient';
import { putEntry, removeEntry, removeUnreferencedRuleResources } from '../../utils/storage/responseCache';
import { binaryKeysOf } from '../../utils/rules/variant';
import { base64ToBlob } from '../../lib/ajaxInterceptor/utils/encoding';
import { t } from '../../utils/i18n';
import { planCapturedAdd, type CapturedAddDestination, type CapturedAddItemResult } from '../../utils/rules/capturedAddPlan';

export type PendingRule = CapturedExchangeSnapshot;

export async function commitCapturedDestinations(snapshots: CapturedExchangeSnapshot[], destinations: CapturedAddDestination[], expectedGroups: AjaxDataListObject[]): Promise<CapturedAddItemResult[]> {
  if (snapshots.length > 1 && destinations.length !== 1) throw new Error('batch-requires-one-group');
  const required = snapshots.filter((snapshot) => destinations.some((destination) => destination.choices.find((choice) => choice.captureId === snapshot.captureId)?.resolution !== 'skip'));
  const { rules, resourceKeys } = await prepareRules(required);
  const byCaptureId = new Map(required.map((snapshot, index) => [snapshot.captureId, rules[index]]));
  try {
    const base = await readRules();
    for (const destination of destinations) {
      if (!destination.groupId) continue;
      const expected = expectedGroups.find((group) => group.id === destination.groupId);
      const current = base.list.find((group) => group.id === destination.groupId);
      if (!expected || !current || JSON.stringify(expected) !== JSON.stringify(current)) throw new Error('stale-target');
    }
    const plan = planCapturedAdd(base.list, snapshots, destinations, snapshots.map((snapshot) => byCaptureId.get(snapshot.captureId)));
    if (!plan.ready) throw new Error('plan:' + plan.items.flatMap((item) => item.issues).join(','));
    if (plan.items.every((item) => item.action === 'duplicate' || item.action === 'skipped')) return plan.items;
    await writeRules(plan.list, { base, operation: { kind: snapshots.length > 1 ? 'captured-batch' : 'captured-add', summary: `${t('captureBatchHistorySummary')} · ${snapshots.length} / ${destinations.length}`, resourceKeys } });
    return plan.items;
  } finally {
    const current = await readRules().catch(() => undefined);
    if (current) await removeUnreferencedRuleResources(resourceKeys, new Set(current.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf))));
  }
}

async function prepareRules(snapshots: CapturedExchangeSnapshot[]): Promise<{ rules: DefaultInterfaceObject[]; resourceKeys: string[] }> {
  const rules = snapshots.map((snapshot) => capturedRuleDraft(snapshot, crypto.randomUUID()));
  const resourceKeys: string[] = [];
  try {
    for (const [index, snapshot] of snapshots.entries()) {
      const rule = rules[index]!;
      if (rule.language !== 'binary') continue;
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
