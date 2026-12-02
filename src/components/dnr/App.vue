<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import MonacoEditor from '../MonacoEditor.vue';
import { DECLARATIVE_NET_REQUEST_EXAMPLES } from '../../utils/examples';
import { popupWindow } from '../../utils/pictureInPicture';

import { assetUrl } from '../../utils/runtime';
import { initSkin, isDark } from '../../utils/skin';
import { darkTheme } from 'naive-ui';
import { t, initLocale } from '../../utils/i18n';

const text = ref('[]');
const tip = ref('');
/** 说明面板：用 overlay 而不是占位块，避免压缩编辑区高度（verify-layout 有高度断言） */
const showHelp = ref(false);
const loadError = ref('');
/** 官方参考：写规则时的字段语义都在这些页面里 */
const REFS = [
  { label: 'declarativeNetRequest API', url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest' },
  { label: 'Rule（id / priority / action / condition）', url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-Rule' },
  { label: 'RuleAction（block / redirect / modifyHeaders / allow）', url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-RuleAction' },
  { label: 'RuleCondition（urlFilter / regexFilter / requestDomains…）', url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-RuleCondition' },
  { label: 'ResourceType 枚举', url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#type-ResourceType' },
  { label: 'manifest 里的 declarative_net_request 配置', url: 'https://developer.chrome.com/docs/extensions/reference/manifest/declarative-net-request' },
  { label: 'testMatchOutcome（哪条规则命中了）', url: 'https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest#method-testMatchOutcome' },
];
const editorRef = ref<InstanceType<typeof MonacoEditor> | null>(null);
let updateTimer: ReturnType<typeof setTimeout> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

onMounted(() => {
  void initSkin();
  void initLocale();
  // 读不到要能看出来：之前没有 catch，API 不可用时页面会静默显示 []，像「规则全丢了」
  browser.declarativeNetRequest.getDynamicRules()
    .then((rules) => {
      text.value = JSON.stringify(rules, null, 2);
      loadError.value = '';
    })
    .catch((error: unknown) => {
      loadError.value = error instanceof Error ? error.message : String(error);
      tip.value = t('dnrLoadFailed');
    });
});
onBeforeUnmount(() => {
  if (updateTimer) clearTimeout(updateTimer);
  if (debounceTimer) clearTimeout(debounceTimer);
});

function updateRules(rulesStr: string) {
  try {
    tip.value = 'Saving ...';
    const rules = JSON.parse(rulesStr);
    browser.declarativeNetRequest.getDynamicRules().then(async (rulesList) => {
      try {
        await browser.declarativeNetRequest.updateDynamicRules({
          removeRuleIds: rulesList.map(v => v.id),
          addRules: rules,
        });
        tip.value = 'Saved success !';
      } catch (e) {
        console.error(e);
        tip.value = 'Save failed !';
      }
    });
  } catch {
    tip.value = 'Save failed !';
  }
}

function onDidChange(value: string) {
  if (updateTimer) clearTimeout(updateTimer);
  if (debounceTimer) clearTimeout(debounceTimer);
  tip.value = 'Content is changed.';
  debounceTimer = setTimeout(() => {
    tip.value = 'Save in 6 seconds.';
    updateTimer = setTimeout(() => updateRules(value), 6000);
  }, 1000);
}

function onSave() {
  if (updateTimer) clearTimeout(updateTimer);
  updateRules(editorRef.value?.getValue() ?? text.value);
}
</script>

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
      <span title="save" style="cursor:pointer;font-size:18px;" @click="onSave">💾</span>
      <span :style="{ color: tip.startsWith('Save failed') ? 'red' : '#999' }">{{ tip }}</span>
    </template>
    <template #right>
      <span class="dnr-help-btn" :class="{ 'is-open': showHelp }" :title="t('dnrHelp')" @click="showHelp = !showHelp">?</span>
    </template>
    <template #right-most>
      <i class="c-iconfont c-icon-zoomout" title="Picture in picture"
        style="cursor:pointer;" @click="popupWindow(assetUrl('dnr.html'))" />
    </template>
  </MonacoEditor>
    <div v-if="showHelp" class="dnr-help-mask" @click="showHelp = false" />
    <aside v-if="showHelp" class="dnr-help-panel">
      <header class="dnr-help-head">
        <strong>{{ t('dnrWhat') }}</strong>
        <span class="dnr-help-close" @click="showHelp = false">×</span>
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
      <a class="dnr-help-rules" :href="assetUrl('main.html')" target="_blank" rel="noreferrer">{{ t('dnrGoRules') }} →</a>
    </aside>
  </div>
  </n-config-provider>
</template>
