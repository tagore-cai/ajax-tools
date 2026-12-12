<template>
  <div class="at-operation-history">
    <n-button v-if="showTrigger" size="small" secondary @click="open">{{ t('operationHistory') }}</n-button>
    <n-modal v-model:show="show" preset="card" :title="t('recentOperations')" style="width: 620px; max-width: 96vw">
      <div v-if="!operations.length" class="at-operation-empty">{{ t('operationNothing') }}</div>
      <div v-for="operation in operations" :key="operation.id" class="at-operation-row">
        <div class="at-operation-copy">
          <b>{{ operation.summary }}</b>
          <span>{{ new Date(operation.createdAt).toLocaleString() }}</span>
          <span class="at-operation-status" :class="'is-' + operation.status">{{ statusLabel(operation) }}</span>
          <small v-if="operation.conflictPaths?.length" role="status">{{ t('operationUndoConflict') }}</small>
        </div>
        <n-button
          v-if="operation.status === 'committed' && operation.expiresAt > Date.now()"
          size="small"
          :loading="undoing === operation.id"
          :disabled="!!undoing"
          @click="undo(operation.id)"
          >{{ t('operationUndo') }}</n-button
        >
      </div>
      <p v-if="error" class="at-operation-error" role="alert">{{ error }}</p>
      <div class="at-operation-live" aria-live="polite" role="status">{{ announcement }}</div>
      <template #footer>
        <div class="ajax-tools-modal-footer">
          <n-button size="small" @click="show = false">{{ t('cancel') }}</n-button>
        </div>
      </template>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import type { RuleOperationRecord } from '../../utils/storage/responseCache';
import { recentRuleOperations, undoRuleOperation } from '../../utils/storage/ruleClient';
import { t } from '../../utils/i18n';

withDefaults(defineProps<{ showTrigger?: boolean }>(), { showTrigger: true });

const show = ref(false);
const operations = ref<RuleOperationRecord[]>([]);
const undoing = ref('');
const error = ref('');
const announcement = ref('');

async function refresh(): Promise<void> {
  operations.value = await recentRuleOperations();
}

async function open(): Promise<void> {
  show.value = true;
  error.value = '';
  announcement.value = '';
  try {
    await refresh();
  } catch {
    error.value = t('operationHistoryFailed');
  }
}

async function undo(id: string): Promise<void> {
  if (undoing.value) return;
  undoing.value = id;
  error.value = '';
  try {
    await undoRuleOperation(id);
    announcement.value = t('operationUndone');
    await refresh();
  } catch (cause) {
    error.value =
      cause instanceof Error && cause.message === 'rule-conflict'
        ? t('operationUndoConflict')
        : t('operationUndoFailed');
    await refresh().catch(() => undefined);
  } finally {
    undoing.value = '';
  }
}

function statusLabel(operation: RuleOperationRecord): string {
  if (operation.status === 'prepared') return t('operationPending');
  if (operation.status === 'committed') return t('operationCanUndo');
  if (operation.status === 'undone') return t('operationUndone');
  if (operation.status === 'expired') return t('operationExpired');
  return t('operationNotUndoable');
}

defineExpose({ open });
</script>

<style scoped lang="scss">
.at-operation-empty {
  padding: 24px 8px;
  text-align: center;
  color: var(--at-muted);
}
.at-operation-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--at-border);
}
.at-operation-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.at-operation-copy > span,
.at-operation-copy > small {
  color: var(--at-muted);
  font-size: 12px;
}
.at-operation-status {
  font-weight: 600;
}
.at-operation-status.is-committed {
  color: var(--at-success);
}
.at-operation-status.is-not-undoable,
.at-operation-status.is-expired {
  color: var(--at-warning);
}
.at-operation-error {
  color: var(--at-danger);
}
.at-operation-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
