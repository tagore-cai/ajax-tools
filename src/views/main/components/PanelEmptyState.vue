<template>
  <div class="at-empty" :class="variantClass">
    <div class="at-empty-icon"><AppIcon :name="icon" :size="22" /></div>
    <h3>{{ title }}</h3>
    <p>{{ desc }}</p>
    <div class="at-empty-actions"><slot /></div>
    <p v-if="foot" class="at-empty-foot">{{ foot }}</p>
  </div>
</template>

<script setup lang="ts">
import AppIcon from '../../../components/ui/AppIcon.vue';

withDefaults(
  defineProps<{
    icon: string;
    title: string;
    desc: string;
    variantClass?: string;
    foot?: string;
  }>(),
  { variantClass: '', foot: '' },
);
</script>
