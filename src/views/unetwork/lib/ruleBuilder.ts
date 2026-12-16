import type { AjaxDataListObject, DefaultInterfaceObject, RequestScheme } from '../../../types';
import type { CapturedExchangeSnapshot } from '../../../utils/capture/capturedExchange';
import { capturedRuleDraft } from '../../../utils/rules/capturedRuleDraft';
import { readRules, writeRules } from '../../../utils/storage/ruleClient';
import { putEntry, removeEntry, removeUnreferencedRuleResources } from '../../../utils/storage/responseCache';
import { binaryKeysOf } from '@ajax-tools/rule-engine';
import { base64ToBlob } from '@ajax-tools/interceptor-core';
import { t } from '../../../utils/i18n';
import {
  planCapturedAdd,
  type CapturedAddDestination,
  type CapturedAddItemResult,
} from '../../../utils/rules/capturedAddPlan';
import { createLanes } from '@ajax-tools/rule-engine';
import { defaultInterface } from '@ajax-tools/rule-engine';
import { cloneRules } from '../../../utils/storage/ruleMutations';
import { debugLog, debugError, describeError } from '../../../utils/debug';

export type PendingRule = CapturedExchangeSnapshot;

export async function commitCapturedDestinations(
  snapshots: CapturedExchangeSnapshot[],
  destinations: CapturedAddDestination[],
  expectedGroups: AjaxDataListObject[],
): Promise<CapturedAddItemResult[]> {
  if (snapshots.length > 1 && destinations.length !== 1) throw new Error('batch-requires-one-group');
  const required = snapshots.filter((snapshot) =>
    destinations.some(
      (destination) =>
        destination.choices.find((choice) => choice.captureId === snapshot.captureId)?.resolution !== 'skip',
    ),
  );
  const { rules, resourceKeys } = await prepareRules(required);
  debugLog('prepareRules', '生成规则:', rules.map((r) => ({ key: r.key, binaryKey: r.binaryKey })), '资源key:', resourceKeys);
  const byCaptureId = new Map(required.map((snapshot, index) => [snapshot.captureId, rules[index]]));
  try {
    const base = await readRules();
    debugLog('readRules', '基线 group 数:', base.list.length, 'revision:', base.revision);
    for (const destination of destinations) {
      if (!destination.groupId) continue;
      const expected = expectedGroups.find((group) => group.id === destination.groupId);
      const current = base.list.find((group) => group.id === destination.groupId);
      debugLog('stale-check', {
        groupId: destination.groupId,
        hasExpected: !!expected,
        hasCurrent: !!current,
        expectedId: expected?.id,
        currentId: current?.id,
        equal: expected && current ? JSON.stringify(expected) === JSON.stringify(current) : null,
      });
      if (!expected || !current || JSON.stringify(expected) !== JSON.stringify(current)) {
        throw new Error('stale-target');
      }
    }
    const plan = planCapturedAdd(
      base.list,
      snapshots,
      destinations,
      snapshots.map((snapshot) => byCaptureId.get(snapshot.captureId)),
    );
    debugLog('planCapturedAdd', 'ready:', plan.ready, 'items:', plan.items.map((i) => ({ action: i.action, issues: i.issues })));
    if (!plan.ready) throw new Error('plan:' + plan.items.flatMap((item) => item.issues).join(','));
    if (plan.items.every((item) => item.action === 'duplicate' || item.action === 'skipped')) return plan.items;
    debugLog('writeRules', '准备写入, resourceKeys:', resourceKeys, 'group 数:', plan.list.length);
    await writeRules(plan.list, {
      base,
      operation: {
        kind: snapshots.length > 1 ? 'captured-batch' : 'captured-add',
        summary: `${t('captureBatchHistorySummary')} · ${snapshots.length} / ${destinations.length}`,
        resourceKeys,
      },
    });
    debugLog('writeRules', '写入成功');
    return plan.items;
  } catch (error) {
    debugError('commitCapturedDestinations', '抛错:', describeError(error));
    throw error;
  } finally {
    const current = await readRules().catch(() => undefined);
    if (current) {
      await removeUnreferencedRuleResources(
        resourceKeys,
        new Set(current.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf))),
      );
    }
  }
}

async function prepareRules(
  snapshots: CapturedExchangeSnapshot[],
): Promise<{ rules: DefaultInterfaceObject[]; resourceKeys: string[] }> {
  const rules = snapshots.map((snapshot) => capturedRuleDraft(snapshot, crypto.randomUUID()));
  const resourceKeys: string[] = [];
  try {
    for (const [index, snapshot] of snapshots.entries()) {
      const rule = rules[index]!;
      if (rule.responses![0]!.language !== 'binary') continue;
      const key = 'bin-' + crypto.randomUUID();
      const mime = snapshot.response.mime || 'application/octet-stream';
      const blob = base64ToBlob(snapshot.response.text!, mime);
      const binaryMeta = { name: `capture-${index + 1}.bin`, size: blob.size, mime };
      await putEntry<'blob'>({
        key,
        type: 'blob',
        blob,
        hostname: new URL(snapshot.request.url).hostname,
        ruleKey: rule.key,
        mime,
        url: snapshot.request.url,
      });
      resourceKeys.push(key);
      rule.binaryKey = key;
      rule.binaryMeta = binaryMeta;
      rule.responses![0]!.binaryKey = key;
      rule.responses![0]!.binaryMeta = binaryMeta;
    }
    // 规则级的二进制字段不再使用，文件引用只挂在响应方案上
    for (const rule of rules) {
      delete rule.binaryKey;
      delete rule.binaryMeta;
    }
    return { rules, resourceKeys };
  } catch (error) {
    await Promise.allSettled(resourceKeys.map((key) => removeEntry(key)));
    throw error;
  }
}

export interface RequestSchemeCommit {
  /** 追加到已有父规则：只新增方案，不改父规则本身 */
  targetRuleKey?: string;
  /** 新建父规则时放进哪个分组；找不到就按 newGroupName 新建 */
  groupId?: string;
  /** 目标分组打开时的快照；提交前检查它是否已被其它面板修改 */
  expectedGroup?: AjaxDataListObject;
  newGroupName?: string;
  /** 新建父规则的匹配范围 */
  match: Pick<DefaultInterfaceObject, 'matchMethod' | 'matchType' | 'request' | 'pageUrlFilter'>;
  scheme: RequestScheme;
}

export interface RequestSchemeCommitResult {
  ruleKey: string;
  /** true = 新建了父规则 */
  created: boolean;
  groupName: string;
}

/**
 * 从捕获创建请求改写方案。
 * 新父规则只带这一个请求方案、响应区没有方案；追加到已有父规则时保留它的全部响应配置。
 * 保存不重放任何请求：只是把方案写进规则。
 */
export async function commitRequestScheme(commit: RequestSchemeCommit): Promise<RequestSchemeCommitResult> {
  const base = await readRules();
  const list = cloneRules(base.list);
  if (commit.targetRuleKey) {
    for (const group of list) {
      const rule = group.interfaceList.find((entry) => entry.key === commit.targetRuleKey);
      if (!rule) continue;
      const expectedGroup = commit.expectedGroup;
      if (
        !expectedGroup ||
        expectedGroup.id !== group.id ||
        JSON.stringify(expectedGroup) !== JSON.stringify(base.list.find((entry) => entry.id === group.id))
      ) {
        throw new Error('stale-target');
      }
      rule.lanes = rule.lanes ?? createLanes();
      rule.lanes.request.schemes = [
        ...(Array.isArray(rule.lanes.request.schemes) ? rule.lanes.request.schemes : []),
        cloneRules(commit.scheme),
      ];
      group.collapsed = false;
      group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, rule.key])];
      await writeRules(list, {
        base,
        operation: {
          kind: 'captured-add',
          summary: `${t('rwSaved')} · ${rule.alias || rule.requestDes || rule.request}`,
          resourceKeys: [],
        },
      });
      return { ruleKey: rule.key, created: false, groupName: group.summaryText };
    }
    throw new Error('stale-target');
  }
  let group = list.find((entry) => entry.id === commit.groupId);
  if (
    commit.groupId &&
    (!group ||
      !commit.expectedGroup ||
      JSON.stringify(commit.expectedGroup) !== JSON.stringify(base.list.find((entry) => entry.id === group?.id)))
  ) {
    throw new Error('stale-target');
  }
  if (!group) {
    group = {
      id: crypto.randomUUID(),
      summaryText: commit.newGroupName?.trim() || t('newGroupName'),
      headerClass: 'ajax-tools-color-blue',
      collapseActiveKeys: [],
      collapsed: false,
      interfaceList: [],
    };
    list.push(group);
  }
  const rule: DefaultInterfaceObject = {
    ...defaultInterface(),
    key: crypto.randomUUID(),
    ...commit.match,
    alias: commit.match.matchMethod
      ? `${commit.match.matchMethod} ${ruleAliasPath(commit.match.request)}`.slice(0, 160)
      : ruleAliasPath(commit.match.request),
    requestDes: ruleAliasPath(commit.match.request),
  };
  rule.lanes = { request: { enabled: true, schemes: [cloneRules(commit.scheme)] }, response: { enabled: true } };
  group.interfaceList.push(rule);
  group.collapsed = false;
  group.collapseActiveKeys = [...new Set([...group.collapseActiveKeys, rule.key])];
  await writeRules(list, {
    base,
    operation: { kind: 'captured-add', summary: `${t('rwSaved')} · ${rule.alias}`, resourceKeys: [] },
  });
  return { ruleKey: rule.key, created: true, groupName: group.summaryText };
}

/** 行头展示用的路径：匹配范围是正则时原样显示，否则尽量显示 pathname */
function ruleAliasPath(request: string): string {
  try {
    return new URL(request).pathname;
  } catch {
    return request;
  }
}
