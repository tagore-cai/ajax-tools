<template>
  <n-modal v-model:show="visible" preset="card" :title="t('harTitle')" style="width: 820px; max-width: 96vw">
    <label class="at-har-drop">
      <input type="file" accept=".har,application/json" @change="onFileChange" />
      <span class="at-har-drop-icon"><AppIcon name="inbox" :size="20" /></span>
      <span>{{ t('harUploadHint') }}</span>
      <span class="at-har-drop-desc">{{ t('harUploadDesc') }}</span>
    </label>

    <div v-if="fileName" class="at-har-meta">
      <span>{{ fileName }}</span>
      <span>{{ t('harTotal') }} {{ entries.length }}</span>
      <span>{{ t('harImportable') }} {{ importableRows.length }}</span>
    </div>
    <div v-if="entries.length" class="at-har-target">
      <span>{{ t('chooseGroup') }}</span>
      <GroupPicker v-model="target" :groups="props.groups" style="width: 300px" />
    </div>
    <div v-if="entries.length" class="at-har-prefix">
      <label class="at-har-prefix-field">
        <span>{{ t('harRemovePrefix') }}</span>
        <n-input
          v-model:value="prefixRemove"
          size="small"
          clearable
          spellcheck="false"
          placeholder="/api"
          data-testid="har-prefix-remove"
        />
      </label>
      <label class="at-har-prefix-field">
        <span>{{ t('harAddPrefix') }}</span>
        <n-input
          v-model:value="prefixAdd"
          size="small"
          clearable
          spellcheck="false"
          placeholder="/prod-api"
          data-testid="har-prefix-add"
        />
      </label>
      <span class="at-har-prefix-hint">{{ t('harPrefixHint') }}</span>
    </div>
    <div v-if="warnMsg" class="at-har-warn">{{ warnMsg }}</div>

    <div v-if="entries.length" class="at-har-table-wrap">
      <table class="at-har-table">
        <thead>
          <tr>
            <th style="width: 34px">
              <input type="checkbox" :checked="allSelected" @change="selectAll(!allSelected)" />
            </th>
            <th style="width: 76px">{{ t('harColMethod') }}</th>
            <th>{{ t('harColPath') }}</th>
            <th style="width: 76px">{{ t('harColStatus') }}</th>
            <th style="width: 160px">{{ t('harColType') }}</th>
            <th style="width: 84px">{{ t('harColSize') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in previewEntries" :key="row.id" :class="{ 'is-skip': !!row.skipReason }">
            <td>
              <input
                type="checkbox"
                :checked="selected.has(row.id)"
                :disabled="!!row.skipReason"
                @change="toggle(row)"
              />
            </td>
            <td>
              <span class="at-har-method">{{ row.method }}</span>
            </td>
            <td :title="row.url">
              <code class="at-har-path">{{ row.path }}</code>
            </td>
            <td>{{ row.status || '-' }}</td>
            <td>
              {{ row.language }}<span v-if="row.skipReason" class="at-har-skip"> · {{ skipText(row.skipReason) }}</span>
            </td>
            <td>{{ formatSize(row.size) }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button v-if="importableRows.length" size="small" quaternary @click="selectAll(true)">{{
          t('harSelectAll')
        }}</n-button>
        <n-button v-if="importableRows.length" size="small" quaternary @click="selectAll(false)">{{
          t('harSelectNone')
        }}</n-button>
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" :disabled="selectedCount === 0" @click="handleImport">
          {{ t('harImportSelected') }} ({{ selectedCount }})
        </n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { AjaxDataListObject } from '../../../types';
import { t, initLocale } from '../../../utils/i18n';
import {
  parseHar,
  harEntriesToGroups,
  harEntriesToRules,
  applyPathPrefix,
  type HarEntryPreview,
  type HarSkipReason,
} from '../../../utils/rules/har';
import AppIcon from '../../../components/ui/AppIcon.vue';
import GroupPicker, { type GroupTarget } from '../../../components/ui/GroupPicker.vue';

/**
 * HAR 导入：选文件 → 解析预览 → 勾选 → 生成规则分组交给主面板合并。
 * 只做「挑哪些条」，不在这里写存储，合并/去重仍由主面板的 onImported 负责。
 */
const props = withDefaults(defineProps<{ groups?: AjaxDataListObject[] }>(), { groups: () => [] });
const emit = defineEmits<{
  (e: 'imported', data: AjaxDataListObject[]): void;
  (
    e: 'importedInto',
    payload: {
      groupIndex: number;
      groupId?: string;
      newGroupName?: string;
      rules: ReturnType<typeof harEntriesToRules>;
    },
  ): void;
}>();

/** 目标分组：-1 = 新建（可改名）；>=0 = 追加到现有分组 */
const target = ref<GroupTarget>({ target: -1, name: '' });

const visible = ref(false);
const fileName = ref('');
const entries = ref<HarEntryPreview[]>([]);
const selected = ref<Set<string>>(new Set());
const warnMsg = ref('');
const prefixRemove = ref('');
const prefixAdd = ref('');

/** 前缀处理后的预览：路径变化后可能出现新的重复，按处理后的 method + path 重算 */
const previewEntries = computed<HarEntryPreview[]>(() => {
  const remove = prefixRemove.value.trim();
  const add = prefixAdd.value.trim();
  if (!remove && !add) return entries.value;
  const seen = new Set<string>();
  return entries.value.map((entry) => {
    const path = applyPathPrefix(entry.path, remove, add);
    let skipReason = entry.skipReason;
    if (!skipReason) {
      const signature = `${entry.method} ${path}`;
      if (seen.has(signature)) {
        skipReason = 'duplicate';
      } else {
        seen.add(signature);
      }
    }
    return { ...entry, path, skipReason };
  });
});
const importableRows = computed(() => previewEntries.value.filter((e) => !e.skipReason));
const selectedCount = computed(() => importableRows.value.filter((e) => selected.value.has(e.id)).length);
const allSelected = computed(
  () => importableRows.value.length > 0 && selectedCount.value === importableRows.value.length,
);

function defaultGroupName(): string {
  return t('harGroupName') + ' ' + new Date().toLocaleString();
}

function reset(): void {
  target.value = { target: -1, name: defaultGroupName() };
  fileName.value = '';
  entries.value = [];
  selected.value = new Set();
  warnMsg.value = '';
  prefixRemove.value = '';
  prefixAdd.value = '';
}

function open(): void {
  reset();
  visible.value = true;
}

function skipText(reason: HarSkipReason): string {
  const map: Record<HarSkipReason, string> = {
    noBody: t('harSkipNoBody'),
    binary: t('harSkipBinary'),
    redirect: t('harSkipRedirect'),
    duplicate: t('harSkipDuplicate'),
    unsupported: t('harSkipUnsupported'),
  };
  return map[reason];
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** 选文件后解析。用原生 input 而不是 n-upload：before-upload 的触发时机在无头环境下不可靠，
 *  而这里只需要「读到文件内容」这一件事。 */
async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = ''; // 允许重复选同一个文件
  if (!file) return;
  reset();
  fileName.value = file.name;
  try {
    const result = parseHar(JSON.parse(await file.text()));
    entries.value = result.entries;
    // 默认可导入的全选，用户再取消不要的
    selected.value = new Set(result.entries.filter((e) => !e.skipReason).map((e) => e.id));
    if (result.importable === 0) {
      warnMsg.value = t('harNoEntries');
    }
  } catch {
    warnMsg.value = t('harParseFailed');
    entries.value = [];
    selected.value = new Set();
  }
}

function toggle(row: HarEntryPreview): void {
  if (row.skipReason) return;
  const next = new Set(selected.value);
  if (next.has(row.id)) {
    next.delete(row.id);
  } else {
    next.add(row.id);
  }
  selected.value = next;
}

function selectAll(all: boolean): void {
  selected.value = all ? new Set(importableRows.value.map((e) => e.id)) : new Set();
}

function handleImport(): void {
  const picked = importableRows.value.filter((e) => selected.value.has(e.id));
  if (!picked.length) return;
  if (target.value.target >= 0) {
    emit('importedInto', {
      groupIndex: target.value.target,
      groupId: target.value.groupId,
      newGroupName: undefined,
      rules: harEntriesToRules(picked),
    });
  } else {
    const name = target.value.name.trim() || defaultGroupName();
    emit('imported', harEntriesToGroups(picked, name));
  }
  visible.value = false;
}

onMounted(() => void initLocale());
defineExpose({ open });
</script>
