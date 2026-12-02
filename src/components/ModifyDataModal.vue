<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import MonacoEditor from './MonacoEditor.vue';
import { HTTP_METHOD_MAP } from '../utils/constants';
import { putEntry, getEntry } from '../utils/responseCache';
import { HEADERS_EXAMPLES, REQUEST_PAYLOAD_EXAMPLES, RESPONSE_EXAMPLES, SSE_EXAMPLES, WS_EXAMPLES } from '../utils/examples';
import { ruleKindOf, languageToStreamKind, ruleKindToLanguage } from '../utils/ruleKind';
import { prettyJsonIfValid } from '../utils/jsonText';

export interface ModifyDataModalOnSave {
  groupIndex: number;
  interfaceIndex: number;
  /** 规则稳定标识：用 key 定位，避免列表变化后数字下标失效导致保存丢失 */
  ruleKey: string;
  replacementMethod: string;
  replacementUrl: string;
  replacementStatusCode: string;
  headersEditorValue: string;
  requestPayloadEditorValue: string;
  responseEditorValue: string;
  language: string;
  binaryKey?: string;
  sseKeepOpen: boolean;
  streamKind?: 'ws' | 'sse';
}
interface OpenModalProps {
  groupIndex: number;
  interfaceIndex: number;
  ruleKey: string;
  activeTab: string;
  request: string;
  replacementMethod: string;
  replacementUrl: string;
  replacementStatusCode: string;
  headersText: string;
  requestPayloadText: string;
  responseLanguage: string;
  responseText: string;
  binaryKey?: string;
  streamKind?: 'ws' | 'sse';
  sseKeepOpen?: boolean;
}

const emit = defineEmits<{ (e: 'save', payload: ModifyDataModalOnSave): void }>();

/** 响应体可选类型：除 json/javascript 外，还支持纯文本 / SSE / WebSocket / 标记语言 / 二进制文件 */
const RESPONSE_TYPE_OPTIONS = [
  'json', 'javascript', 'text/plain', 'html', 'xml', 'css', 'markdown', 'sse', 'websocket', 'binary',
];

const visible = ref(false);
const groupIndex = ref(0);
const interfaceIndex = ref(0);
const ruleKey = ref('');
const activeTab = ref('Response');
const request = ref('');
const replacementMethod = ref('');
const replacementUrl = ref('');
const replacementStatusCode = ref('200');
const headersText = ref('');
const requestPayloadText = ref('');
const responseLanguage = ref('json');
const responseText = ref('');
const binaryKey = ref<string | undefined>(undefined);
const binaryFileName = ref('');
const streamKind = ref<'ws' | 'sse' | undefined>(undefined);
const sseKeepOpen = ref(false);
/** 规则类型由 Response 下拉（language）唯一决定，避免出现「显示 json、实际仍走 SSE」的死锁 */
const currentRuleKind = computed(() => ruleKindOf({
  streamKind: streamKind.value,
  language: responseLanguage.value,
  binaryKey: binaryKey.value,
}));
const isSseRule = computed(() => currentRuleKind.value === 'sse');
const isWsRule = computed(() => currentRuleKind.value === 'ws');
const isBinaryRule = computed(() => currentRuleKind.value === 'binary');
/** 选了 binary 类型但没挑文件：保存后没有 binaryKey，规则实际按普通 HTTP 处理，必须提示 */
const binaryMissing = computed(() => responseLanguage.value === 'binary' && !binaryKey.value);

/**
 * 单一 Monaco 实例（避免多实例在扩展页创建 worker 时死锁主线程）。
 * 三个 tab 的文本分别保存在 refs，切 tab 时保存当前内容并切换编辑器显示的文本/语言。
 */
const editorRef = ref<InstanceType<typeof MonacoEditor> | null>(null);

/**
 * 传给编辑器的语言就是**业务类型**（sse / websocket / binary...）：
 * Monaco 内部 id 的映射由 MonacoEditor 自己做，否则下拉框会把 plaintext 显示给用户。
 */
const currentLanguage = computed(() => {
  if (activeTab.value === 'Response') return responseLanguage.value;
  if (activeTab.value === 'Request') return 'json';
  return 'javascript';
});
const currentExamples = computed(() => {
  if (activeTab.value === 'Response') {
    const kind = languageToStreamKind(responseLanguage.value);
    if (kind === 'sse') return SSE_EXAMPLES;
    if (kind === 'ws') return WS_EXAMPLES;
    return RESPONSE_EXAMPLES;
  }
  if (activeTab.value === 'Request') return HEADERS_EXAMPLES;
  return REQUEST_PAYLOAD_EXAMPLES;
});
const currentLanguageOptions = computed(() => {
  if (activeTab.value === 'RequestPayload') return ['javascript'];
  if (activeTab.value === 'Request') return ['json', 'javascript'];
  return RESPONSE_TYPE_OPTIONS;
});
const currentText = computed(() => {
  if (activeTab.value === 'Response') return responseText.value;
  if (activeTab.value === 'Request') return headersText.value;
  return requestPayloadText.value;
});

/** 编辑器显示文本跟随 tab（避免 MonacoEditor 内部 setValue 触发写回循环） */
const displayText = ref('');
watch(
  [currentText, activeTab],
  () => { displayText.value = currentText.value; },
  { immediate: true },
);

function openModal(p: OpenModalProps) {
  groupIndex.value = p.groupIndex;
  interfaceIndex.value = p.interfaceIndex;
  ruleKey.value = p.ruleKey;
  activeTab.value = p.activeTab;
  request.value = p.request;
  replacementMethod.value = p.replacementMethod;
  replacementUrl.value = p.replacementUrl;
  replacementStatusCode.value = p.replacementStatusCode;
  // 捕获来的响应体大多是压缩成一行，直接丢进 Monaco 只有一行、没法看也没法改；
  // 打开时先按 JSON 美化，SSE / WS 帧 / 纯文本 / JS 函数不受影响（只美化合法 JSON）
  headersText.value = prettyJsonIfValid(p.headersText);
  requestPayloadText.value = prettyJsonIfValid(p.requestPayloadText);
  // 显示的类型必须与引擎实际行为一致：旧数据/导入的 JSON 可能只有 streamKind，没有对应 language
  const kind = ruleKindOf({ streamKind: p.streamKind, language: p.responseLanguage, binaryKey: p.binaryKey });
  responseLanguage.value = (kind === 'sse' || kind === 'ws')
    ? ruleKindToLanguage(kind)
    : p.responseLanguage;
  responseText.value = prettyJsonIfValid(p.responseText);
  binaryKey.value = p.binaryKey;
  binaryFileName.value = p.binaryKey ? '(binary file)' : '';
  if (p.binaryKey) void loadBinaryFileName(p.binaryKey);
  streamKind.value = p.streamKind;
  sseKeepOpen.value = p.sseKeepOpen ?? false;
  displayText.value = currentText.value;
  visible.value = true;
}

/** 二进制文件名从 IDB 读：规则里只存 key，打开弹窗时补上真实文件名 */
async function loadBinaryFileName(key: string): Promise<void> {
  try {
    const entry = await getEntry('blob', key);
    const blob = entry?.blob as Blob | undefined;
    if (blob && binaryKey.value === key) {
      binaryFileName.value = (blob as File).name || '本地文件';
    }
  } catch { /* 读不到就保留占位文本 */ }
}

function saveCurrentEditor() {
  const v = editorRef.value?.getValue();
  if (v === undefined) return;
  if (activeTab.value === 'Response') {
    // 二进制规则：编辑器显示的是提示文本，不作为 responseText 保存
    if (!binaryKey.value) responseText.value = v;
  } else if (activeTab.value === 'Request') headersText.value = v;
  else requestPayloadText.value = v;
}
function onTabChange(next: string) {
  saveCurrentEditor();
  activeTab.value = next;
  displayText.value = currentText.value;
}

/** 编辑器内切换类型时同步回规则（保存的是用户选择的类型，不是 Monaco 内部 id） */
function onEditorLanguageChange(lang: string) {
  if (activeTab.value !== 'Response') return;
  responseLanguage.value = lang;
  // 下拉是规则类型的唯一来源：切回 json/html 时同步清掉 streamKind，
  // 否则旧值会一直把规则按流规则拦截（这就是「改成 json 也不生效」的根因）
  streamKind.value = languageToStreamKind(lang);
}

/** 选本地文件作为二进制响应：Blob 直接存 IDB（无 base64 膨胀），规则只记 binaryKey */
async function onSelectBinaryFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const key = `bin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await putEntry<'blob'>({
      key,
      type: 'blob',
      blob: file, // File 是 Blob 子类，直接存，IDB 原生支持
      hostname: '',
      ruleKey: key,
      mime: file.type || 'application/octet-stream',
      url: '',
    });
    binaryKey.value = key;
    binaryFileName.value = file.name;
    // 编辑器显示提示文本（实际响应体是 Blob，不塞 base64）
    responseText.value = '';
    displayText.value = `[Binary file] ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  } catch (e) {
    console.error('[Ajax Tools] 保存二进制文件失败', e);
  }
  input.value = ''; // 允许重复选同一文件
}

function handleOk() {
  saveCurrentEditor();
  // 类型完全由 Response 下拉派生：选 json 即普通 HTTP，选 sse/websocket 才是流规则。
  // 旧实现是 `streamKind ?? 推断`，流规则一旦建立就再也改不回 HTTP（下拉改 json 也没用）。
  const finalStreamKind = languageToStreamKind(responseLanguage.value);
  emit('save', {
    groupIndex: groupIndex.value,
    interfaceIndex: interfaceIndex.value,
    ruleKey: ruleKey.value,
    replacementMethod: replacementMethod.value,
    replacementUrl: replacementUrl.value,
    replacementStatusCode: replacementStatusCode.value,
    headersEditorValue: headersText.value,
    requestPayloadEditorValue: requestPayloadText.value,
    responseEditorValue: responseText.value,
    language: responseLanguage.value,
    binaryKey: binaryKey.value,
    sseKeepOpen: sseKeepOpen.value,
    streamKind: finalStreamKind,
  });
  visible.value = false;
}

defineExpose({ openModal });
</script>

<template>
  <n-modal v-model:show="visible" preset="card" title="Edit" style="width:98%;max-width:1080px;" :bordered="false">
    <div class="ajax-tools-modal-urlbar">
      <span class="ajax-tools-modal-kicker">Matched URL</span>
      <code class="ajax-tools-modal-url" :title="request">{{ request }}</code>
    </div>
    <n-tabs :value="activeTab" size="small" type="line" @update:value="onTabChange">
      <n-tab-pane name="Response" tab="Response">
        <div class="ajax-tools-field">
          <span class="ajax-tools-field-label">Status Code</span>
          <n-input v-model:value="replacementStatusCode" class="ajax-tools-status-input" maxlength="3"
            placeholder="200" />
          <span class="ajax-tools-field-hint">留空表示不修改状态码</span>
        </div>
        <div class="ajax-tools-file-row">
          <label class="ajax-tools-file-btn" title="Use a local file as binary response">
            <span class="ajax-tools-file-btn-icon">📁</span> 选择本地文件
            <input type="file" style="display:none;" @change="onSelectBinaryFile" />
          </label>
          <span v-if="binaryFileName" class="ajax-tools-file-name">{{ binaryFileName }}</span>
          <n-button v-if="binaryKey" size="tiny" quaternary @click="binaryKey = undefined; binaryFileName = ''; displayText = ''">清除</n-button>
        </div>
        <div v-if="binaryMissing" style="font-size:12px;color:#d4380d;margin-bottom:8px;">
          响应类型选了 binary，但还没选择文件 —— 保存后该规则会按普通 HTTP 规则处理。
        </div>
        <div v-if="isSseRule" style="display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;">
          <span>SSE 连接：</span>
          <n-switch v-model:value="sseKeepOpen" size="small" />
          <span>{{ sseKeepOpen ? '发完后保持长连接' : '发完即结束（默认）' }}</span>
        </div>
        <div v-if="isWsRule" style="font-size:12px;color:#999;margin-bottom:8px;line-height:1.6;">
          WebSocket 规则：每行一帧，<code>&lt; 帧内容</code> 为下行帧，<code>&gt; 帧内容</code> 为「客户端发送后回帧」；
          连接在页面主动 close 前保持打开。
        </div>
        <div v-if="isBinaryRule" style="font-size:12px;color:#999;margin-bottom:8px;">
          二进制规则：响应体取自本地文件，编辑器中不保存文本内容。
        </div>
      </n-tab-pane>
      <n-tab-pane name="Request" tab="Request">
        <n-card title="Replacement Request URL" size="small" style="margin-bottom:8px;">
          <div style="display:flex;gap:4px;">
            <n-select
              v-model:value="replacementMethod"
              size="small"
              style="width:120px;"
              :options="[{ label: '*(same)', value: '' }, ...HTTP_METHOD_MAP.map(m => ({ label: m, value: m }))]"
            />
            <n-input v-model:value="replacementUrl" placeholder="URL to replace with" />
          </div>
        </n-card>
      </n-tab-pane>
      <n-tab-pane name="RequestPayload" tab="Request Payload">
        <div style="font-size:12px;color:#999;">编辑请求载荷（支持字符串函数 / Mock.js）</div>
      </n-tab-pane>
    </n-tabs>
    <!-- 单一 Monaco 实例常驻：切 tab 只改 text/language props，不销毁重建 -->
    <MonacoEditor
      ref="editorRef"
      :language="currentLanguage"
      :language-select-options="currentLanguageOptions"
      :text="displayText"
      @update:language="onEditorLanguageChange"
      :examples="currentExamples"
      editor-height="calc(100vh - 380px)"
    />
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="visible = false">Cancel</n-button>
        <n-button size="small" type="primary" @click="handleOk">Save</n-button>
      </div>
    </template>
  </n-modal>
</template>
