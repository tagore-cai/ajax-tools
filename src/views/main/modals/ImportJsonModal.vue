<template>
  <n-modal v-model:show="visible" preset="card" :title="t('importTitle')" style="width: 560px">
    <div style="min-height: 190px; margin-top: 12px">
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

      <!-- 设置文件里被丢掉的键：必须在点确定之前就说明白，
           否则「导入成功」+ 静默少几项 = 用户以为都进来了 -->
      <div v-if="ignoredKeys.length" class="at-import-warn">
        {{ t('settingsIgnored') }}：{{ ignoredKeys.join(', ') }}
      </div>

      <div v-if="isRulesLike" class="at-import-target">
        <span>{{ t('importTarget') }}</span>
        <GroupPicker v-model="target" :groups="props.groups" :allow-keep-file="keepFileGroups" />
      </div>

      <div v-if="warnMsg" class="at-import-warn">{{ warnMsg }}</div>
    </div>
    <template #footer>
      <div style="display: flex; justify-content: flex-end; gap: 8px">
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" :disabled="!file" @click="handleOk">{{ t('ok') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../../types';
import { defaultAjaxDataList } from '@ajax-tools/rule-engine';
import { exportJSON } from '../../../utils/storage/exportJson';
import { t, initLocale } from '../../../utils/i18n';
import { restoreBackup, type BackupSummary } from '../../../utils/storage/backup';
import { parseSettingsFile, applySettings } from '../../../utils/storage/settingsFile';
import AppIcon from '../../../components/ui/AppIcon.vue';
import GroupPicker, { type GroupTarget } from '../../../components/ui/GroupPicker.vue';

/**
 * 导入入口：规则 JSON / 设置 JSON / 完整备份 zip。
 *
 * 规则导入支持选择目标分组（需求 #2）：
 * - 保留文件里的分组结构（仅当文件本身是分组数组）；
 * - 追加到某个已有分组；
 * - 新建分组并当场命名。
 */
const props = withDefaults(defineProps<{ groups?: AjaxDataListObject[] }>(), { groups: () => [] });

const emit = defineEmits<{
  (e: 'imported', data: AjaxDataListObject[]): void;
  (
    e: 'importedInto',
    payload: { groupIndex: number; groupId?: string; newGroupName?: string; rules: DefaultInterfaceObject[] },
  ): void;
  (e: 'restored', summary: BackupSummary): void;
  (e: 'settingsImported', summary: BackupSummary): void;
}>();

type Parsed =
  | { kind: 'zip' }
  | { kind: 'settings'; data: unknown; ignored: string[] }
  | { kind: 'groups'; groups: AjaxDataListObject[] }
  | { kind: 'rules'; rules: DefaultInterfaceObject[] };

const visible = ref(false);
const file = ref<File | null>(null);
const warnMsg = ref('');
const parsed = ref<Parsed | null>(null);
const target = ref<GroupTarget>({ target: -1, name: '' });

const isRulesLike = computed(() => parsed.value?.kind === 'groups' || parsed.value?.kind === 'rules');
const keepFileGroups = computed(() => parsed.value?.kind === 'groups');
/** 设置文件里被忽略的键（未知 / 类型不对），选中文件当场就报，不等导入完再沉默 */
const ignoredKeys = computed(() => (parsed.value?.kind === 'settings' ? parsed.value.ignored : []));

function defaultNewGroupName(): string {
  return t('import') + ' ' + new Date().toLocaleString();
}

function open(): void {
  file.value = null;
  warnMsg.value = '';
  parsed.value = null;
  target.value = { target: -1, name: defaultNewGroupName() };
  visible.value = true;
}

function looksLikeGroups(value: unknown[]): boolean {
  return (
    value.length > 0 &&
    value.every(
      (item) =>
        !!item && typeof item === 'object' && Array.isArray((item as { interfaceList?: unknown }).interfaceList),
    )
  );
}

function flattenRules(source: Parsed | null): DefaultInterfaceObject[] {
  if (!source) return [];
  if (source.kind === 'rules') return source.rules;
  if (source.kind === 'groups') return source.groups.flatMap((group) => group.interfaceList ?? []);
  return [];
}

/**
 * 允许 .json（规则 / 设置）与 .zip（完整备份），真正的类型判断放在解析时做。
 * 用原生 input 而不是 n-upload：before-upload 的触发时机在无头/自动化环境不可靠。
 */
async function onFilePicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const picked = input.files?.[0];
  input.value = '';
  if (!picked) return;
  const name = picked.name.toLowerCase();
  const ok =
    name.endsWith('.zip') ||
    name.endsWith('.json') ||
    picked.type === 'application/json' ||
    picked.type === 'application/zip';
  if (!ok) {
    warnMsg.value = t('onlyJson');
    file.value = null;
    parsed.value = null;
    return;
  }
  warnMsg.value = '';
  parsed.value = null;
  file.value = picked;

  if (name.endsWith('.zip') || picked.type === 'application/zip') {
    parsed.value = { kind: 'zip' };
    return;
  }
  try {
    const data = JSON.parse(await picked.text()) as unknown;
    if (data && typeof data === 'object' && (data as { format?: string }).format === 'ajax-tools-settings') {
      // 当场算一次被忽略的键，选中文件就能提示，不用等点确定。
      // 包一层 try：settings 缺失等坏文件要让 handleOk 去报错，别在这里把整个识别推翻。
      let ignored: string[] = [];
      try {
        ignored = parseSettingsFile(data).ignored;
      } catch {
        ignored = [];
      }
      parsed.value = { kind: 'settings', data, ignored };
      return;
    }
    if (Array.isArray(data)) {
      if (looksLikeGroups(data)) {
        parsed.value = { kind: 'groups', groups: data as AjaxDataListObject[] };
        target.value = { target: -2, name: defaultNewGroupName() };
      } else {
        parsed.value = { kind: 'rules', rules: data as DefaultInterfaceObject[] };
        target.value = { target: props.groups.length ? 0 : -1, name: defaultNewGroupName() };
      }
      return;
    }
    if (Array.isArray((data as { ajaxDataList?: unknown })?.ajaxDataList)) {
      parsed.value = { kind: 'groups', groups: (data as { ajaxDataList: AjaxDataListObject[] }).ajaxDataList };
      target.value = { target: -2, name: defaultNewGroupName() };
      return;
    }
    warnMsg.value = t('importFailed');
  } catch {
    warnMsg.value = t('importFailed');
    parsed.value = null;
  }
}

async function handleOk(): Promise<void> {
  const current = parsed.value;
  const picked = file.value;
  if (!picked) return;
  if (!current) {
    // 文件选错 / 解析失败：给明确提示，而不是让确定按钮永远点不动
    warnMsg.value = warnMsg.value || t('importFailed');
    return;
  }
  try {
    if (current.kind === 'zip') {
      let summary: BackupSummary;
      try {
        summary = await restoreBackup(picked);
      } catch (error) {
        console.error('[Ajax Tools] backup restore failed', error);
        throw error;
      }
      emit('restored', summary);
      visible.value = false;
      return;
    }
    if (current.kind === 'settings') {
      const { settings } = parseSettingsFile(current.data);
      if (!Object.keys(settings).length) {
        warnMsg.value = t('settingsNothingToApply');
        return;
      }
      await applySettings(settings);
      emit('settingsImported', { rules: 0, settings: true, binaries: 0, bodies: 0 });
      visible.value = false;
      return;
    }
    if (target.value.target === -2 && current.kind === 'groups') {
      emit('imported', current.groups);
    } else {
      const rules = flattenRules(current);
      if (!rules.length) {
        warnMsg.value = t('importFailed');
        return;
      }
      emit('importedInto', {
        groupIndex: target.value.target,
        groupId: target.value.groupId,
        newGroupName: target.value.target === -1 ? target.value.name.trim() || defaultNewGroupName() : undefined,
        rules,
      });
    }
    visible.value = false;
  } catch (e) {
    warnMsg.value = e instanceof Error && /备份|zip|manifest/.test(e.message) ? e.message : t('importFailed');
  }
}

function downloadTemplate(): void {
  exportJSON('AjaxInterceptorTemplate', defaultAjaxDataList());
}

onMounted(() => void initLocale());
defineExpose({ open });
</script>
