<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :title="variantId ? t('editVariant') : t('addVariantTitle')"
    class="at-ve-modal"
    content-class="at-ve-modal-content"
    :bordered="false"
    :mask-closable="false"
    :close-on-esc="false"
    :closable="!saving"
    :on-esc="requestClose"
    :on-close="onModalClose"
  >
    <fieldset class="at-ve-save-fields" :disabled="saving">
      <div class="at-ve-shell" :inert="saving || undefined">
        <!-- 只展示这条方案所属规则的 URL，只读：改 URL 是规则级操作，不在响应编辑器里做 -->
        <div class="ajax-tools-modal-identity is-readonly at-ve-identity">
          <n-input
            v-model:value="variantName"
            class="at-identity-alias"
            size="small"
            :placeholder="t('variantNamePlaceholder')"
          />
          <code class="at-identity-request" :title="request">{{ request }}</code>
        </div>

        <!--
        执行结果常驻：由内容形态决定，不要求用户先理解“Mock / 修改真实响应”两个内部概念。
        静态内容 = 完全 Mock、不发网络；JavaScript = 先请求真实服务再转换。
      -->
        <div
          class="at-ve-execution"
          :class="executionMode === 'transform' ? 'is-transform' : 'is-mock'"
          role="status"
          data-variant-execution
        >
          <AppIcon :name="executionMode === 'transform' ? 'code' : 'layers'" :size="13" />
          <div class="at-ve-execution-text">
            <strong>{{
              executionMode === 'transform' ? t('executionResultTransform') : t('executionResultMock')
            }}</strong>
            <span v-if="showSideEffect" class="at-ve-side-effect" data-variant-side-effect>{{
              t('mockSideEffect')
            }}</span>
          </div>
        </div>

        <button type="button" class="at-ve-meta-bar" :aria-expanded="metaOpen" @click="toggleMeta">
          <AppIcon name="settings" :size="12" />
          <span class="at-ve-meta-title">{{ t('variantSettings') }}</span>
          <span class="at-ve-meta-summary">{{ metaSummary }}</span>
          <AppIcon :name="metaOpen ? 'chevron-up' : 'chevron-down'" :size="12" />
        </button>

        <div v-show="metaOpen" class="at-ve-meta-panel">
          <div class="at-ve-section">
            <div class="at-ve-label">
              {{ t('variantConditions') }}
              <span class="at-ve-hint">{{ t('variantConditionsHint2') }}</span>
            </div>
            <FilterListEditor
              v-model="conditions"
              v-model:mode="conditionMode"
              :fields="conditionFields"
              :empty-text="t('variantCondEmpty2')"
            />
            <p v-if="executionMode === 'mock'" class="at-modal-hint" style="margin: 6px 0 0" data-variant-status-note>
              {{ t('statusFieldJsOnly') }}
            </p>
          </div>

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
                :placeholder="executionMode === 'mock' ? '200' : t('rwKeepOriginal')"
                :status="statusInvalid ? 'error' : undefined"
                :title="statusInvalid ? t('statusCodeInvalid') : t('statusCodeHint')"
              />
            </div>
            <div v-if="currentRuleKind === 'sse'" class="at-modal-behavior at-ve-sse-keep">
              <span>{{ t('sseBehavior') }}</span>
              <n-switch v-model:value="sseKeepOpen" size="small" />
              <span class="at-modal-hint" style="margin: 0">{{
                sseKeepOpen ? t('sseKeepOpenHint') : t('sseCloseHint')
              }}</span>
            </div>
          </div>
        </div>

        <div class="at-ve-editor">
          <div class="at-ve-editor-head">
            <div class="at-ve-label at-ve-editor-label">
              {{ t('responseTab') }}
              <span class="at-ve-hint">{{ typeHint }}</span>
            </div>
            <button
              v-if="!isBinaryMode && (isSseRule || isWsRule || responseLanguage === 'json')"
              type="button"
              class="at-ve-format"
              @click="onFormat"
            >
              {{ isSseRule || isWsRule ? t('formatStream') : t('formatJson') }}
            </button>
          </div>
          <!--
          正文留空时的两种含义必须分开：占位（不参与匹配）与“明确返回空响应”（参与匹配）。
          只有用户勾选才写成后者，系统不替用户决定。
        -->
          <label v-if="showExplicitEmpty && !emptyImplied" class="at-ve-explicit-empty">
            <input v-model="explicitEmpty" type="checkbox" data-variant-explicit-empty />
            <span>{{ t('explicitEmptyResponse') }}</span>
            <span class="at-ve-hint">{{ t('explicitEmptyResponseHint') }}</span>
          </label>
          <!-- 正文为空但配了状态码 / 响应头：方案照样命中并返回空正文，“明确返回空响应”已经成立，不用再勾 -->
          <p v-else-if="showExplicitEmpty" class="at-modal-hint" style="margin: 0" data-variant-empty-note>
            {{ t('emptyBodyWithStatusHint') }}
          </p>
          <p v-if="saveError" class="at-rw-error" role="alert" data-variant-error>{{ saveError }}</p>
          <BinaryRuleEditor
            v-if="isBinaryMode"
            class="at-ve-binary"
            :item="binaryItem"
            @update="onBinaryUpdate"
            @clear="onBinaryClear"
          />
          <MonacoEditor
            v-else
            ref="editorRef"
            class="at-ve-monaco"
            fill
            :language="responseLanguage"
            :language-select-options="responseLanguageOptions"
            :show-format="showNativeFormat"
            :text="responseText"
            :examples="responseExamples"
            @did-change-content="(v: string) => (responseText = v)"
            @update:language="onLanguageChange"
            @save="onSave"
          />
        </div>
      </div>
    </fieldset>

    <template #footer>
      <div class="ajax-tools-modal-footer at-ve-footer">
        <span class="at-ve-shortcut">{{ t('editorShortcutHint') }}</span>
        <n-button size="small" :disabled="saving" @click="requestClose">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" :loading="saving" data-variant-save @click="onSave">{{
          t('save')
        }}</n-button>
      </div>
    </template>
  </n-modal>

  <n-modal
    v-model:show="discardOpen"
    preset="card"
    :title="t('discardVariantTitle')"
    style="width: 420px; max-width: calc(100vw - 32px)"
    :bordered="false"
  >
    <p class="at-ve-discard-text">{{ t('discardVariantMessage') }}</p>
    <template #footer>
      <div class="ajax-tools-modal-footer">
        <n-button size="small" @click="discardOpen = false">{{ t('keepEditing') }}</n-button>
        <n-button size="small" type="error" @click="discardAndClose">{{ t('discardChanges') }}</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
/**
 * 响应方案编辑器：只编辑「一个响应方案」自己的东西（新建与编辑共用这一个入口）。
 *
 * 为什么不复用规则弹窗：方案是规则的子项，URL / 别名 / 匹配方式 / 页面范围都是规则级的。
 * 把它们放进这里会让用户点方案铅笔时看到一堆和这个响应无关的字段。
 *
 * 职责边界：
 * - 这里：条件、响应体、响应头、状态码、内容形态（以及由它决定的执行方式）
 * - 规则设置：别名、URL、方法、页面范围、父规则条件
 */
import { nextTick, onBeforeUnmount, onMounted, ref, computed } from 'vue';
import MonacoEditor from '../../../components/editor/MonacoEditor.vue';
import BinaryRuleEditor from '../components/BinaryRuleEditor.vue';
import FilterListEditor from '../../../components/rules/FilterListEditor.vue';
import AppIcon from '../../../components/ui/AppIcon.vue';
import type {
  BinaryMetaInfo,
  DefaultInterfaceObject,
  FilterField,
  FilterMode,
  RuleFilter,
  ResponseVariant,
  SchemeExecutionMode,
  VariantEditorSave,
} from '../../../types';
import { textKindOf, formatTextByKind } from '../../../utils/rules/textKind';
import { executionModeForLanguage, normalizeRule, ruleKindOf } from '@ajax-tools/rule-engine';
import { statusCodeState } from '@ajax-tools/rule-engine';
import { FILTER_FIELDS, VARIANT_FILTER_FIELDS, hasInvalidRegex } from '@ajax-tools/rule-engine';
import { JSON_RESPONSE_EXAMPLES, JS_RESPONSE_EXAMPLES, SSE_EXAMPLES, WS_EXAMPLES } from '../../../utils/rules/examples';
import { t } from '../../../utils/i18n';

interface OpenProps {
  ruleKey: string;
  /** 不传 = 新建响应方案 */
  variantId?: string;
  /** 方案名 */
  name?: string;
  /** 展示用：这条规则匹配的 URL，让用户知道自己在编辑哪条 */
  request: string;
  /** 规则的 method：静态 Mock 用于非 GET / HEAD 时提示“服务端副作用不会发生” */
  matchMethod?: string;
  responseText?: string;
  responseLanguage?: string;
  responseHeaders?: string;
  statusCode?: string;
  bodyMode?: 'replace' | 'passthrough';
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  streamKind?: 'ws' | 'sse';
  sseKeepOpen?: boolean;
  conditions?: RuleFilter[];
  conditionMode?: FilterMode;
  baseVariant?: ResponseVariant;
}

const props = defineProps<{ saveVariant: (payload: VariantEditorSave) => Promise<void> }>();
const saving = ref(false);

const visible = ref(false);
const ruleKey = ref('');
const variantId = ref('');
const request = ref('');
const matchMethod = ref('');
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
const metaOpen = ref(false);
const discardOpen = ref(false);
const baseline = ref('');
/** 正文为空时：false = 占位；true = 明确返回空响应 */
const explicitEmpty = ref(false);
/** 保存被拦住时的原因（脚本编译不过、内容全空） */
const saveError = ref('');
const baseVariant = ref<ResponseVariant | undefined>();

/** 当前方案属于哪种形态：决定展示二进制上传区还是文本编辑器 */
const currentRuleKind = computed(() =>
  ruleKindOf({
    language: responseLanguage.value,
    binaryKey: binaryKey.value,
    streamKind: streamKind.value,
  }),
);

/** 执行方式由内容形态决定：JavaScript = 真实响应转换，其余（含 SSE / WS / 二进制）= 静态 Mock */
const executionMode = computed<SchemeExecutionMode>(() =>
  executionModeForLanguage(responseLanguage.value, {
    language: responseLanguage.value,
    binaryKey: binaryKey.value,
    streamKind: streamKind.value,
  }),
);
/** JS 真实响应转换可以按真实 status 分流；静态 Mock 在发请求前判定，没有 status 条件 */
const conditionFields = computed<FilterField[]>(() =>
  executionMode.value === 'transform' ? FILTER_FIELDS : VARIANT_FILTER_FIELDS,
);
/** 静态 Mock 用于可能带副作用的请求（method 不限或不是 GET / HEAD）：命中后不会访问服务端 */
const showSideEffect = computed(
  () => executionMode.value === 'mock' && !['GET', 'HEAD'].includes((matchMethod.value || '').toUpperCase()),
);
/** 静态文本内容留空时，让用户明确选“占位”还是“返回空响应” */
const showExplicitEmpty = computed(
  () => executionMode.value === 'mock' && !isBinaryMode.value && !(responseText.value ?? '').length,
);
/** 正文为空但配了状态码 / 响应头：方案照样命中并返回空正文（与引擎“已配置”的判定一致） */
const emptyImplied = computed(() => !!(statusCode.value.trim() || responseHeaders.value.trim()));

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
/** 普通响应在这里切换“静态 JSON ↔ JavaScript 转换”；SSE / WS / 二进制的形态由侧栏类型下拉决定 */
const responseLanguageOptions = computed(() => (isSseRule.value || isWsRule.value ? [] : ['json', 'javascript']));
/** JSON / SSE / WS 用弹窗自己的格式化按钮；JS 没有自定义格式化，保留 Monaco 原生按钮 */
const showNativeFormat = computed(() => !isSseRule.value && !isWsRule.value && responseLanguage.value !== 'json');

/** 状态码只在「填了但不合法」时报错；留空是合法配置（静态 Mock 缺省 200，JS 转换 = 不改） */
const statusInvalid = computed(() => statusCodeState(statusCode.value) === 'invalid');

/** 二进制上传区要的只是一个带 binaryKey / binaryMeta 的对象 */
const binaryItem = computed(
  () =>
    ({
      key: '',
      open: true,
      matchType: 'normal',
      matchMethod: '',
      request: request.value,
      requestDes: '',
      binaryKey: binaryKey.value,
      binaryMeta: binaryMeta.value,
    }) as unknown as DefaultInterfaceObject,
);

const typeHint = computed(() => {
  const kind = currentRuleKind.value;
  if (kind === 'binary') return t('binaryRuleHint');
  if (kind === 'sse') return t('typeHintSse');
  if (kind === 'ws') return t('typeHintWs');
  return responseLanguage.value === 'javascript' ? t('typeHintJs') : t('typeHintJson');
});
const metaSummary = computed(() => {
  const parts = [
    conditions.value.length ? `${t('variantConditions')} ${conditions.value.length}` : t('noConditionsShort'),
  ];
  if (responseHeaders.value.trim()) {
    parts.push(t('headersConfigured'));
  }
  parts.push(statusCode.value.trim() ? `${t('statusCode')} ${statusCode.value}` : t('statusDefault'));
  return parts.join(' · ');
});
const dirty = computed(() => snapshot() !== baseline.value);

/** 响应体多行编辑器（Monaco 单实例，避免多实例创建 worker 死锁） */
const editorRef = ref<InstanceType<typeof MonacoEditor> | null>(null);

function snapshot(): string {
  return JSON.stringify({
    variantName: variantName.value,
    responseText: responseText.value,
    responseLanguage: responseLanguage.value,
    responseHeaders: responseHeaders.value,
    statusCode: statusCode.value,
    binaryKey: binaryKey.value,
    binaryMeta: binaryMeta.value,
    streamKind: streamKind.value,
    sseKeepOpen: sseKeepOpen.value,
    conditions: conditions.value,
    conditionMode: conditionMode.value,
    explicitEmpty: explicitEmpty.value,
  });
}

function relayoutEditor(): void {
  void nextTick(() => {
    editorRef.value?.layout();
    window.setTimeout(() => editorRef.value?.layout(), 0);
  });
}

/** 从规则 + 方案 id 打开：字段映射留在编辑器里，调用方只传领域对象 */
function openForRule(rule: DefaultInterfaceObject, variantId: string): void {
  const variant = normalizeRule(rule).responses.find((item) => item.id === variantId);
  if (!variant) return;
  openModal({
    ruleKey: rule.key,
    variantId,
    name: variant.name ?? '',
    request: rule.request,
    matchMethod: rule.matchMethod,
    responseText: variant.responseText ?? '',
    responseLanguage: variant.language ?? 'json',
    responseHeaders: variant.responseHeaders ?? '',
    statusCode: variant.statusCode ?? '',
    bodyMode: variant.bodyMode,
    binaryKey: variant.binaryKey,
    binaryMeta: variant.binaryMeta,
    streamKind: variant.streamKind,
    sseKeepOpen: variant.sseKeepOpen ?? false,
    conditions: variant.conditions ?? [],
    conditionMode: variant.conditionMode ?? 'all',
    baseVariant: variant,
  });
}

function openModal(props: OpenProps): void {
  ruleKey.value = props.ruleKey;
  variantId.value = props.variantId ?? '';
  baseVariant.value = props.baseVariant;
  request.value = props.request;
  matchMethod.value = props.matchMethod ?? '';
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
  // 正文为空且 bodyMode = replace = 用户明确要的空响应；否则只是占位
  explicitEmpty.value = !(props.responseText ?? '').length && props.bodyMode === 'replace';
  saveError.value = '';
  metaOpen.value = false;
  discardOpen.value = false;
  baseline.value = snapshot();
  visible.value = true;
  window.setTimeout(relayoutEditor, 280);
}

function toggleMeta(): void {
  metaOpen.value = !metaOpen.value;
  relayoutEditor();
}

function requestClose(): void {
  if (saving.value || discardOpen.value) return;
  if (!dirty.value) {
    visible.value = false;
    return;
  }
  discardOpen.value = true;
}

/** 标题栏 X 也走同一套未保存确认，避免绕过 dirty 检查直接丢内容 */
function onModalClose(): boolean {
  requestClose();
  return false;
}

function discardAndClose(): void {
  discardOpen.value = false;
  visible.value = false;
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (!visible.value || discardOpen.value) return;
  if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
  event.preventDefault();
  event.stopPropagation();
  onSave();
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown, true));
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown, true));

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
  const pretty = formatTextByKind(
    responseText.value,
    textKindOf({
      language: responseLanguage.value,
      streamKind: streamKind.value,
    }),
  );
  if (pretty !== responseText.value) {
    responseText.value = pretty;
  }
}

function onLanguageChange(language: string): void {
  // JavaScript → 静态内容：status 条件在发请求前判定不了，不能再留在方案里
  if (
    language !== 'javascript' &&
    language !== 'js' &&
    conditions.value.some((condition) => condition.field === 'status')
  ) {
    conditions.value = conditions.value.filter((condition) => condition.field !== 'status');
    saveError.value = t('dropStatusConditions');
  }
  responseLanguage.value = language;
}

async function onSave(): Promise<void> {
  if (saving.value) return;
  if (statusInvalid.value || hasInvalidRegex(conditions.value)) {
    metaOpen.value = true;
    saveError.value = t(statusInvalid.value ? 'statusCodeInvalid' : 'variantConditionRegexInvalid');
    relayoutEditor();
    return;
  }
  // 二进制变体不写文本，避免把上传区内容覆盖成空串
  const text = isBinaryMode.value ? '' : responseText.value;
  // JavaScript 是函数体：编译不过的脚本保存后每次请求都会失败，必须在保存前拦住
  if (!isBinaryMode.value && executionMode.value === 'transform' && text.trim()) {
    try {
      new Function('args', text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 扩展页 / 站点 CSP 禁止 eval 时无法预编译脚本：这是环境限制，不是脚本语法错误。
      // 真正运行在页面 MAIN world，由引擎的失败上报兜底；这里不能把正常脚本拦下。
      if (!/Content Security Policy|unsafe-eval|EvalError/i.test(message)) {
        saveError.value = `${t('jsCompileError')}：${message}`;
        return;
      }
    }
  }
  // 静态内容全空：既没有正文，也没有状态码 / 响应头，又没勾“明确返回空响应”，等于没配置
  if (
    !isBinaryMode.value &&
    !text.trim() &&
    !statusCode.value.trim() &&
    !responseHeaders.value.trim() &&
    !explicitEmpty.value
  ) {
    saveError.value = t('schemeEmptyBlocked');
    return;
  }
  const payload: VariantEditorSave = {
    ruleKey: ruleKey.value,
    variantId: variantId.value,
    baseVariant: baseVariant.value,
    responseText: text,
    // 正文为空且（勾选“明确返回空响应”或配了状态码 / 响应头）= 参与匹配并返回空正文；否则是占位行（没有 bodyMode）
    bodyMode:
      !isBinaryMode.value && !text.trim()
        ? explicitEmpty.value || emptyImplied.value
          ? 'replace'
          : undefined
        : 'replace',
    executionMode: executionMode.value,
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
  };
  saving.value = true;
  saveError.value = '';
  try {
    await props.saveVariant(payload);
    baseline.value = snapshot();
    visible.value = false;
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : t('ruleSaveFailed');
  } finally {
    saving.value = false;
  }
}

defineExpose({ openModal, openForRule });
</script>

<style scoped lang="scss">
.at-ve-save-fields {
  display: contents;
  padding: 0;
  margin: 0;
  border: 0;
  min-width: 0;
}
</style>
