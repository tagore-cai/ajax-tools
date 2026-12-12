<template>
  <n-modal v-model:show="visible" preset="card" :title="t('exportBackupTitle')" style="width:520px;">
    <div class="at-backup-list">
      <label class="at-backup-item">
        <n-checkbox v-model:checked="selection.rules" />
        <span class="at-backup-label">{{ t('backupRules') }}</span>
        <span class="at-backup-count">{{ counts.rules }} {{ t('rulesUnit') }}</span>
      </label>
      <label class="at-backup-item">
        <n-checkbox v-model:checked="selection.settings" />
        <span class="at-backup-label">{{ t('backupSettings') }}</span>
        <span class="at-backup-count">{{ t('backupSettingsHint') }}</span>
      </label>
      <label class="at-backup-item" :class="{ 'is-disabled': counts.binaries === 0 }">
        <n-checkbox v-model:checked="selection.binaries" :disabled="counts.binaries === 0 || !selection.rules" />
        <span class="at-backup-label">{{ t('backupBinaries') }}</span>
        <span class="at-backup-count">{{ counts.binaries }} {{ t('backupItems') }}</span>
      </label>
      <label class="at-backup-item" :class="{ 'is-disabled': !selection.rules }">
        <n-checkbox v-model:checked="selection.bodies" :disabled="!selection.rules" />
        <span class="at-backup-label">{{ t('backupBodies') }}</span>
        <span class="at-backup-count">{{ counts.bodies }} {{ t('backupItems') }}</span>
      </label>
      <div class="at-backup-hint">{{ t('backupHint') }}</div>
    </div>
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" :loading="busy" :disabled="totalSelected === 0" @click="handleExport">
          {{ t('backupExportNow') }}
        </n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getState } from '../../../utils/storage';
import { listAllEntries } from '../../../utils/storage/responseCache';
import { buildBackup, type BackupSelection, type BackupSummary } from '../../../utils/storage/backup';
import { downloadBlob } from '../../../utils/storage/exportJson';
import { binaryKeysOf } from '@ajax-tools/rule-engine';
import { t, initLocale } from '../../../utils/i18n';

/** 导出备份包：勾选要包含的内容 → 打成一个 zip 下载 */
const emit = defineEmits<{ (e: 'exported', summary: BackupSummary): void }>();

const visible = ref(false);
const busy = ref(false);
const counts = ref({ rules: 0, binaries: 0, bodies: 0 });
const selection = ref<BackupSelection>({ rules: true, settings: true, binaries: true, bodies: false });

const totalSelected = computed(() => Object.values(selection.value).filter(Boolean).length);

async function open(): Promise<void> {
  visible.value = true;
  busy.value = true;
  try {
    const state = await getState(['ajaxDataList']);
    const rules = state.ajaxDataList ?? [];
    const referenced = new Set(
      // 与 backup.ts 同源：二进制引用在变体上，扁平字段只是老数据的读取入口
      rules.flatMap((g) => (g.interfaceList ?? []).flatMap(binaryKeysOf)),
    );
    const all = await listAllEntries();
    counts.value = {
      rules: rules.reduce((n, g) => n + (g.interfaceList?.length ?? 0), 0),
      binaries: all.filter((e) => e.type === 'blob' && referenced.has(e.key)).length,
      bodies: all.filter((e) => e.type === 'text').length,
    };
    // 没有二进制就别默认勾上，避免用户以为导出了东西
    selection.value = { rules: true, settings: true, binaries: counts.value.binaries > 0, bodies: false };
  } finally {
    busy.value = false;
  }
}

async function handleExport(): Promise<void> {
  if (busy.value || totalSelected.value === 0) return;
  busy.value = true;
  try {
    const { blob, summary } = await buildBackup(selection.value);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    downloadBlob(`AjaxInterceptorBackup_${stamp}.zip`, blob);
    visible.value = false;
    emit('exported', summary);
  } finally {
    busy.value = false;
  }
}

onMounted(() => void initLocale());
defineExpose({ open });
</script>
