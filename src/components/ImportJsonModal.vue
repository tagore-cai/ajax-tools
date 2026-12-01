<script setup lang="ts">
import { ref, onMounted } from 'vue';
import type { AjaxDataListObject } from '../types';
import { defaultAjaxDataList } from '../utils/constants';
import { exportJSON } from '../utils/exportJson';
import { t, initLocale } from '../utils/i18n';

const emit = defineEmits<{
  (e: 'imported', data: AjaxDataListObject[]): void;
}>();

const visible = ref(false);
const file = ref<File | null>(null);
const warnMsg = ref('');

function open() {
  file.value = null;
  warnMsg.value = '';
  visible.value = true;
}

function beforeUpload(data: { file: File }): boolean {
  if (data.file.type !== 'application/json') {
    warnMsg.value = t('onlyJson');
    file.value = null;
    return false;
  }
  warnMsg.value = '';
  file.value = data.file;
  return false;
}

async function handleOk() {
  if (!file.value) return;
  try {
    const text = await file.value.text();
    const data = JSON.parse(text);
    emit('imported', data);
    visible.value = false;
  } catch {
    warnMsg.value = t('importFailed');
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
      <n-upload :before-upload="beforeUpload" :show-file-list="false" accept="application/json">
        <n-upload-dragger>
          <div style="text-align:center;padding:12px;">
            <div style="font-size:28px;">⬆</div>
            <div>{{ t('uploadHint') }}</div>
            <div style="color:#999;">
              {{ t('uploadDesc') }} <strong>.json</strong>
              <a href="javascript:;" @click.stop="downloadTemplate">&nbsp;AjaxInterceptor&nbsp;</a>
              {{ t('uploadDescTail') }}
            </div>
          </div>
        </n-upload-dragger>
      </n-upload>
      <div style="background:#f5f5f5;line-height:22px;padding:0 12px;margin-top:8px;">
        {{ file?.name }}
      </div>
      <div style="color:#ff4d4f;">{{ warnMsg }}</div>
    </div>
    <template #footer>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" :disabled="!file" @click="handleOk">{{ t('ok') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>
