<template>
  <div class="at-view-bar" data-testid="lane-view-bar">
    <div class="at-view-bar-start">
      <span class="at-view-label">
        <AppIcon name="split" :size="13" />
        <span>{{ t('laneViewMode') }}</span>
      </span>
      <div class="at-view-segments" role="group" :aria-label="t('laneViewMode')">
        <button
          v-for="option in options"
          :key="option.value"
          type="button"
          class="at-view-option"
          :class="{ 'is-active': value === option.value }"
          :aria-pressed="value === option.value"
          :title="option.tip"
          :data-lane-view-option="option.value"
          @click="emit('change', option.value)"
        >
          <AppIcon :name="option.icon" :size="13" />
          <span class="at-view-option-label-full">{{ option.label }}</span>
          <span class="at-view-option-label-short">{{ option.short }}</span>
        </button>
      </div>
    </div>
    <span class="at-view-note">{{ t('laneViewModeTip') }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { LaneView } from '../../../types';
import AppIcon from '../../../components/ui/AppIcon.vue';
import { t } from '../../../utils/i18n';

/**
 * 主面板顶部的全局视图切换条。
 *
 * 放在内容区上方而不是顶栏里：三段视图是理解当前列表的上下文，
 * 但操作频率低于搜索 / 添加；单独一行可以常驻且不挤压搜索框。
 */
defineProps<{
  value: LaneView;
}>();

const emit = defineEmits<{
  (e: 'change', value: LaneView): void;
}>();

const options = computed(() => [
  {
    value: 'both' as const,
    label: t('laneViewBoth'),
    short: t('laneViewBothShort'),
    tip: t('laneViewBothTip'),
    icon: 'split',
  },
  {
    value: 'request' as const,
    label: t('laneViewRequest'),
    short: t('laneViewRequestShort'),
    tip: t('laneViewRequestTip'),
    icon: 'code',
  },
  {
    value: 'response' as const,
    label: t('laneViewResponse'),
    short: t('laneViewResponseShort'),
    tip: t('laneViewResponseTip'),
    icon: 'layers',
  },
]);
</script>
