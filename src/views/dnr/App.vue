<template>
  <n-config-provider class="dnr-config" :theme="isDark ? darkTheme : null">
    <div class="dnr-page">
      <MonacoEditor
        ref="editorRef"
        :theme="isDark ? 'vs-dark' : 'vs'"
        language="json"
        :language-select-options="[]"
        :text="text"
        :examples="DECLARATIVE_NET_REQUEST_EXAMPLES"
        fill
        @did-change-content="onDidChange"
        @save="onSave"
      >
        <template #left>
          <div class="dnr-heading">
            <span class="at-editor-title">{{ t('dnrTitle') }}</span>
            <span class="at-editor-subtitle">{{ t('dnrSubtitle') }}</span>
          </div>
          <button type="button" class="at-editor-btn is-primary" data-testid="dnr-save" @click="onSave">
            <AppIcon name="save" :size="13" />
            <span>{{ t('save') }}</span>
          </button>
          <span v-if="statusText" class="at-editor-status" :class="statusClass" :title="saveError || statusText">
            <span class="at-status-dot"></span>
            {{ statusText }}
          </span>
        </template>
        <template #right>
          <button
            type="button"
            class="dnr-help-btn"
            :class="{ 'is-open': showHelp }"
            :title="t('dnrHelp')"
            :aria-label="t('dnrHelp')"
            data-testid="dnr-help"
            @click="showHelp = !showHelp"
          >
            <AppIcon name="help" :size="14" />
          </button>
        </template>
        <template #right-most>
          <button
            type="button"
            class="at-editor-btn at-editor-btn-icon"
            :title="isDark ? t('themeLight') : t('themeDark')"
            :aria-label="isDark ? t('themeLight') : t('themeDark')"
            @click="setSkin(isDark ? 'light' : 'dark')"
          >
            <AppIcon :name="isDark ? 'sun' : 'moon'" :size="14" />
          </button>
          <button
            v-if="pipSupported"
            type="button"
            class="at-editor-btn at-editor-btn-icon"
            :title="t('pictureInPicture')"
            :aria-label="t('pictureInPicture')"
            data-testid="pip"
            @click="popupWindow(assetUrl('dnr.html'))"
          >
            <AppIcon name="pip" :size="14" />
          </button>
        </template>
      </MonacoEditor>
      <div v-if="showHelp" class="dnr-help-mask" @click="showHelp = false"></div>
      <aside v-if="showHelp" class="dnr-help-panel">
        <header class="dnr-help-head">
          <strong>{{ t('dnrWhat') }}</strong>
          <button type="button" class="dnr-help-close" :title="t('closePanel')" @click="showHelp = false">×</button>
        </header>
        <p class="dnr-help-p"><strong>DNR</strong> · {{ t('dnrWhatBody') }}</p>
        <p class="dnr-help-p dnr-help-diff">{{ t('dnrDiffBody') }}</p>
        <p v-if="loadError" class="dnr-help-err">{{ t('dnrLoadFailed') }}：{{ loadError }}</p>
        <p class="dnr-help-p">{{ t('dnrSaveHint') }}</p>
        <p class="dnr-help-p dnr-help-dim">{{ t('dnrLimit') }}</p>
        <div class="dnr-help-sub">{{ t('dnrRefs') }}</div>
        <ul class="dnr-help-links">
          <li v-for="ref in REFS" :key="ref.url">
            <a :href="ref.url" target="_blank" rel="noreferrer">{{ ref.label }}</a>
          </li>
        </ul>
        <a class="dnr-help-rules" :href="assetUrl('main.html')" target="_blank" rel="noreferrer"
          >{{ t('dnrGoRules') }} →</a
        >
      </aside>
    </div>
  </n-config-provider>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import MonacoEditor from '../../components/editor/MonacoEditor.vue';
import AppIcon from '../../components/ui/AppIcon.vue';
import { DECLARATIVE_NET_REQUEST_EXAMPLES } from '../../utils/rules/examples';
import { popupWindow, supportsDocumentPip } from '../../utils/ui/pictureInPicture';

import { assetUrl } from '../../utils/runtime';
import { initSkin, isDark, setSkin } from '../../utils/ui/skin';
import { darkTheme } from 'naive-ui';
import { t, initLocale } from '../../utils/i18n';

const text = ref('[]');
const loadError = ref('');
/** 说明面板：用 overlay 而不是占位块，避免压缩编辑区高度（verify-layout 有高度断言） */
const showHelp = ref(false);
/** 没有 Document PiP 的浏览器不显示这个入口（以前是点了弹一句 alert） */
const pipSupported = supportsDocumentPip();
type SaveState = 'idle' | 'saving' | 'saved' | 'unsaved' | 'error';
const saveState = ref<SaveState>('idle');
const saveError = ref('');
const revision = ref(0);
let draftVersion = 0;

/** 官方参考：写规则时的字段语义都在这些页面里 */
const REFS = [
  {
    label: 'declarativeNetRequest API',
    url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest',
  },
  {
    label: 'Rule（id / priority / action / condition）',
    url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-Rule',
  },
  {
    label: 'RuleAction（block / redirect / modifyHeaders / allow）',
    url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-RuleAction',
  },
  {
    label: 'RuleCondition（urlFilter / regexFilter / requestDomains…）',
    url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-RuleCondition',
  },
  {
    label: 'ResourceType 枚举',
    url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-ResourceType',
  },
  {
    label: 'manifest 里的 declarative_net_request 配置',
    url: 'https://developer.chrome.com/docs/extensions/reference/manifest/declarative-net-request',
  },
  {
    label: 'testMatchOutcome（哪条规则命中了）',
    url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#method-testMatchOutcome',
  },
];
const editorRef = ref<InstanceType<typeof MonacoEditor> | null>(null);
let changeTimer: ReturnType<typeof setTimeout> | null = null;
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let saveQueue: Promise<void> = Promise.resolve();

const statusText = computed(() => {
  if (loadError.value) return t('dnrLoadFailed');
  if (saveState.value === 'saving') return t('saving');
  if (saveState.value === 'saved') return t('saved');
  if (saveState.value === 'unsaved') return t('unsaved');
  if (saveState.value === 'error') return t('saveFailed');
  return '';
});
const statusClass = computed(() => {
  if (loadError.value || saveState.value === 'error') return 'is-error';
  if (saveState.value === 'saving') return 'is-busy';
  if (saveState.value === 'saved') return 'is-ok';
  return '';
});

function clearTimers(): void {
  if (changeTimer) {
    clearTimeout(changeTimer);
  }
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
  }
  changeTimer = null;
  autoSaveTimer = null;
}

async function loadRules(): Promise<void> {
  const loadDraft = draftVersion;
  try {
    const result = (await browser.runtime.sendMessage({ type: 'ajaxTools_dnr', action: 'read' })) as {
      rules?: unknown[];
      revision?: number;
      error?: string;
    };
    if (!result?.rules || !Number.isInteger(result.revision)) throw new Error(result?.error ?? 'dnr-protocol');
    if (loadDraft !== draftVersion) return;
    revision.value = result.revision!;
    text.value = JSON.stringify(result.rules, null, 2);
    loadError.value = '';
    saveState.value = 'saved';
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
    saveState.value = 'error';
    text.value = '[]';
  }
}

onMounted(() => {
  void initSkin();
  void initLocale();
  void loadRules();
});
onBeforeUnmount(clearTimers);

function updateRules(rulesStr: string, version = draftVersion): Promise<void> {
  clearTimers();
  const task = saveQueue.then(() => performUpdateRules(rulesStr, version));
  saveQueue = task.catch(() => undefined);
  return task;
}

async function performUpdateRules(rulesStr: string, version: number): Promise<void> {
  if (version === draftVersion) {
    saveState.value = 'saving';
  }
  try {
    const rules = JSON.parse(rulesStr);
    if (!Array.isArray(rules)) throw new Error(t('invalidRules'));
    const result = (await browser.runtime.sendMessage({
      type: 'ajaxTools_dnr',
      action: 'save',
      rules,
      baseRevision: revision.value,
    })) as { revision?: number; conflict?: boolean; error?: string };
    if (result?.conflict) {
      throw new Error(t('dnrSaveConflict'));
    }
    if (!Number.isInteger(result?.revision)) throw new Error(result?.error ?? 'dnr-save-failed');
    revision.value = result.revision!;
    if (version === draftVersion) {
      saveState.value = 'saved';
      saveError.value = '';
    } else {
      saveState.value = 'unsaved';
      clearTimers();
      changeTimer = setTimeout(() => {
        void updateRules(editorRef.value?.getValue() ?? text.value, draftVersion);
      }, 0);
    }
  } catch (error) {
    if (version === draftVersion) {
      saveState.value = 'error';
      saveError.value = error instanceof Error ? error.message : String(error);
    } else {
      saveState.value = 'unsaved';
      clearTimers();
      changeTimer = setTimeout(() => {
        void updateRules(editorRef.value?.getValue() ?? text.value, draftVersion);
      }, 0);
    }
    console.error('[Ajax Tools] DNR save failed', error);
  }
}

function onDidChange(value: string): void {
  draftVersion += 1;
  clearTimers();
  saveState.value = 'unsaved';
  // 停手 1 秒后再开始 6 秒倒计时，避免边输入边保存把规则写坏
  changeTimer = setTimeout(() => {
    autoSaveTimer = setTimeout(() => {
      void updateRules(value, draftVersion);
    }, 6000);
  }, 1000);
}

function onSave(): void {
  void updateRules(editorRef.value?.getValue() ?? text.value, draftVersion);
}
</script>
