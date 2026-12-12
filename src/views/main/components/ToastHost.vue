<template>
  <div class="at-toasts" role="status" aria-live="polite">
    <transition-group name="at-toast">
      <button
        v-for="t in toasts"
        :key="t.id"
        type="button"
        class="at-toast"
        :class="`is-${t.kind}`"
        @click="dismissToast(t.id)"
      >
        <AppIcon :name="iconOf(t.kind)" :size="15" />
        <span>{{ t.text }}</span>
      </button>
    </transition-group>
  </div>
</template>

<script setup lang="ts">
import AppIcon from '../../../components/ui/AppIcon.vue';
import { toasts, dismissToast } from '../../../utils/ui/toast';

const iconOf = (kind: 'info' | 'success' | 'error') =>
  (kind === 'success' ? 'check' : kind === 'error' ? 'alert' : 'info');
</script>
