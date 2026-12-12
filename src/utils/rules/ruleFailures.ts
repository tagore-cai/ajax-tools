/**
 * 规则执行失败的汇总记录。
 *
 * 链路：pageScript 旁路上报 → content 节流合并 → background 按规则汇总 → 面板规则行显示「执行失败」。
 * 失败不会打断请求（已回滚或跳过），所以不进规则存储，也不参与规则版本：放在 storage.session，
 * 浏览器重启即清空；规则有任何保存时一并清空——配置改了，旧的失败现场就不再说明问题。
 */
import { browser } from 'wxt/browser';
import type { RuleFailure, RuleFailureRecord } from '../../types';

export const RULE_FAILURES_KEY = 'ajaxToolsRuleFailures';

/** 超过这个时间的失败记录不再展示：没有新失败就说明问题可能已经不在了 */
const FAILURE_TTL = 30 * 60 * 1000;

function failureRecords(value: unknown): Record<string, RuleFailureRecord> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, RuleFailureRecord>;
}

/** 读取当前有效的失败记录（按规则 key）。过期的不返回 */
export async function readRuleFailures(): Promise<Record<string, RuleFailureRecord>> {
  const stored = await browser.storage.session.get(RULE_FAILURES_KEY);
  const now = Date.now();
  const result: Record<string, RuleFailureRecord> = {};
  for (const [key, record] of Object.entries(failureRecords(stored[RULE_FAILURES_KEY]))) {
    if (record && typeof record.at === 'number' && now - record.at < FAILURE_TTL) {
      result[key] = record;
    }
  }
  return result;
}

/** 消息来自页面（经 content 转发），key 不可信：记录条数封顶，最旧的先丢 */
const MAX_FAILURE_RECORDS = 100;

/** background：合并一批失败。同一条规则累加次数，保留最后一次的现场 */
export async function mergeRuleFailures(failures: RuleFailure[]): Promise<void> {
  const current = failureRecords((await browser.storage.session.get(RULE_FAILURES_KEY))[RULE_FAILURES_KEY]);
  for (const failure of failures.slice(0, MAX_FAILURE_RECORDS)) {
    if (!failure || typeof failure.ruleKey !== 'string' || !failure.ruleKey) continue;
    const count = current[failure.ruleKey]?.count ?? 0;
    // 重新插入，让最近失败的规则排在最后
    delete current[failure.ruleKey];
    current[failure.ruleKey] = { ...failure, count: count + 1 };
  }
  const keys = Object.keys(current);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_FAILURE_RECORDS))) delete current[key];
  await browser.storage.session.set({ [RULE_FAILURES_KEY]: current });
}

export async function clearRuleFailures(): Promise<void> {
  await browser.storage.session.remove(RULE_FAILURES_KEY);
}
