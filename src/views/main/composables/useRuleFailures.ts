/** 规则执行失败：读一次当前记录，并跟随 background 的汇总变化。 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { RuleFailureRecord } from '../../../types';
import { readRuleFailures, RULE_FAILURES_KEY } from '../../../utils/rules/ruleFailures';
import { browser } from 'wxt/browser';

export function useRuleFailures() {
  const ruleFailures = ref<Record<string, RuleFailureRecord>>({});

  function onRuleFailuresChanged(changes: Record<string, unknown>): void {
    if (!(RULE_FAILURES_KEY in changes)) return;
    void readRuleFailures()
      .then((record) => {
        ruleFailures.value = record;
      })
      .catch(() => undefined);
  }

  onMounted(() => {
    browser.storage.session.onChanged.addListener(onRuleFailuresChanged);
    onRuleFailuresChanged({ [RULE_FAILURES_KEY]: true });
  });
  onBeforeUnmount(() => browser.storage.session.onChanged.removeListener(onRuleFailuresChanged));

  return { ruleFailures };
}
