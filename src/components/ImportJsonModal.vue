<script setup lang="ts">
import { ref, onMounted } from 'vue';
import type { AjaxDataListObject } from '../types';
import { defaultAjaxDataList } from '../utils/constants';
import { exportJSON } from '../utils/exportJson';
import { t, initLocale } from '../utils/i18n';
import { restoreBackup, type BackupSummary } from '../utils/backup';
import { parseSettingsFile, applySettings } from '../utils/settingsFile';
import AppIcon from './AppIcon.vue';

const emit = defineEmits<{
  (e: 'imported', data: AjaxDataListObject[]): void;
  /** 备份包（.zip）恢复完成 */
  (e: 'restored', summary: BackupSummary): void;
  /** 只导入了设置 */
  (e: 'settingsImported', summary: BackupSummary): void;
}>();

const visible = ref(false);
const file = ref<File | null>(null);
const warnMsg = ref('');

function open() {
  file.value = null;
  warnMsg.value = '';
  visible.value = true;
}

/**
 * 允许 .json（规则 / 设置）与 .zip（完整备份），真正的类型判断放在解析时做。
 * 用原生 input 而不是 n-upload：before-upload 的触发时机在无头/自动化环境不可靠。
 */
function onFilePicked(event: Event): void {
  const input = event.target as HTMLInputElement;
  const picked = input.files?.[0];
  input.value = '';
  if (!picked) return;
  const name = picked.name.toLowerCase();
  const ok = name.endsWith('.zip') || name.endsWith('.json')
    || picked.type === 'application/json' || picked.type === 'application/zip';
  if (!ok) {
    warnMsg.value = t('onlyJson');
    file.value = null;
    return;
  }
  warnMsg.value = '';
  file.value = picked;
}

async function handleOk() {
  const picked = file.value;
  if (!picked) return;
  try {
    // 1) 备份包：rules / settings / 二进制 / 响应体缓存都在里面
    if (picked.name.toLowerCase().endsWith('.zip') || picked.type === 'application/zip') {
      const summary = await restoreBackup(picked);
      emit('restored', summary);
      visible.value = false;
      return;
    }
    // 2) JSON：可能是设置文件、规则数组，或带 ajaxDataList 的对象
    const data = JSON.parse(await picked.text());
    if (data && typeof data === 'object' && (data as { format?: string }).format === 'ajax-tools-settings') {
      const { settings } = parseSettingsFile(data);
      if (!Object.keys(settings).length) {
        warnMsg.value = t('settingsNothingToApply');
        return;
      }
      await applySettings(settings);
      emit('settingsImported', { rules: 0, settings: true, binaries: 0, bodies: 0 });
      visible.value = false;
      return;
    }
    if (Array.isArray(data)) {
      emit('imported', data as AjaxDataListObject[]);
      visible.value = false;
      return;
    }
    if (Array.isArray((data as { ajaxDataList?: unknown })?.ajaxDataList)) {
      emit('imported', (data as { ajaxDataList: AjaxDataListObject[] }).ajaxDataList);
      visible.value = false;
      return;
    }
    warnMsg.value = t('importFailed');
  } catch (e) {
    warnMsg.value = e instanceof Error && /备份|zip|manifest/.test(e.message) ? e.message : t('importFailed');
  }
}

function downloadTemplate() {
  exportJSON('AjaxInterceptorTemplate', defaultAjaxDataList());
}

onMounted(() => void initLocale());
defineExpose({ open });
</script>

<template>
  <n-modal v-model:show="visible" preset="card" :title="t('importTitle')" style="width:520px;">
    <div style="min-height:210px;margin-top:12px;">
      <label class="at-har-drop">
        <input type="file" accept=".json,.zip,application/json,application/zip" @change="onFilePicked" />
        <span class="at-har-drop-icon"><AppIcon name="inbox" :size="20" /></span>
        <span>{{ t('uploadHint') }}</span>
        <span class="at-har-drop-desc">
          {{ t('uploadDesc') }} <strong>.json / .zip</strong> {{ t('uploadDescTail') }}
          <a href="javascript:;" @click.stop.prevent="downloadTemplate">&nbsp;AjaxInterceptor&nbsp;</a>
        </span>
      </label>
      <div v-if="file?.name" class="at-import-file">{{ file.name }}</div>
      <div v-if="warnMsg" class="at-import-warn">{{ warnMsg }}</div>
    </div>
    <template #footer>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" :disabled="!file" @click="handleOk">{{ t('ok') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>
