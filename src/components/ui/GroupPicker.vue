<template>
  <div class="at-group-picker">
    <n-select
      size="small"
      class="at-group-picker-select"
      :value="selectedValue"
      :options="options"
      :disabled="disabled"
      @update:value="onChange"
    />
    <n-input
      v-if="modelValue.target === -1"
      size="small"
      class="at-group-picker-name"
      :value="modelValue.name"
      :placeholder="t('groupName')"
      :disabled="disabled"
      @update:value="onName"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue';
import type { AjaxDataListObject } from '../../types';
import { t } from '../../utils/i18n';

/**
 * 目标分组选择器：已有分组下拉 + 「新建分组」（就地输入名称）。
 * 统一用于 HAR / JSON 导入、U-Network 单条与批量添加。
 */
export interface GroupTarget {
  /** >=0 已有分组下标；-1 新建；-2 保留文件里的分组结构（仅导入时） */
  target: number;
  groupId?: string;
  name: string;
}

const props = withDefaults(
  defineProps<{
    groups: AjaxDataListObject[];
    modelValue: GroupTarget;
    allowKeepFile?: boolean;
    disabled?: boolean;
  }>(),
  { allowKeepFile: false, disabled: false },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: GroupTarget): void;
}>();

const options = computed(() => {
  const list: { label: string; value: string | number }[] = [];
  if (props.allowKeepFile) {
    list.push({ label: t('keepFileGroups'), value: -2 });
  }
  props.groups.forEach((group, index) => {
    list.push({ label: group.summaryText || '#' + (index + 1), value: group.id ?? index });
  });
  list.push({ label: '＋ ' + t('importToNewGroup'), value: -1 });
  return list;
});

const selectedValue = computed(() => props.modelValue.groupId ?? props.modelValue.target);
watch(
  () => [props.modelValue, props.groups] as const,
  () => {
    if (props.modelValue.target < 0 || props.modelValue.groupId) return;
    const groupId = props.groups[props.modelValue.target]?.id;
    if (groupId) {
      emit('update:modelValue', { ...props.modelValue, groupId });
    }
  },
  { immediate: true },
);

function onChange(value: string | number): void {
  const target = typeof value === 'string' ? props.groups.findIndex((group) => group.id === value) : value;
  emit('update:modelValue', { ...props.modelValue, target, groupId: typeof value === 'string' ? value : undefined });
}
function onName(name: string): void {
  emit('update:modelValue', { ...props.modelValue, name });
}
</script>
