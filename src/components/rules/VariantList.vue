<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DefaultInterfaceObject, FilterMode, ResponseVariant, RuleFilter } from '../../types';
import AppIcon from '../ui/AppIcon.vue';
import FilterListEditor from './FilterListEditor.vue';
import StreamFrames from './StreamFrames.vue';
import CodeEditor, { type EditorLanguage } from '../editor/CodeEditor.vue';
import BinaryRuleEditor from './BinaryRuleEditor.vue';
import { t } from '../../utils/i18n';
import { textKindOf, languageOfTextKind, streamKindOfTextKind, isFormattableKind, type TextKind } from '../../utils/rules/textKind';
import { FILTER_FIELDS, FILTER_OPS } from '../../utils/rules/filter';
import type { MessageKey } from '../../utils/i18n';

/**
 * 一条规则下的响应变体列表。
 *
 * 为什么独立成组件：变体是「1 条 URL → N 个响应」的载体，自身有完整的一套
 * 编辑语义（条件、类型、响应体、响应头、二进制），混在 RuleItem 里会让那个文件
 * 重新膨胀回 500 行以上。
 *
 * 关键设计：**类型下拉在每个变体头部常驻**，二进制变体也不例外。
 * 曾经类型下拉只在「非二进制」分支里渲染，一旦切成二进制就再也切不回来——
 * 这是本次改造要根治的 bug。
 */
const props = defineProps<{
  item: DefaultInterfaceObject;
  variants: ResponseVariant[];
  readonly?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update-variants', variants: ResponseVariant[]): void;
  (e: 'add'): void;
  (e: 'remove', id: string): void;
  (e: 'duplicate', id: string): void;
  (e: 'move', id: string, placement: 'up' | 'down'): void;
  (e: 'update-variant', id: string, patch: Partial<ResponseVariant>): void;
  (e: 'update-binary', id: string, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }): void;
  (e: 'clear-binary', id: string): void;
  (e: 'format', id: string): void;
  (e: 'open-variant-editor', id: string): void;
}>();

/**
 * 条件面板的展开状态：每个变体独立。
 * 用显式状态而不是 $refs —— script setup 里 $refs 拿不到模板 ref，
 * 之前靠 click() 触发 popover 的写法是死路。
 */
const openCond = ref<Record<string, boolean>>({});

const TYPE_LABEL: Record<TextKind, MessageKey> = {
  json: 'typeJson', javascript: 'typeJs', sse: 'typeSse', websocket: 'typeWs',
  text: 'typeText', html: 'typeHtml', xml: 'typeXml', css: 'typeCss', markdown: 'typeMd', binary: 'typeBinary',
};
const TYPE_OPTIONS: TextKind[] = ['json', 'javascript', 'text', 'sse', 'websocket', 'html', 'xml', 'css', 'markdown', 'binary'];
const typeOptions = computed(() => TYPE_OPTIONS.map((value) => ({ label: t(TYPE_LABEL[value]), value })));

const FIELD_LABEL: Record<string, MessageKey> = {
  url: 'filterFieldUrl', method: 'filterFieldMethod', protocol: 'filterFieldProtocol',
  header: 'filterFieldHeader', query: 'filterFieldQuery', body: 'filterFieldBody',
  status: 'filterFieldStatus', host: 'filterFieldHost', path: 'filterFieldPath', hash: 'filterFieldHash',
};
const OP_LABEL: Record<string, MessageKey> = {
  eq: 'filterOpEq', neq: 'filterOpNeq', contains: 'filterOpContains', ncontains: 'filterOpNcontains',
  gt: 'filterOpGt', lt: 'filterOpLt', regex: 'filterOpRegex',
  starts: 'filterOpStarts', ends: 'filterOpEnds', exists: 'filterOpExists', nexists: 'filterOpNexists',
};

/** 条件胶囊的短标签：query.id 等于 999 */
function conditionLabel(row: RuleFilter): string {
  const field = FIELD_LABEL[row.field] ? t(FIELD_LABEL[row.field]!) : row.field;
  const op = OP_LABEL[row.op] ? t(OP_LABEL[row.op]!) : row.op;
  const head = row.key ? field + '.' + row.key : field;
  if (row.op === 'exists' || row.op === 'nexists') return head + ' ' + op;
  return head + ' ' + op + ' ' + row.value;
}

function kindOf(variant: ResponseVariant): TextKind {
  // 复用规则级判定：把变体包成规则形状，保证与引擎同源
  return textKindOf({ ...variant } as Partial<DefaultInterfaceObject>);
}
function typeLabelOf(variant: ResponseVariant): string {
  return t(TYPE_LABEL[kindOf(variant)]);
}
function editorLanguageOf(variant: ResponseVariant): EditorLanguage {
  const map: Record<TextKind, EditorLanguage> = {
    json: 'json', javascript: 'javascript', sse: 'sse', websocket: 'websocket',
    text: 'text', html: 'html', xml: 'xml', css: 'css', markdown: 'markdown', binary: 'text',
  };
  return map[kindOf(variant)];
}
function streamKindOf(variant: ResponseVariant): 'sse' | 'websocket' | null {
  const kind = kindOf(variant);
  if (kind === 'sse') return 'sse';
  if (kind === 'websocket') return 'websocket';
  return null;
}
function formatableOf(variant: ResponseVariant): boolean {
  return !props.readonly && isFormattableKind(kindOf(variant));
}

function onTypeChange(variant: ResponseVariant, next: TextKind): void {
  if (props.readonly) return;
  const patch: Partial<ResponseVariant> = { language: languageOfTextKind(next) };
  const stream = streamKindOfTextKind(next);
  if (stream) patch.streamKind = stream;
  else patch.streamKind = undefined;
  // 从二进制切走时清掉文件引用；调用方负责判断 IDB 记录是否还有别处引用
  if (next !== 'binary') {
    patch.binaryKey = undefined;
    patch.binaryMeta = undefined;
  }
  if (next === 'sse' && variant.sseKeepOpen === undefined) patch.sseKeepOpen = false;
  // 流类型的 content-type 是协议的一部分，没填过就补上默认值，省得每次手打
  if (!variant.responseHeaders) {
    if (next === 'sse') patch.responseHeaders = 'content-type: text/event-stream';
    else if (next === 'websocket') patch.responseHeaders = '';
    else if (next === 'json') patch.responseHeaders = 'content-type: application/json';
  }
  emit('update-variant', variant.id, patch);
}
function onConditions(variant: ResponseVariant, rows: RuleFilter[]): void {
  if (props.readonly) return;
  emit('update-variant', variant.id, { conditions: rows });
}
function onConditionMode(variant: ResponseVariant, mode: FilterMode): void {
  if (props.readonly) return;
  emit('update-variant', variant.id, { conditionMode: mode });
}
/** 响应头输入：内容交给 CSS field-sizing 自动撑高，这里只同步数据 */
function onHeadersInput(variant: ResponseVariant, event: Event): void {
  const el = event.target as HTMLTextAreaElement;
  if (props.readonly) return;
  emit('update-variant', variant.id, { responseHeaders: el.value });
}

function onField(variant: ResponseVariant, key: keyof ResponseVariant, value: unknown): void {
  if (props.readonly) return;
  emit('update-variant', variant.id, { [key]: value } as Partial<ResponseVariant>);
}
</script>

<template>
  <div class="at-variants">
    <div
      v-for="(variant, index) in variants"
      :key="variant.id"
      class="at-variant"
      :class="{ 'is-off': variant.open === false, 'is-fallback': !variant.conditions.length }"
      :data-variant-id="variant.id"
    >
      <div class="at-variant-head">
        <span class="at-variant-index">{{ index + 1 }}</span>
        <input
          class="at-variant-name"
          :value="variant.name ?? ''"
          :placeholder="variant.conditions.length ? t('variantNamePlaceholder') : t('variantFallbackName')"
          :disabled="readonly"
          spellcheck="false"
          @input="onField(variant, 'name', ($event.target as HTMLInputElement).value)"
        />
        <span v-if="!variant.conditions.length" class="at-variant-tag">{{ t('variantFallback') }}</span>
        <span class="at-rule-spacer" />
        <!-- 类型下拉常驻：二进制变体也能切回 JSON，这是「切不回去」bug 的根治点 -->
        <n-select
          size="tiny"
          class="at-variant-type"
          :value="kindOf(variant)"
          :options="typeOptions"
          :disabled="readonly"
          :data-variant-type="variant.id"
          @update:value="(next: TextKind) => onTypeChange(variant, next)"
        />
        <button
          v-if="!readonly && kindOf(variant) !== 'binary'"
          type="button"
          class="ajax-tools-textarea-edit"
          :title="t('editRule')"
          :aria-label="t('editRule')"
          @click="emit('open-variant-editor', variant.id)"
        >
          <AppIcon name="pencil" :size="12" />
        </button>
        <n-switch
          size="small"
          :value="variant.open !== false"
          :disabled="readonly"
          :title="t('enableVariant')"
          @update:value="(v: boolean) => onField(variant, 'open', v)"
        />
        <n-dropdown
          v-if="!readonly"
          trigger="click"
          :options="[
            { label: t('duplicateVariant'), key: 'duplicate', disabled: variants.length >= 20 },
            { label: t('moveUp'), key: 'up', disabled: index === 0 },
            { label: t('moveDown'), key: 'down', disabled: index === variants.length - 1 },
            { type: 'divider', key: 'd' },
            { label: t('deleteVariant'), key: 'remove', disabled: variants.length <= 1 },
          ]"
          @select="(key: string) => {
            if (key === 'duplicate') emit('duplicate', variant.id);
            else if (key === 'remove') emit('remove', variant.id);
            else emit('move', variant.id, key as 'up' | 'down');
          }"
        >
          <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
            <AppIcon name="more" />
          </button>
        </n-dropdown>
      </div>

      <div class="at-variant-conds">
        <template v-if="variant.conditions.length">
          <span v-for="row in variant.conditions" :key="row.id" class="at-cond-chip">{{ conditionLabel(row) }}</span>
          <span v-if="variant.conditions.length > 1" class="at-cond-mode">
            {{ variant.conditionMode === 'any' ? t('condModeAny') : t('condModeAll') }}
          </span>
        </template>
        <n-popover
          v-if="!readonly"
          :show="!!openCond[variant.id]"
          @update:show="(v: boolean) => (openCond[variant.id] = v)"
          trigger="click"
          placement="bottom-start"
          :show-arrow="false"
          style="width: 640px;"
        >
          <template #trigger>
            <button
              type="button"
              class="at-cond-edit"
              :class="{ 'is-open': openCond[variant.id] }"
              :title="t('editConditions')"
            >
              <AppIcon name="filter" :size="11" />
              <span>{{ variant.conditions.length ? t('editConditions') : t('addCondition') }}</span>
            </button>
          </template>
          <div class="at-cond-panel">
            <div class="at-scope-head">
              <AppIcon name="filter" :size="14" />
              <strong>{{ t('variantConditions') }}</strong>
            </div>
            <p class="at-scope-hint">{{ t('variantConditionsHint') }}</p>
            <FilterListEditor
              :model-value="variant.conditions"
              :mode="variant.conditionMode ?? 'all'"
              compact
              :readonly="readonly"
              @update:model-value="(rows: RuleFilter[]) => onConditions(variant, rows)"
              @update:mode="(mode: FilterMode) => onConditionMode(variant, mode)"
            />
          </div>
        </n-popover>
      </div>

      <BinaryRuleEditor
        v-if="kindOf(variant) === 'binary'"
        :item="{ ...item, binaryKey: variant.binaryKey, binaryMeta: variant.binaryMeta } as DefaultInterfaceObject"
        :readonly="readonly"
        @update="(payload) => emit('update-binary', variant.id, payload)"
        @clear="emit('clear-binary', variant.id)"
      />
      <template v-else>
        <StreamFrames
          v-if="streamKindOf(variant)"
          :text="variant.responseText"
          :kind="streamKindOf(variant)!"
        />
        <CodeEditor
          :model-value="variant.responseText"
          :language="editorLanguageOf(variant)"
          :height="104"
          :readonly="readonly"
          :placeholder="t('responsePlaceholder')"
          :formatable="formatableOf(variant)"
          :format-label="kindOf(variant) === 'json' ? t('formatJson') : t('formatStream')"
          @update:model-value="(value: string) => onField(variant, 'responseText', value)"
          @format="emit('format', variant.id)"
        />
      </template>

      <div class="at-variant-foot">
        <div class="at-variant-headers-wrap">
          <span class="at-variant-foot-label">{{ t('responseHeaders') }}</span>
          <!-- 多行 + 自动换行：一个响应常要改多个头，单行输入框放不下 -->
          <textarea
            class="at-variant-headers"
            :value="variant.responseHeaders ?? ''"
            :placeholder="'content-type: application/json\ncache-control: no-store'"
            :disabled="readonly"
            spellcheck="false"
            rows="1"
            @input="onHeadersInput(variant, $event)"
          ></textarea>
        </div>
        <div class="at-variant-status-wrap">
          <span class="at-variant-foot-label">{{ t('statusCode') }}</span>
          <input
            class="at-variant-status"
            :value="variant.statusCode ?? ''"
            placeholder="200"
            :disabled="readonly"
            spellcheck="false"
            @input="onField(variant, 'statusCode', ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>
    </div>

    <button v-if="!readonly" type="button" class="at-variant-add" @click="emit('add')">
      <AppIcon name="plus" :size="13" />
      <span>{{ t('addVariant') }}</span>
    </button>
  </div>
</template>