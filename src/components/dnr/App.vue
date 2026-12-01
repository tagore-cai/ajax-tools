<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import MonacoEditor from '../MonacoEditor.vue';
import { DECLARATIVE_NET_REQUEST_EXAMPLES } from '../../utils/examples';
import { popupWindow } from '../../utils/pictureInPicture';

import { assetUrl } from '../../utils/runtime';
import { initSkin, isDark } from '../../utils/skin';
import { darkTheme } from 'naive-ui';

const win = window; // 供模板使用
const text = ref('[]');
const tip = ref('');
const editorRef = ref<InstanceType<typeof MonacoEditor> | null>(null);
let updateTimer: ReturnType<typeof setTimeout> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

onMounted(() => {
  void initSkin();
  browser.declarativeNetRequest.getDynamicRules().then((rules) => {
    text.value = JSON.stringify(rules, null, 2);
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
  <n-config-provider :theme="isDark ? darkTheme : null">
  <MonacoEditor
    ref="editorRef"
    :theme="isDark ? 'vs-dark' : 'vs'"
    language="json"
    :language-select-options="[]"
    :text="text"
    :examples="DECLARATIVE_NET_REQUEST_EXAMPLES"
    :editor-height="win.innerHeight - 50"
    @did-change-content="onDidChange"
    @save="onSave"
  >
    <template #left>
      <span title="save" style="cursor:pointer;font-size:18px;" @click="onSave">💾</span>
      <span :style="{ color: tip.startsWith('Save failed') ? 'red' : '#999' }">{{ tip }}</span>
    </template>
    <template #right>
      <a href="https://github.com/PengChen96/ajax-tools#support-blocking-or-modifying-network-requests-using-specified-declarative-rules-through-chromedeclarativenetrequest"
        target="_blank" rel="noreferrer" style="color:inherit;">Docs</a>
    </template>
    <template #right-most>
      <i class="c-iconfont c-icon-zoomout" title="Picture in picture"
        style="cursor:pointer;" @click="popupWindow(assetUrl('dnr.html'))" />
    </template>
  </MonacoEditor>
  </n-config-provider>
</template>
