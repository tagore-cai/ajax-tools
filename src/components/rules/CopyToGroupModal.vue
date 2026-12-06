<template>
  <n-modal :show="show" preset="card" :title="sourceVariantId ? '复制响应到其他分组' : '复制整条规则到其他分组'" style="width:760px;max-width:96vw;" :mask-closable="!busy" :close-on-esc="!busy" :closable="!busy" @update:show="(value: boolean) => !value && emit('close')">
    <div class="at-copy-source">
      <b>{{ sourceGroup?.summaryText || '源分组' }}</b>
      <code>{{ sourceRule.matchMethod || '任意方法' }} · {{ sourceRule.request }}</code>
      <span v-if="sourceVariantId">{{ sourceVariant?.name || '未命名响应' }} · {{ sourceVariant?.conditions.length ? sourceVariant.conditions.length + ' 条条件' : '兜底响应' }}</span>
      <span v-else>{{ sourceVariants.length }} 个响应，包含兜底与停用项</span>
      <small>源规则保持不变；副本使用独立规则和响应标识。</small>
    </div>
    <label class="at-copy-field"><span>目标分组</span><n-select v-model:value="targetGroupId" :options="groupOptions" size="small" /></label>
    <div class="at-copy-mode">
      <n-radio-group v-model:value="mode">
        <n-radio value="copy-rule">创建独立完整规则</n-radio>
        <n-radio v-if="targetRuleOptions.length" value="merge-responses">合并响应到目标规则</n-radio>
        <n-radio v-if="sourceVariantId" value="copy-variant" :disabled="!targetRuleOptions.length">只复制这个变体</n-radio>
      </n-radio-group>
    </div>
    <label v-if="mode !== 'copy-rule'" class="at-copy-field"><span>目标规则</span><n-select v-model:value="targetRuleKey" :options="targetRuleOptions" size="small" /></label>
    <div v-if="mode === 'copy-rule' && overlappingRules.length" class="at-copy-warning">
      <b>目标分组存在可能重叠的规则</b>
      <span>新副本将保持源规则的启用状态。请检查两条规则的执行顺序和页面范围。</span>
    </div>
    <div v-if="previewPlan" class="at-copy-plan">
      <div v-if="previewPlan.issues.some((issue) => issue === 'parent-mismatch' || issue === 'missing-source-variant' || issue === 'ambiguous-condition-conflict')" class="at-copy-warning">
        <b>{{ issueText(previewPlan.issues[0]!) }}</b>
        <template v-if="previewPlan.issues.includes('parent-mismatch')">
          <span>源与目标的接口、规则筛选、页面范围或请求改写有差异。合并整个响应集会改变行为；单个变体可以按目标规则的限制生效。</span>
          <label v-if="mode === 'copy-variant'" class="at-copy-ack"><input v-model="acknowledgeParentMismatch" type="checkbox" /> 我确认副本按目标规则的上层配置生效</label>
        </template>
      </div>
      <div v-if="previewPlan.issues.includes('fallback-conflict')" class="at-copy-fallback">
        <span>目标已有兜底。选择本次处理：</span>
        <n-radio-group v-model:value="fallbackAction">
          <n-radio value="keep-target">保留目标兜底</n-radio>
          <n-radio value="replace-target">使用源兜底</n-radio>
          <n-radio value="disabled-source">源兜底保存为停用备选</n-radio>
        </n-radio-group>
      </div>
      <div v-if="previewPlan.issues.includes('same-condition-response')" class="at-copy-fallback">
        <span>源与目标条件相同、响应不同。选择此响应的处理：</span>
        <n-radio-group v-model:value="conflictAction">
          <n-radio value="update">更新目标响应</n-radio>
          <n-radio value="disabled">新增停用备选</n-radio>
        </n-radio-group>
      </div>
      <div v-if="previewPlan.issues.length && !previewPlan.issues.includes('fallback-conflict') && !previewPlan.issues.includes('same-condition-response') && !previewPlan.issues.includes('parent-mismatch') && !previewPlan.issues.includes('ambiguous-condition-conflict')" class="at-copy-warning">
        <b>{{ issueText(previewPlan.issues[0]!) }}</b>
      </div>
      <div v-if="!previewPlan.issues.length" class="at-copy-counts">新增 {{ previewPlan.added }} · 更新 {{ previewPlan.updated }} · 跳过 {{ previewPlan.skipped }}</div>
      <p v-if="previewPlan.action === 'skipped'">目标已有相同规则或响应，不会重复写入。</p>
    </div>
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" :disabled="busy" @click="emit('close')">取消</n-button>
        <n-button size="small" type="primary" :loading="busy" :disabled="!canSubmit" @click="submit">{{ mode === 'copy-rule' ? '复制规则' : '确认合并' }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../types';
import { normalizeRule } from '../../utils/rules/variant';
import { planRuleCopy, type RuleCopyFallbackAction, type RuleCopyMode } from '../../utils/rules/ruleCopyPlan';

const props = defineProps<{ show: boolean; groups: AjaxDataListObject[]; sourceGroupId: string; sourceRule: DefaultInterfaceObject; sourceVariantId?: string; preferredTargetGroupId?: string; busy?: boolean }>();
const emit = defineEmits<{
  (event: 'close'): void;
  (event: 'confirm', value: { targetGroupId: string; targetRuleKey?: string; mode: RuleCopyMode; fallbackAction?: RuleCopyFallbackAction; conflictAction?: 'update' | 'disabled'; acknowledgeParentMismatch: boolean }): void;
}>();

const targetGroupId = ref('');
const targetRuleKey = ref('');
const mode = ref<RuleCopyMode>('copy-rule');
const fallbackAction = ref<RuleCopyFallbackAction>();
const conflictAction = ref<'update' | 'disabled'>();
const acknowledgeParentMismatch = ref(false);
const sourceGroup = computed(() => props.groups.find((group) => group.id === props.sourceGroupId));
const sourceVariants = computed(() => normalizeRule(props.sourceRule).responses);
const sourceVariant = computed(() => sourceVariants.value.find((variant) => variant.id === props.sourceVariantId));
const groupOptions = computed(() => props.groups.filter((group) => group.id !== props.sourceGroupId).map((group) => ({ label: group.summaryText || '未命名分组', value: group.id! })));
const targetGroup = computed(() => props.groups.find((group) => group.id === targetGroupId.value));
const targetRuleOptions = computed(() => (targetGroup.value?.interfaceList ?? []).map((rule) => ({ label: `${rule.alias || rule.requestDes || rule.request} · ${rule.matchMethod || '任意方法'}`, value: rule.key })));
const overlappingRules = computed(() => (targetGroup.value?.interfaceList ?? []).filter((rule) => rule.matchMethod === props.sourceRule.matchMethod && (rule.request === props.sourceRule.request || rule.sourceUrl && props.sourceRule.sourceUrl === rule.sourceUrl)));
const plan = computed(() => {
  if (!targetGroup.value) return undefined;
  return planRuleCopy({ sourceGroup: sourceGroup.value ?? { summaryText: '', interfaceList: [], collapseActiveKeys: [], headerClass: '' }, sourceRule: props.sourceRule, sourceVariantId: props.sourceVariantId, targetGroup: targetGroup.value, targetRuleKey: targetRuleKey.value || undefined, mode: mode.value, fallbackAction: fallbackAction.value, conflictAction: conflictAction.value, acknowledgeParentMismatch: acknowledgeParentMismatch.value });
});
const previewPlan = computed(() => {
  if (plan.value?.issues.includes('fallback-conflict') && fallbackAction.value) {
    return planRuleCopy({ sourceGroup: sourceGroup.value!, sourceRule: props.sourceRule, sourceVariantId: props.sourceVariantId, targetGroup: targetGroup.value!, targetRuleKey: targetRuleKey.value || undefined, mode: mode.value, fallbackAction: fallbackAction.value, conflictAction: conflictAction.value, acknowledgeParentMismatch: acknowledgeParentMismatch.value });
  }
  if (plan.value?.issues.includes('same-condition-response') && conflictAction.value) {
    return planRuleCopy({ sourceGroup: sourceGroup.value!, sourceRule: props.sourceRule, sourceVariantId: props.sourceVariantId, targetGroup: targetGroup.value!, targetRuleKey: targetRuleKey.value || undefined, mode: mode.value, fallbackAction: fallbackAction.value, conflictAction: conflictAction.value, acknowledgeParentMismatch: acknowledgeParentMismatch.value });
  }
  return plan.value;
});
const canSubmit = computed(() => {
  const issues = previewPlan.value?.issues ?? [];
  const unresolved = issues.some((issue) => issue === 'missing-source-variant' || issue === 'ambiguous-condition-conflict')
    || issues.includes('parent-mismatch') && !(mode.value === 'copy-variant' && acknowledgeParentMismatch.value);
  const needsFallback = issues.includes('fallback-conflict') && !fallbackAction.value;
  const needsConflict = issues.includes('same-condition-response') && !conflictAction.value;
  return !!targetGroup.value && !unresolved && !needsFallback && !needsConflict && (!issues.includes('parent-mismatch') || mode.value === 'copy-variant' && acknowledgeParentMismatch.value) && (mode.value === 'copy-rule' || !!targetRuleKey.value);
});

watch(() => [props.show, props.groups, props.sourceGroupId] as const, ([show]) => {
  if (!show) return;
  targetGroupId.value = groupOptions.value.find((option) => option.value === props.preferredTargetGroupId)?.value ?? groupOptions.value[0]?.value ?? '';
  targetRuleKey.value = '';
  mode.value = props.sourceVariantId && (targetGroup.value?.interfaceList.length ?? 0) > 0 ? 'copy-variant' : 'copy-rule';
  fallbackAction.value = undefined;
  conflictAction.value = undefined;
  acknowledgeParentMismatch.value = false;
}, { immediate: true });
watch(targetGroupId, () => {
  targetRuleKey.value = '';
  fallbackAction.value = undefined;
  conflictAction.value = undefined;
  acknowledgeParentMismatch.value = false;
});
watch(targetRuleKey, () => { fallbackAction.value = undefined; conflictAction.value = undefined; });
watch(mode, () => { fallbackAction.value = undefined; conflictAction.value = undefined; acknowledgeParentMismatch.value = false; });
watch(() => plan.value?.issues, (issues) => {
  if (!issues?.includes('fallback-conflict')) fallbackAction.value = undefined;
});

function issueText(issue: string): string {
  const text: Record<string, string> = {
    'missing-source-variant': '源响应已不存在，请重新打开复制操作。',
    'parent-mismatch': '目标规则的接口或上层配置不同，不能安全合并。',
    'same-condition-response': '存在相同条件但响应内容不同，需先逐项选择更新或停用备选。',
    'fallback-conflict': '目标规则已有不同兜底响应。',
    'missing-fallback-choice': '请选择兜底处理方式。',
    'ambiguous-condition-conflict': '存在多个相同条件响应，需指定目标项。',
  };
  return text[issue] ?? issue;
}

function submit(): void {
  if (!canSubmit.value) return;
  emit('confirm', { targetGroupId: targetGroupId.value, targetRuleKey: mode.value === 'copy-rule' ? undefined : targetRuleKey.value, mode: mode.value, fallbackAction: fallbackAction.value, conflictAction: conflictAction.value, acknowledgeParentMismatch: acknowledgeParentMismatch.value });
}
</script>

<style lang="scss">
.at-copy-source, .at-copy-warning { display: grid; gap: 6px; padding: 12px; border: 1px solid var(--at-border); border-radius: 8px; background: var(--at-surface-2); overflow-wrap: anywhere; }
.at-copy-warning { margin-top: 12px; border-color: var(--at-warning); }
.at-copy-field { display: block; margin-top: 14px; }
.at-copy-field > span { display: block; margin-bottom: 6px; }
.at-copy-mode { margin-top: 14px; }
.at-copy-mode .n-radio-group, .at-copy-fallback .n-radio-group { display: flex; flex-direction: column; gap: 8px; }
.at-copy-plan { margin-top: 14px; }
.at-copy-counts { padding: 10px 0; font-weight: 600; }
.at-copy-fallback { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--at-warning); border-radius: 8px; }
.at-copy-ack { display: flex; align-items: flex-start; gap: 8px; }
.at-copy-ack input { margin-top: 3px; accent-color: var(--at-accent); }
</style>
