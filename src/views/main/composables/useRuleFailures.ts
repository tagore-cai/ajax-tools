/** 规则执行失败：读一次当前记录，并跟随 background 的汇总变化。 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { RuleFailureRecord } from '../../../types';
import { readRuleFailures, RULE_FAILURES_KEY } from '../../../utils/rules/ruleFailures';
import { onSessionChanged } from '../../../utils/storage/sessionStorage';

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

  let unsubscribe: (() => void) | undefined;
  onMounted(() => {
    unsubscribe = onSessionChanged(onRuleFailuresChanged);
    onRuleFailuresChanged({ [RULE_FAILURES_KEY]: true });
  });
  onBeforeUnmount(() => unsubscribe?.());

  return { ruleFailures };
}
