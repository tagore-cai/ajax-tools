<template>
  <n-alert v-if="saveError" type="error" :title="t('ruleSaveConflict')">
    {{ saveError }}
    <n-button size="small" @click="emit('retry')">{{ t('ruleSaveRetry') }}</n-button>
    <n-button size="small" @click="emit('reload')">{{ t('ruleSaveReload') }}</n-button>
  </n-alert>
  <div v-if="paused" class="at-paused-banner">
    <AppIcon name="pause" :size="14" />
    <span>{{ t('interceptPausedHint') }}</span>
    <button type="button" @click="emit('resume')">{{ t('resume') }}</button>
  </div>
</template>

<script setup lang="ts">
import AppIcon from '../../../components/ui/AppIcon.vue';
import { t } from '../../../utils/i18n';

defineProps<{ saveError: string; paused: boolean }>();
const emit = defineEmits<{ (e: 'retry'): void; (e: 'reload'): void; (e: 'resume'): void }>();
</script>
