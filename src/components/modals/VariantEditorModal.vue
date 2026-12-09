<template>
  <n-modal v-model:show="visible" preset="card" :title="t('editVariant')" style="width:96%;max-width:1040px;" :bordered="false">
    <!-- 只展示这条变体所属规则的 URL，只读：改 URL 是规则级操作，不在变体编辑器里做 -->
    <div class="ajax-tools-modal-identity is-readonly">
      <n-input
        v-model:value="variantName"
        class="at-identity-alias"
        size="small"
        :placeholder="t('variantNamePlaceholder')"
      />
      <code class="at-identity-request" :title="request">{{ request }}</code>
      <span class="at-kind-badge" :class="`kind-${currentRuleKind === 'binary' ? 'bin' : currentRuleKind}`">
        {{ RULE_KIND_LABEL[currentRuleKind] }}
      </span>
    </div>

    <!-- 条件：这是变体独有的，放最上面 -->
    <div class="at-ve-section">
      <div class="at-ve-label">
        {{ t('variantConditions') }}
        <span class="at-ve-hint">{{ t('variantConditionsHint') }}</span>
      </div>
      <FilterListEditor v-model="conditions" v-model:mode="conditionMode" :empty-text="t('variantCondEmpty')" />
    </div>

    <!-- 响应头 + 状态码 -->
    <div class="at-ve-section at-ve-row">
      <div class="at-ve-headers">
        <div class="at-ve-label">{{ t('responseHeaders') }}</div>
        <textarea
          v-model="responseHeaders"
          class="at-ve-headers-input"
          :placeholder="'content-type: application/json'"
          spellcheck="false"
          rows="2"
        ></textarea>
      </div>
      <div class="at-ve-status">
        <div class="at-ve-label">{{ t('statusCode') }}</div>
        <n-input
          v-model:value="statusCode"
          size="small"
          maxlength="3"
          inputmode="numeric"
          placeholder="200"
          :status="statusInvalid ? 'error' : undefined"
          :title="statusInvalid ? t('statusCodeInvalid') : t('statusCodeHint')"
        />
      </div>
      <!-- SSE 变体独有：发完是否保持长连接。放在响应头/状态码这一行旁边，不额外占一块 -->
      <div v-if="currentRuleKind === 'sse'" class="at-modal-behavior at-ve-sse-keep">
        <span>{{ t('sseBehavior') }}</span>
        <n-switch v-model:value="sseKeepOpen" size="small" />
        <span class="at-modal-hint" style="margin:0;">{{ sseKeepOpen ? t('sseKeepOpenHint') : t('sseCloseHint') }}</span>
      </div>
    </div>

    <!-- 响应体 -->
    <div class="at-ve-section">
      <div class="at-ve-label">
        {{ t('responseTab') }}
        <span class="at-ve-hint">{{ typeHint }}</span>
        <button
          v-if="!isBinaryMode && (isSseRule || isWsRule || responseLanguage === 'json')"
          type="button"
          class="at-ve-format"
          @click="onFormat"
        >
          {{ isSseRule || isWsRule ? t('formatStream') : t('formatJson') }}
        </button>
      </div>
      <BinaryRuleEditor
        v-if="isBinaryMode"
        :item="binaryItem"
        @update="onBinaryUpdate"
        @clear="onBinaryClear"
      />
      <template v-else>
        <MonacoEditor
          ref="editorRef"
          :language="responseLanguage"
          :text="responseText"
          :examples="responseExamples"
          @did-change-content="(v: string) => (responseText = v)"
        />
      </template>
    </div>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="visible = false">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" @click="onSave">{{ t('save') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
/**
 * 变体编辑器：只编辑「一个响应变体」自己的东西。
 *
 * 为什么不复用规则弹窗：变体是规则的子项，URL / 别名 / 匹配方式 / 页面范围
 * 都是规则级的，同一条 URL 下所有变体共享。把它们放进变体编辑器是概念错位，
 * 用户点变体铅笔时看到一堆和这个响应无关的字段，反而不知道该改哪。
 *
 * 职责边界：
 * - 这里：条件、响应体、响应头、状态码、类型
 * - 规则弹窗：别名、URL、方法、页面范围、替换 URL、请求体
 */
import { ref, computed } from 'vue';
import MonacoEditor from '../editor/MonacoEditor.vue';
import BinaryRuleEditor from '../rules/BinaryRuleEditor.vue';
import FilterListEditor from '../rules/FilterListEditor.vue';
import type { BinaryMetaInfo, FilterMode, RuleFilter } from '../../types';
import { textKindOf, formatTextByKind } from '../../utils/rules/textKind';
import { ruleKindOf, RULE_KIND_LABEL } from '../../utils/rules/kind';
import { statusCodeState } from '../../utils/rules/status';
import { JSON_RESPONSE_EXAMPLES, JS_RESPONSE_EXAMPLES, SSE_EXAMPLES, WS_EXAMPLES } from '../../utils/rules/examples';
import { t } from '../../utils/i18n';

export interface VariantEditorSave {
  /** 规则稳定标识（用 key 定位，避免列表变化后数字下标失效） */
  ruleKey: string;
  variantId: string;
  responseText: string;
  language: string;
  responseHeaders: string;
  statusCode: string;
  sseKeepOpen: boolean;
  streamKind?: 'ws' | 'sse';
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  /** 变体的筛选条件（与规则级 filters 是两套，互不影响） */
  conditions: RuleFilter[];
  conditionMode: FilterMode;
  name: string;
}

interface OpenProps {
  ruleKey: string;
  variantId: string;
  /** 变体名 */
  name?: string;
  /** 展示用：这条规则匹配的 URL，让用户知道自己在编辑哪条 */
  request: string;
  responseText: string;
  responseLanguage: string;
  responseHeaders: string;
  statusCode: string;
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  streamKind?: 'ws' | 'sse';
  sseKeepOpen?: boolean;
  conditions?: RuleFilter[];
  conditionMode?: FilterMode;
}

const visible = ref(false);
const ruleKey = ref('');
const variantId = ref('');
const request = ref('');
const variantName = ref('');
const responseText = ref('');
const responseLanguage = ref('json');
const responseHeaders = ref('');
const statusCode = ref('');
const binaryKey = ref<string | undefined>();
const binaryMeta = ref<BinaryMetaInfo | undefined>();
const streamKind = ref<'ws' | 'sse' | undefined>();
const sseKeepOpen = ref(false);
const conditions = ref<RuleFilter[]>([]);
const conditionMode = ref<FilterMode>('all');

const emit = defineEmits<{
  (e: 'save', payload: VariantEditorSave): void;
  (e: 'close'): void;
}>();

/** 当前变体属于哪种形态：决定展示二进制上传区还是文本编辑器 */
const currentRuleKind = computed(() => ruleKindOf({
  language: responseLanguage.value,
  binaryKey: binaryKey.value,
  streamKind: streamKind.value,
  sseKeepOpen: sseKeepOpen.value,
} as never));

const isBinaryMode = computed(() => currentRuleKind.value === 'binary');
const isSseRule = computed(() => currentRuleKind.value === 'sse');
const isWsRule = computed(() => currentRuleKind.value === 'ws');
const responseExamples = computed(() => {
  if (isSseRule.value) return SSE_EXAMPLES;
  if (isWsRule.value) return WS_EXAMPLES;
  if (responseLanguage.value === 'json') return JSON_RESPONSE_EXAMPLES;
  if (responseLanguage.value === 'javascript' || responseLanguage.value === 'js') return JS_RESPONSE_EXAMPLES;
  return [];
});

/** 状态码只在「填了但不合法」时报错；留空是合法配置（不改状态码） */
const statusInvalid = computed(() => statusCodeState(statusCode.value) === 'invalid');

const binaryItem = computed(() => ({
  key: '',
  open: true,
  matchType: 'normal',
  matchMethod: '',
  request: request.value,
  requestDes: '',
  alias: '',
  replacementMethod: '',
  replacementUrl: '',
  replacementStatusCode: statusCode.value,
  headers: '',
  requestPayloadText: '',
  responseText: '',
  language: responseLanguage.value,
  binaryKey: binaryKey.value,
  binaryMeta: binaryMeta.value,
}));

const typeHint = computed(() => {
  const kind = currentRuleKind.value;
  if (kind === 'binary') return t('binaryRuleHint');
  if (kind === 'sse') return t('typeHintSse');
  if (kind === 'ws') return t('typeHintWs');
  return responseLanguage.value === 'javascript' ? t('typeHintJs') : t('typeHintJson');
});

/** 响应体多行编辑器（Monaco 单实例，避免多实例创建 worker 死锁） */
const editorRef = ref<InstanceType<typeof MonacoEditor> | null>(null);

function openModal(props: OpenProps): void {
  ruleKey.value = props.ruleKey;
  variantId.value = props.variantId;
  request.value = props.request;
  variantName.value = props.name ?? '';
  responseText.value = props.responseText ?? '';
  responseLanguage.value = props.responseLanguage ?? 'json';
  responseHeaders.value = props.responseHeaders ?? '';
  statusCode.value = props.statusCode ?? '';
  binaryKey.value = props.binaryKey;
  binaryMeta.value = props.binaryMeta;
  streamKind.value = props.streamKind;
  sseKeepOpen.value = props.sseKeepOpen ?? false;
  conditions.value = (props.conditions ?? []).map((c) => ({ ...c }));
  conditionMode.value = props.conditionMode ?? 'all';
  visible.value = true;
}

function onBinaryUpdate(payload: { binaryKey: string; binaryMeta: BinaryMetaInfo }): void {
  binaryKey.value = payload.binaryKey;
  binaryMeta.value = payload.binaryMeta;
  // 上传二进制后类型就是 binary，和规则侧的判定保持一致
  responseLanguage.value = 'binary';
}

function onBinaryClear(): void {
  // 只解除引用：IDB 里的 Blob 由规则侧按「是否还有其它规则引用」统一回收
  binaryKey.value = undefined;
  binaryMeta.value = undefined;
}

function onFormat(): void {
  if (isBinaryMode.value) return;
  const pretty = formatTextByKind(responseText.value, textKindOf({
    language: responseLanguage.value,
    streamKind: streamKind.value,
  } as never));
  if (pretty !== responseText.value) responseText.value = pretty;
}

function onSave(): void {
  // 二进制变体不写文本，避免把上传区内容覆盖成空串
  const text = isBinaryMode.value ? '' : responseText.value;
  emit('save', {
    ruleKey: ruleKey.value,
    variantId: variantId.value,
    responseText: text,
    language: responseLanguage.value,
    responseHeaders: responseHeaders.value,
    statusCode: statusCode.value,
    sseKeepOpen: sseKeepOpen.value,
    streamKind: streamKind.value,
    binaryKey: binaryKey.value,
    binaryMeta: binaryMeta.value,
    conditions: conditions.value.map((c) => ({ ...c })),
    conditionMode: conditionMode.value,
    name: variantName.value,
  });
  visible.value = false;
}

defineExpose({ openModal });
</script>
