<script setup lang="ts">
import { computed } from 'vue';
import type { AjaxDataListObject } from '../../types';
import { t } from '../../utils/i18n';

/**
 * 目标分组选择器：已有分组下拉 + 「新建分组」（就地输入名称）。
 * 统一用于 HAR / JSON 导入、U-Network 单条与批量添加。
 */
export interface GroupTarget {
  /** >=0 已有分组下标；-1 新建；-2 保留文件里的分组结构（仅导入时） */
  target: number;
  name: string;
}

const props = withDefaults(defineProps<{
  groups: AjaxDataListObject[];
  modelValue: GroupTarget;
  allowKeepFile?: boolean;
  disabled?: boolean;
}>(), { allowKeepFile: false, disabled: false });

const emit = defineEmits<{
  (e: 'update:modelValue', value: GroupTarget): void;
}>();

const options = computed(() => {
  const list: { label: string; value: number }[] = [];
  if (props.allowKeepFile) list.push({ label: t('keepFileGroups'), value: -2 });
  props.groups.forEach((group, index) => {
    list.push({ label: group.summaryText || '#' + (index + 1), value: index });
  });
  list.push({ label: '＋ ' + t('importToNewGroup'), value: -1 });
  return list;
});

function onChange(target: number): void {
  emit('update:modelValue', { ...props.modelValue, target });
}
function onName(name: string): void {
  emit('update:modelValue', { ...props.modelValue, name });
}
</script>

<template>
  <div class="at-group-picker">
    <n-select
      size="small"
      class="at-group-picker-select"
      :value="modelValue.target"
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
