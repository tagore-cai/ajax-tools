<template>
  <div class="at-binary-editor" :class="{ 'is-drop': dragover, 'is-readonly': readonly, 'has-file': !!item.binaryKey }">
    <input ref="inputRef" type="file" class="at-binary-input" @change="onPick" />

    <div
      class="at-binary-drop"
      :class="{ 'is-dragover': dragover }"
      role="button"
      tabindex="0"
      @click="openPicker"
      @keydown.enter.prevent="openPicker"
      @keydown.space.prevent="openPicker"
      @dragover.prevent="dragover = true"
      @dragleave="dragover = false"
      @drop.prevent="onDrop"
    >
      <span class="at-binary-icon"><AppIcon name="file" :size="20" /></span>
      <div class="at-binary-copy">
        <div class="at-binary-title">
          {{ blobInfo ? blobInfo.name : t('binaryDropHint') }}
        </div>
        <div class="at-binary-sub">
          <template v-if="blobInfo">
            <span>{{ kindLabel }}</span>
            <span class="at-dot">·</span>
            <span>{{ formatBytes(blobInfo.size) }}</span>
            <span class="at-dot">·</span>
            <code>{{ blobInfo.mime }}</code>
          </template>
          <template v-else>{{ t('binaryDropDesc') }}</template>
        </div>
      </div>
      <span class="at-binary-actions" @click.stop>
        <n-button v-if="blobInfo && !readonly" size="tiny" @click="openPicker">{{ t('binaryReplace') }}</n-button>
        <n-button v-if="blobUrl" size="tiny" quaternary @click="download">{{ t('binaryDownload') }}</n-button>
        <n-button v-if="item.binaryKey && !readonly" size="tiny" quaternary @click="clear">{{
          t('binaryRemove')
        }}</n-button>
      </span>
    </div>

    <div v-if="loading" class="at-binary-loading">{{ t('fileReading') }}</div>
    <div v-else-if="missing" class="at-binary-missing">{{ t('binaryMissingFile') }}</div>

    <div v-if="blobUrl" class="at-binary-preview">
      <img v-if="kind === 'image'" :src="blobUrl" :alt="blobInfo?.name || 'binary'" />
      <video v-else-if="kind === 'video'" :src="blobUrl" controls preload="metadata"></video>
      <audio v-else-if="kind === 'audio'" :src="blobUrl" controls></audio>
      <embed v-else-if="kind === 'pdf'" :src="blobUrl" type="application/pdf" class="at-binary-pdf" />
      <div v-else-if="kind === 'archive'" class="at-binary-zip">
        <div class="at-binary-zip-head">{{ zipEntries.length }} {{ t('binaryZipEntries') }}</div>
        <div v-for="entry in zipEntries" :key="entry.name" class="at-binary-zip-row">
          <code>{{ entry.name }}</code>
          <span>{{ formatBytes(entry.size) }}</span>
        </div>
        <div v-if="!zipEntries.length" class="at-binary-empty">{{ t('binaryPreviewUnsupported') }}</div>
      </div>
      <div v-else class="at-binary-other">
        <AppIcon name="file" :size="18" />
        <span>{{ t('binaryPreviewUnsupported') }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { BinaryMetaInfo, DefaultInterfaceObject } from '../../../types';
import { binaryKindOf, formatBytes, type BinaryKind } from '../../../utils/rules/binaryKind';
import { getEntry, putEntry } from '../../../utils/storage/responseCache';
import { readZip } from '../../../utils/storage/zip';
import { t, type MessageKey } from '../../../utils/i18n';
import AppIcon from '../../../components/ui/AppIcon.vue';

/**
 * 二进制规则的上传 / 预览卡。
 *
 * 和文本规则的区别（需求 #8）：
 * - 展开后不出现文本框，而是上传区；
 * - 上传完成后按文件类型给简单预览（图片 / 视频 / 音频 / PDF / zip 条目）；
 * - Blob 存在 IndexedDB（binaryKey），规则里只留 key + 轻量元信息。
 */
const props = defineProps<{
  item: DefaultInterfaceObject;
  readonly?: boolean;
}>();
const emit = defineEmits<{
  (e: 'update', payload: { binaryKey: string; binaryMeta: BinaryMetaInfo }): void;
  (e: 'clear'): void;
}>();

const KIND_LABEL: Record<BinaryKind, MessageKey> = {
  image: 'binaryKindImage',
  video: 'binaryKindVideo',
  audio: 'binaryKindAudio',
  pdf: 'binaryKindPdf',
  archive: 'binaryKindArchive',
  other: 'binaryKindOther',
};

const blobUrl = ref('');
const blobInfo = ref<BinaryMetaInfo | null>(null);
const loading = ref(false);
const missing = ref(false);
const zipEntries = ref<{ name: string; size: number }[]>([]);
const dragover = ref(false);
const inputRef = ref<HTMLInputElement | null>(null);

const kind = computed<BinaryKind>(() =>
  binaryKindOf(
    blobInfo.value?.mime || props.item.binaryMeta?.mime,
    blobInfo.value?.name || props.item.binaryMeta?.name,
  ),
);
const kindLabel = computed(() => t(KIND_LABEL[kind.value]));

function revoke(): void {
  if (blobUrl.value) {
    URL.revokeObjectURL(blobUrl.value);
    blobUrl.value = '';
  }
}

async function load(key: string | undefined): Promise<void> {
  revoke();
  zipEntries.value = [];
  missing.value = false;
  blobInfo.value = props.item.binaryMeta ?? null;
  if (!key) return;
  loading.value = true;
  try {
    const entry = await getEntry('blob', key);
    const blob = entry?.blob as Blob | undefined;
    if (!blob) {
      missing.value = !blobInfo.value;
      return;
    }
    const file = blob as File;
    blobInfo.value = {
      name: file.name || props.item.binaryMeta?.name || t('untitledFile'),
      size: blob.size,
      mime: entry?.mime || blob.type || 'application/octet-stream',
    };
    blobUrl.value = URL.createObjectURL(blob);
    if (kind.value === 'archive' && /\.zip$/i.test(blobInfo.value.name)) {
      try {
        const entries = await readZip(blob);
        zipEntries.value = entries.slice(0, 8).map((item) => ({ name: item.name, size: item.data.length }));
      } catch {
        /* 非标准 zip 不展开 */
      }
    }
  } catch {
    missing.value = true;
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.item.binaryKey,
  (key) => {
    void load(key);
  },
  { immediate: true },
);
watch(
  () => props.item.binaryMeta,
  (meta) => {
    if (meta && !blobInfo.value) {
      blobInfo.value = meta;
    }
  },
);
onBeforeUnmount(revoke);

async function store(file: File): Promise<void> {
  if (props.readonly) return;
  const key = 'bin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  try {
    await putEntry<'blob'>({
      key,
      type: 'blob',
      blob: file,
      hostname: '',
      ruleKey: key,
      mime: file.type || 'application/octet-stream',
      url: '',
    });
    emit('update', {
      binaryKey: key,
      binaryMeta: {
        name: file.name || t('untitledFile'),
        size: file.size,
        mime: file.type || 'application/octet-stream',
      },
    });
  } catch (error) {
    console.error('[Ajax Tools] 保存二进制文件失败', error);
  }
}

function onPick(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) {
    void store(file);
  }
}
function onDrop(event: DragEvent): void {
  dragover.value = false;
  if (props.readonly) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) {
    void store(file);
  }
}
function openPicker(): void {
  if (!props.readonly) {
    inputRef.value?.click();
  }
}
function clear(): void {
  if (props.readonly) return;
  revoke();
  blobInfo.value = null;
  zipEntries.value = [];
  emit('clear');
}
function download(): void {
  if (!blobUrl.value) return;
  const link = document.createElement('a');
  link.href = blobUrl.value;
  link.download = blobInfo.value?.name || 'binary';
  link.click();
}
</script>
