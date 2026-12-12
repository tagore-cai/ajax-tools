<template>
  <n-modal
    v-model:show="visible"
    preset="card"
    :title="existing ? t('rwEditorTitle') : t('rwEditorCreateTitle')"
    class="at-rw-modal"
    style="width: 760px; max-width: 96vw"
    :bordered="false"
    :mask-closable="false"
    :auto-focus="false"
    :close-on-esc="false"
    :on-esc="requestClose"
    :on-close="onModalClose"
    @after-leave="restoreFocus"
  >
    <!-- 父规则的匹配范围只读展示：方案只在这条规则的范围内生效 -->
    <div class="at-rw-scope ajax-tools-modal-identity is-readonly" data-rw-scope>
      <span class="at-rule-method" :class="'method-' + (rule.matchMethod || 'any').toLowerCase()">{{
        rule.matchMethod || '*'
      }}</span>
      <code class="at-identity-request" :title="rule.request">{{ rule.request }}</code>
      <span class="at-rw-hint">{{ t('rwScopeBelongsToRule') }}</span>
    </div>

    <RequestSchemeEditor
      ref="editorRef"
      :scheme="initialScheme"
      @change="
        dirty = true;
        error = '';
      "
    />

    <p v-if="error" class="at-rw-error" role="alert" data-rw-error>{{ error }}</p>

    <template #footer>
      <div class="ajax-tools-modal-footer">
        <span class="at-rw-hint">{{ t('rwEditScopeFirst') }}</span>
        <n-button size="small" @click="requestClose">{{ t('cancel') }}</n-button>
        <n-button size="small" type="primary" data-rw-save @click="save">{{ t('rwSaveScheme') }}</n-button>
      </div>
    </template>
  </n-modal>

  <n-modal
    v-model:show="discardOpen"
    preset="card"
    :title="t('rwDiscardTitle')"
    style="width: 420px; max-width: calc(100vw - 32px)"
    :bordered="false"
  >
    <p class="at-ve-discard-text">{{ t('rwDiscardMessage') }}</p>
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
 * 侧栏里的请求改写方案编辑器（新建 / 编辑某条父规则下的一个方案）。
 *
 * 只负责弹窗壳：脏检查、放弃确认、未保存拦截；表单本体在 RequestSchemeEditor。
 * 保存时把方案交给 App.vue 写入规则，自己不碰存储。
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { DefaultInterfaceObject, RequestScheme, RequestSchemeModalSave } from '../../../types';
import RequestSchemeEditor, { type RequestSchemeValidation } from '../../../components/rules/RequestSchemeEditor.vue';
import { t, type MessageKey } from '../../../utils/i18n';
import { defaultInterface, defaultRequestScheme, requestSchemesOf } from '@ajax-tools/rule-engine';
import { cloneRules } from '../../../utils/storage/ruleMutations';

const emit = defineEmits<{
  (e: 'save', payload: RequestSchemeModalSave): void;
}>();

const visible = ref(false);
const discardOpen = ref(false);
const dirty = ref(false);
const error = ref('');
const ruleKey = ref('');
const rule = ref<DefaultInterfaceObject>(defaultInterface());
const existing = ref<RequestScheme | null>(null);
const initialScheme = ref<RequestScheme>(defaultRequestScheme());
const editorRef = ref<InstanceType<typeof RequestSchemeEditor> | null>(null);
let baseline = '';
let opener: HTMLElement | null = null;

/** 从规则 + 方案 id 打开：匹配范围只读展示，方案映射留在弹窗里 */
function openForRule(rule: DefaultInterfaceObject, schemeId?: string): void {
  const scheme = schemeId ? requestSchemesOf(rule).find((entry) => entry.id === schemeId) : undefined;
  if (schemeId && !scheme) return;
  openModal({ rule, scheme });
}

function openModal(payload: { rule: DefaultInterfaceObject; scheme?: RequestScheme }): void {
  ruleKey.value = payload.rule.key;
  rule.value = payload.rule;
  existing.value = payload.scheme ? cloneRules(payload.scheme) : null;
  initialScheme.value = payload.scheme
    ? cloneRules(payload.scheme)
    : { ...defaultRequestScheme(), id: '', name: '', conditions: [], conditionMode: 'all', actions: {} };
  dirty.value = false;
  error.value = '';
  discardOpen.value = false;
  baseline = JSON.stringify(initialScheme.value);
  // 关闭后把焦点还给它：键盘用户不会被丢回文档开头
  opener = document.activeElement as HTMLElement | null;
  visible.value = true;
}

function restoreFocus(): void {
  if (opener && document.contains(opener)) {
    opener.focus();
  }
  opener = null;
}

function requestClose(): void {
  if (discardOpen.value) return;
  const current = editorRef.value?.snapshot();
  if (!dirty.value || current === undefined || current === baseline) {
    visible.value = false;
    return;
  }
  discardOpen.value = true;
}

function discardAndClose(): void {
  discardOpen.value = false;
  visible.value = false;
}

/** 标题栏 X 也走同一套未保存确认，不能绕过脏检查直接丢草稿 */
function onModalClose(): boolean {
  requestClose();
  return false;
}

const ERROR_TEXT: Record<Exclude<RequestSchemeValidation, 'ok'>, MessageKey> = {
  empty: 'rwNeedOneAction',
  incomplete: 'rwIncompleteRows',
  invalid: 'rwInvalidActions',
};

function save(): void {
  const editor = editorRef.value;
  if (!editor) return;
  const { status } = editor.validate();
  if (status !== 'ok') {
    error.value = t(ERROR_TEXT[status]);
    // 等错误提示渲染完再聚焦：同一次点击里立刻 focus 会被后续的 DOM patch / 按钮焦点覆盖
    void nextTick(() => editor.focusFirstProblem());
    return;
  }
  const scheme = editor.build()!;
  emit('save', { ruleKey: ruleKey.value, scheme: { ...scheme, id: existing.value?.id ?? '' }, isNew: !existing.value });
  visible.value = false;
}

/** Ctrl / Cmd + Enter 保存（与其它编辑器一致） */
function onGlobalKeydown(event: KeyboardEvent): void {
  if (!visible.value || discardOpen.value) return;
  if (!(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return;
  event.preventDefault();
  event.stopPropagation();
  save();
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown, true));
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeydown, true));

defineExpose({ openModal, openForRule });
</script>
