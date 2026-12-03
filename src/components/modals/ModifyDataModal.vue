<template>
  <n-modal v-model:show="visible" preset="card" :title="t('editRule')" style="width:96%;max-width:1040px;" :bordered="false">
    <!--
      URL 与别名提到顶部直接可改。
      它们原本在「筛选」标签页里，而弹窗默认停在「响应」页 —— 用户改 URL 得先猜到
      去筛选页找，实际用起来就像「不能改」。这两个是规则的标识，属于最常改的字段，
      不该藏在需要二次导航的地方。
    -->
    <div class="ajax-tools-modal-identity">
      <n-input
        v-model:value="alias"
        class="at-identity-alias"
        size="small"
        :placeholder="t('aliasPlaceholder')"
      />
      <n-input
        v-model:value="request"
        class="at-identity-url"
        size="small"
        spellcheck="false"
        :placeholder="t('matchingUrl')"
      >
        <template #prefix>
          <span class="at-identity-kicker">{{ t('matchedUrl') }}</span>
        </template>
      </n-input>
      <span class="at-kind-badge" :class="`kind-${currentRuleKind === 'binary' ? 'bin' : currentRuleKind}`">
        {{ RULE_KIND_LABEL[currentRuleKind] }}
      </span>
    </div>
    <n-tabs :value="activeTab" size="small" type="line" @update:value="onTabChange">
      <n-tab-pane v-for="tab in tabs" :key="tab.name" :name="tab.name" :tab="tab.label">
        <template v-if="tab.name === 'Response'">
          <div class="ajax-tools-field">
            <span class="ajax-tools-field-label">{{ t('statusCode') }}</span>
            <n-input v-model:value="replacementStatusCode" class="ajax-tools-status-input" maxlength="3"
                     placeholder="200"
            />
            <span class="ajax-tools-field-hint">{{ t('statusCodeHint') }}</span>
          </div>
          <div class="ajax-tools-field">
            <span class="ajax-tools-field-label">{{ t('typeLabel') }}</span>
            <n-select size="small" style="width:180px;" :value="responseLanguage"
                      :options="responseTypeOptions" @update:value="onTypeSelect"
            />
            <span class="ajax-tools-field-hint">{{ typeHint }}</span>
          </div>
          <p v-if="binaryMissing" class="at-modal-hint is-danger">{{ t('binaryMissingHint') }}</p>
          <div v-if="isSseRule" class="at-modal-behavior">
            <span>{{ t('sseBehavior') }}</span>
            <n-switch v-model:value="sseKeepOpen" size="small" />
            <span class="at-modal-hint" style="margin:0;">{{ sseKeepOpen ? t('sseKeepOpenHint') : t('sseCloseHint') }}</span>
          </div>
          <p v-if="isWsRule" class="at-modal-hint">{{ t('wsRuleHint') }}</p>
          <p v-if="isBinaryRule" class="at-modal-hint">{{ t('binaryRuleHint') }}</p>
        </template>
        <template v-else-if="tab.name === 'Filters'">
          <div class="ajax-tools-field">
            <span class="ajax-tools-field-label">{{ t('matchTypeLabel') }}</span>
            <n-select v-model:value="matchType" size="small" style="width:150px;" :options="matchTypeOptions" />
            <span class="ajax-tools-field-label">{{ t('methodLabel') }}</span>
            <n-select v-model:value="matchMethod" size="small" style="width:120px;"
                      :options="[{ label: t('anyMethod'), value: '' }, ...HTTP_METHOD_MAP.map(m => ({ label: m, value: m }))]"
            />
          </div>
          <div class="ajax-tools-field">
            <span class="ajax-tools-field-label">{{ t('pageScope') }}</span>
            <n-input v-model:value="pageUrlFilter" size="small" :placeholder="t('pageFilterPlaceholder')" />
          </div>
          <FilterListEditor v-model="filters" v-model:mode="filterMode" />
        </template>
        <template v-else-if="tab.name === 'Request'">
          <div class="ajax-tools-field">
            <span class="ajax-tools-field-label">{{ t('methodLabel') }}</span>
            <n-select v-model:value="replacementMethod" size="small" style="width:132px;"
                      :options="[{ label: t('anyMethod'), value: '' }, ...HTTP_METHOD_MAP.map(m => ({ label: m, value: m }))]"
            />
          </div>
          <div class="ajax-tools-field">
            <span class="ajax-tools-field-label">{{ t('replacementUrl') }}</span>
            <n-input v-model:value="replacementUrl" :placeholder="t('replaceUrlPlaceholder')" />
          </div>
        </template>
        <template v-else>
          <p class="at-modal-hint">{{ t('payloadHint') }}</p>
        </template>
      </n-tab-pane>
    </n-tabs>

    <!-- 二进制：整块替换编辑器；SSE/WS：帧预览 + 对应语言；其它：Monaco -->
    <BinaryRuleEditor
      v-if="activeTab === 'Response' && isBinaryMode"
      :item="binaryItem"
      @update="onBinaryUpdate"
      @clear="onBinaryClear"
    />
    <template v-else-if="activeTab !== 'Filters'">
      <StreamFrames
        v-if="activeTab === 'Response' && (isSseRule || isWsRule)"
        :text="displayText"
        :kind="isSseRule ? 'sse' : 'websocket'"
        :limit="4"
      />
      <MonacoEditor
        ref="editorRef"
        :language="currentLanguage"
        :language-select-options="currentLanguageOptions"
        :text="displayText"
        :examples="currentExamples"
        editor-height="calc(100vh - 400px)"
        @update:language="onEditorLanguageChange"
        @save="handleOk"
      >
        <template #right>
          <button
            v-if="activeTab === 'Response' && (isSseRule || isWsRule)"
            type="button"
            class="at-editor-btn"
            :title="t('formatStream')"
            @click="formatStream"
          >
            <AppIcon name="format" :size="13" />
            <span class="at-editor-btn-label">{{ t('formatStream') }}</span>
          </button>
        </template>
      </MonacoEditor>
    </template>
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" @click="handleOk">{{ t('save') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import MonacoEditor from '../editor/MonacoEditor.vue';
import AppIcon from '../ui/AppIcon.vue';
import BinaryRuleEditor from '../rules/BinaryRuleEditor.vue';
import FilterListEditor from '../rules/FilterListEditor.vue';
import StreamFrames from '../rules/StreamFrames.vue';
import type { BinaryMetaInfo, FilterMode, RuleFilter } from '../../types';
import { HTTP_METHOD_MAP } from '../../utils/rules/constants';
import { textKindOf, formatTextByKind } from '../../utils/rules/textKind';
import { HEADERS_EXAMPLES, REQUEST_PAYLOAD_EXAMPLES, RESPONSE_EXAMPLES, SSE_EXAMPLES, WS_EXAMPLES } from '../../utils/rules/examples';
import { ruleKindOf, languageToStreamKind, ruleKindToLanguage, RULE_KIND_LABEL } from '../../utils/rules/kind';
import { t } from '../../utils/i18n';
import { getEntry, putEntry } from '../../utils/storage/responseCache';

export interface ModifyDataModalOnSave {
  groupIndex: number;
  interfaceIndex: number;
  /** 规则稳定标识：用 key 定位，避免列表变化后数字下标失效导致保存丢失 */
  ruleKey: string;
  request: string;
  replacementMethod: string;
  replacementUrl: string;
  replacementStatusCode: string;
  headersEditorValue: string;
  requestPayloadEditorValue: string;
  responseEditorValue: string;
  language: string;
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  sseKeepOpen: boolean;
  streamKind?: 'ws' | 'sse';
  alias: string;
  matchType: string;
  matchMethod: string;
  pageUrlFilter: string;
  filters: RuleFilter[];
  filterMode: FilterMode;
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
  binaryMeta?: BinaryMetaInfo;
  streamKind?: 'ws' | 'sse';
  sseKeepOpen?: boolean;
  /** 匹配配置（筛选页签） */
  alias?: string;
  matchType?: string;
  matchMethod?: string;
  pageUrlFilter?: string;
  filters?: RuleFilter[];
  filterMode?: FilterMode;
}

const emit = defineEmits<{ (e: 'save', payload: ModifyDataModalOnSave): void }>();

/** 响应体可选类型：除 json/javascript 外，还支持纯文本 / SSE / WebSocket / 标记语言 / 二进制文件 */
const RESPONSE_TYPE_OPTIONS = [
  'json', 'javascript', 'text/plain', 'html', 'xml', 'css', 'markdown', 'sse', 'websocket', 'binary',
];

const visible = ref(false);
const groupIndex = ref(0);
const alias = ref('');
const matchType = ref('normal');
const matchMethod = ref('');
const pageUrlFilter = ref('');
const filters = ref<RuleFilter[]>([]);
const filterMode = ref<FilterMode>('all');
const binaryMeta = ref<BinaryMetaInfo | undefined>(undefined);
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

const tabs = computed(() => [
  { name: 'Response', label: t('responseTab') },
  { name: 'Filters', label: t('filtersLabel') },
  { name: 'Request', label: t('requestTab') },
  { name: 'RequestPayload', label: t('payloadTab') },
]);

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
  // Response 的类型选择移到页签里的显式下拉（二进制时编辑器会隐藏，不能依赖 Monaco 工具栏）
  return [];
});
const isBinaryMode = computed(() => responseLanguage.value === 'binary' || !!binaryKey.value);
const typeHint = computed(() => {
  const kind = textKindOf({ language: responseLanguage.value, streamKind: streamKind.value, binaryKey: binaryKey.value });
  if (kind === 'json') return t('typeHintJson');
  if (kind === 'javascript') return t('typeHintJs');
  if (kind === 'sse') return t('typeHintSse');
  if (kind === 'websocket') return t('typeHintWs');
  if (kind === 'binary') return t('binaryDropDesc');
  return t('typeHintText');
});
const responseTypeOptions = RESPONSE_TYPE_OPTIONS.map((value) => ({ label: value, value }));
const matchTypeOptions = computed(() => [
  { label: t('normal'), value: 'normal' },
  { label: t('regex'), value: 'regex' },
  { label: t('filterOpEq'), value: 'eq' },
  { label: t('filterOpNeq'), value: 'neq' },
  { label: t('filterOpNcontains'), value: 'ncontains' },
]);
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
  alias.value = p.alias ?? '';
  matchType.value = p.matchType || 'normal';
  matchMethod.value = p.matchMethod ?? '';
  pageUrlFilter.value = p.pageUrlFilter ?? '';
  filters.value = (p.filters ?? []).map((filter) => ({ ...filter }));
  filterMode.value = p.filterMode === 'any' ? 'any' : 'all';
  replacementMethod.value = p.replacementMethod;
  replacementUrl.value = p.replacementUrl;
  replacementStatusCode.value = p.replacementStatusCode;
  // 打开时不做任何自动格式化：规则里存的是什么就显示什么。
  // 想美化就点编辑器工具栏的「格式化」，或者关掉弹窗在侧栏点「≡ 格式化」。
  headersText.value = p.headersText;
  requestPayloadText.value = p.requestPayloadText;
  // 显示的类型必须与引擎实际行为一致：旧数据/导入的 JSON 可能只有 streamKind，没有对应 language
  const kind = ruleKindOf({ streamKind: p.streamKind, language: p.responseLanguage, binaryKey: p.binaryKey });
  responseLanguage.value = (kind === 'sse' || kind === 'ws')
    ? ruleKindToLanguage(kind)
    : p.responseLanguage;
  responseText.value = p.responseText;
  binaryKey.value = p.binaryKey;
  binaryMeta.value = p.binaryMeta;
  binaryFileName.value = p.binaryKey ? (p.binaryMeta?.name || t('localFile')) : '';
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
      binaryFileName.value = (blob as File).name || binaryMeta.value?.name || t('localFile');
      binaryMeta.value = {
        name: (blob as File).name || binaryMeta.value?.name || t('localFile'),
        size: blob.size,
        mime: entry?.mime || blob.type || 'application/octet-stream',
      };
    }
  } catch { /* 读不到就保留占位文本 */ }
}

function saveCurrentEditor() {
  const v = editorRef.value?.getValue();
  if (v === undefined) return;
  if (activeTab.value === 'Response') {
    // 二进制规则：编辑器显示的是提示文本，不作为 responseText 保存
    if (!isBinaryMode.value) responseText.value = v;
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

function onTypeSelect(language: string): void {
  responseLanguage.value = language;
  streamKind.value = languageToStreamKind(language);
  if (language !== 'binary' && binaryKey.value) {
    binaryKey.value = undefined;
    binaryMeta.value = undefined;
  }
}

function onBinaryUpdate(payload: { binaryKey: string; binaryMeta: BinaryMetaInfo }): void {
  binaryKey.value = payload.binaryKey;
  binaryMeta.value = payload.binaryMeta;
  responseLanguage.value = 'binary';
  streamKind.value = undefined;
  responseText.value = '';
  displayText.value = '';
}

function onBinaryClear(): void {
  binaryKey.value = undefined;
  binaryMeta.value = undefined;
  responseLanguage.value = 'text/plain';
  displayText.value = responseText.value;
}

/** SSE / WS 的「规范帧」：与行内格式化共用同一份实现 */
function formatStream(): void {
  saveCurrentEditor();
  const kind = textKindOf({ language: responseLanguage.value, streamKind: streamKind.value });
  const next = formatTextByKind(responseText.value, kind);
  if (next === responseText.value) return;
  responseText.value = next;
  displayText.value = next;
}

const binaryItem = computed(() => ({
  key: ruleKey.value,
  open: true,
  matchType: matchType.value,
  matchMethod: matchMethod.value,
  request: request.value,
  requestDes: alias.value,
  replacementMethod: replacementMethod.value,
  replacementUrl: replacementUrl.value,
  replacementStatusCode: replacementStatusCode.value,
  headers: headersText.value,
  requestPayloadText: requestPayloadText.value,
  responseText: responseText.value,
  language: responseLanguage.value,
  binaryKey: binaryKey.value,
  binaryMeta: binaryMeta.value,
}));

function handleOk() {
  saveCurrentEditor();
  // 类型完全由 Response 下拉派生：选 json 即普通 HTTP，选 sse/websocket 才是流规则。
  // 旧实现是 `streamKind ?? 推断`，流规则一旦建立就再也改不回 HTTP（下拉改 json 也没用）。
  const finalStreamKind = languageToStreamKind(responseLanguage.value);
  emit('save', {
    groupIndex: groupIndex.value,
    interfaceIndex: interfaceIndex.value,
    ruleKey: ruleKey.value,
    request: request.value,
    replacementMethod: replacementMethod.value,
    replacementUrl: replacementUrl.value,
    replacementStatusCode: replacementStatusCode.value,
    headersEditorValue: headersText.value,
    requestPayloadEditorValue: requestPayloadText.value,
    responseEditorValue: responseText.value,
    language: responseLanguage.value,
    binaryKey: binaryKey.value,
    binaryMeta: binaryMeta.value,
    sseKeepOpen: sseKeepOpen.value,
    streamKind: finalStreamKind,
    alias: alias.value,
    matchType: matchType.value,
    matchMethod: matchMethod.value,
    pageUrlFilter: pageUrlFilter.value,
    filters: filters.value.map((filter) => ({ ...filter })),
    filterMode: filterMode.value,
  });
  visible.value = false;
}

defineExpose({ openModal });
</script>
