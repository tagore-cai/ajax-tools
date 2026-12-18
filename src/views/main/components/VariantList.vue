<template>
  <section
    class="at-lane at-lane-response"
    :class="{ 'is-off': !laneEnabled, 'is-collapsed': collapsed && !merged, 'is-merged': merged }"
    data-lane="response"
  >
    <header class="at-lane-head">
      <button
        v-if="variants.length && !merged"
        type="button"
        class="at-lane-collapse"
        data-lane-collapse="response"
        :aria-expanded="!collapsed"
        :aria-label="collapsed ? t('showBody') : t('hideBody')"
        :title="collapsed ? t('showBody') : t('hideBody')"
        @click="collapsed = !collapsed"
      >
        <AppIcon :name="collapsed ? 'chevron-right' : 'chevron-down'" :size="12" />
      </button>
      <div class="at-lane-title">
        <AppIcon name="layers" :size="12" />
        <span>{{ t('laneResponse') }}</span>
      </div>
      <span class="at-lane-hint">{{ t('laneResponseHint') }}</span>
      <span class="at-rule-spacer"></span>
      <span class="at-lane-count" data-lane-count="response" :title="laneCountTitle">{{ laneCount }}</span>
      <n-switch
        size="small"
        :value="laneEnabled"
        :disabled="readonly"
        :title="t('laneResponse') + ' · ' + (laneEnabled ? t('laneEnabled') : t('laneDisabled'))"
        :aria-label="t('laneResponse')"
        data-lane-toggle="response"
        @update:value="(v: boolean) => toggleLane(v)"
      />
      <button
        v-if="!readonly"
        type="button"
        class="at-lane-add"
        data-lane-add="response"
        :title="t('addResponseScheme')"
        :aria-label="t('addResponseScheme')"
        @click="emit('add')"
      >
        <AppIcon name="plus" :size="12" />
        <span>{{ t('addResponseScheme') }}</span>
      </button>
    </header>
    <div
      class="at-lane-body-wrap"
      :class="{ 'is-collapsed': collapsed && !merged }"
      :aria-hidden="collapsed && !merged"
    >
      <div class="at-lane-body">
        <p v-if="!laneEnabled" class="at-lane-off-note">{{ t('laneOffNote') }}</p>

        <!-- 分阶段展示：静态 Mock 在发请求前判定，JS 转换在真实响应后判定；同阶段内 = 列表顺序 -->
        <template v-for="stage in STAGES" :key="stage">
          <div v-if="stageLists[stage].length" class="at-stage-head" :data-stage="stage">
            <span class="at-stage-title" :class="'stage-' + stage">{{
              stage === 'mock' ? t('stageMock') : t('stageTransform')
            }}</span>
            <span class="at-stage-hint">{{ stage === 'mock' ? t('stageMockHint') : t('stageTransformHint') }}</span>
            <span class="at-rule-spacer"></span>
            <span class="at-stage-order">{{ t('stageFirstMatch') }}</span>
          </div>

          <VueDraggable
            v-if="stageLists[stage].length"
            v-model="stageLists[stage]"
            class="at-lane-list"
            handle=".at-scheme-drag"
            :animation="120"
            :disabled="readonly"
            ghost-class="at-drag-ghost"
            @end="persistOrder"
          >
            <div
              v-for="(variant, index) in stageLists[stage]"
              :key="variant.id"
              class="at-variant"
              :class="{ 'is-off': variant.open === false, 'is-placeholder': !isConfigured(variant) }"
              :data-variant-id="variant.id"
            >
              <div class="at-variant-head">
                <span v-if="!readonly" class="at-scheme-drag" :title="t('dragHandle')" :aria-label="t('dragHandle')">
                  <AppIcon name="grip" :size="12" />
                </span>
                <span class="at-variant-index">{{ index + 1 }}</span>
                <input
                  class="at-variant-name"
                  :value="variant.name ?? ''"
                  :placeholder="t('variantNamePlaceholder')"
                  :disabled="readonly"
                  spellcheck="false"
                  @input="onField(variant, 'name', ($event.target as HTMLInputElement).value)"
                />
                <span class="at-rule-spacer"></span>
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
                <span
                  class="at-stage-chip"
                  :class="'stage-' + stageOf(variant)"
                  :title="stageOf(variant) === 'mock' ? t('stageMockHint') : t('stageTransformHint')"
                >
                  {{ stageOf(variant) === 'mock' ? t('mockBadge') : t('transformBadge') }}
                </span>
                <button
                  type="button"
                  class="at-scheme-toggle"
                  :aria-expanded="!!expanded[variant.id]"
                  :aria-label="expanded[variant.id] ? t('hideBody') : t('showBody')"
                  :title="expanded[variant.id] ? t('hideBody') : t('showBody')"
                  :data-variant-body-toggle="variant.id"
                  @click="expanded[variant.id] = !expanded[variant.id]"
                >
                  <AppIcon :name="expanded[variant.id] ? 'chevron-up' : 'chevron-down'" :size="12" />
                </button>
                <button
                  v-if="!readonly"
                  type="button"
                  class="ajax-tools-textarea-edit"
                  :title="t('variantEditTip')"
                  :aria-label="t('variantEditTip')"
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
                  :options="menuOptions()"
                  @select="(key: string) => onMenuSelect(key, variant)"
                >
                  <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
                    <AppIcon name="more" />
                  </button>
                </n-dropdown>
              </div>

              <div class="at-variant-conds">
                <template v-if="variant.conditions.length">
                  <span v-for="row in variant.conditions" :key="row.id" class="at-cond-chip">{{
                    conditionLabel(row)
                  }}</span>
                  <span v-if="variant.conditions.length > 1" class="at-cond-mode">
                    {{ variant.conditionMode === 'any' ? t('condModeAny') : t('condModeAll') }}
                  </span>
                </template>
                <!-- 无条件且已配置 = 匹配父规则范围内的所有请求（用户显式添加，不是系统兜底） -->
                <span v-else-if="isConfigured(variant)" class="at-match-all-chip" :title="t('variantCondEmpty2')">{{
                  t('schemeMatchAll')
                }}</span>
                <span v-else class="at-cond-static">{{ t('unconfiguredScheme') }}</span>
                <n-popover
                  v-if="!readonly"
                  :show="!!openCond[variant.id]"
                  @update:show="(v: boolean) => setConditionsOpen(variant, v)"
                  trigger="click"
                  :placement="condPlacement"
                  :show-arrow="false"
                  :width="condWidth"
                  :flip="false"
                  content-class="at-cond-popover"
                  style="padding: 0"
                  :data-cond-version="condVersion(variant)"
                >
                  <template #trigger>
                    <button
                      type="button"
                      class="at-cond-edit"
                      :class="{ 'is-open': !!openCond[variant.id] }"
                      :title="t('editConditions')"
                      :aria-expanded="!!openCond[variant.id]"
                      :aria-label="t('editConditions')"
                      @click="measureCondSpace(variant.id, $event)"
                    >
                      <AppIcon name="filter" :size="11" />
                      <span>{{ variant.conditions.length ? t('editConditions') : t('addCondition') }}</span>
                    </button>
                  </template>

                  <div class="at-cond-panel">
                    <div class="at-cond-panel-head">
                      <span class="at-cond-panel-title">{{ t('variantConditions') }}</span>
                      <span class="at-rule-spacer"></span>
                      <button type="button" class="at-link-btn" @click="closeConditions(variant)">
                        {{ t('collapse') }}
                      </button>
                    </div>
                    <p class="at-cond-panel-hint">{{ t('variantConditionsHint2') }}</p>
                    <p v-if="stageOf(variant) === 'mock'" class="at-cond-panel-hint">{{ t('statusFieldJsOnly') }}</p>
                    <FilterListEditor
                      :model-value="variant.conditions"
                      :mode="variant.conditionMode ?? 'all'"
                      :fields="conditionFields(variant)"
                      :empty-text="t('variantCondEmpty2')"
                      compact
                      :readonly="readonly"
                      @update:model-value="(rows: RuleFilter[]) => onConditions(variant, rows)"
                      @update:mode="(mode: FilterMode) => onConditionMode(variant, mode)"
                    />
                  </div>
                </n-popover>
              </div>

              <!-- 收起时给一行内容摘要；展开后让位给正文编辑区，不再重复预览 -->
              <div
                v-if="!expanded[variant.id]"
                class="at-scheme-summary"
                :title="bodySummary(variant)"
                data-variant-summary
              >
                {{ bodySummary(variant) }}
              </div>

              <!--
          被同阶段更靠前的“匹配全部 / 同条件”方案挡住：这一行永远不会命中。
          不是配置错误，但结果和「白配」一样，所以要说出来并给一个出口（加条件）。
        -->
              <div v-if="isShadowed(variant)" class="at-variant-warn" data-variant-shadowed>
                <AppIcon name="alert" :size="11" />
                <span>{{ t('schemeShadowed') }}</span>
                <span class="at-rule-spacer"></span>
                <button v-if="!readonly" type="button" class="at-link-btn" @click="openConditions(variant)">
                  {{ t('addCondition') }}
                </button>
              </div>

              <div v-if="expanded[variant.id]" class="at-variant-body" :data-variant-body="variant.id">
                <BinaryRuleEditor
                  v-if="kindOf(variant) === 'binary'"
                  :item="
                    { ...item, binaryKey: variant.binaryKey, binaryMeta: variant.binaryMeta } as DefaultInterfaceObject
                  "
                  :readonly="readonly"
                  @update="(payload) => onBinaryUpdate(variant, payload)"
                  @clear="onBinaryClear(variant)"
                />
                <template v-else>
                  <CodeEditor
                    :model-value="variant.responseText"
                    :language="editorLanguageOf(variant)"
                    :height="132"
                    :readonly="readonly"
                    :placeholder="t('responsePlaceholder')"
                    :formatable="formatableOf(variant)"
                    :format-label="kindOf(variant) === 'json' ? t('formatJson') : t('formatStream')"
                    :examples="examplesOf(variant)"
                    :expandable="!readonly"
                    @update:model-value="(value: string) => onField(variant, 'responseText', value)"
                    @format="onFormatVariant(variant)"
                    @expand="emit('open-variant-editor', variant.id)"
                  />
                </template>

                <div class="at-variant-foot">
                  <div class="at-variant-headers-wrap">
                    <span class="at-variant-foot-label">{{ t('responseHeaders') }}</span>
                    <textarea
                      class="at-variant-headers"
                      :value="variant.responseHeaders ?? ''"
                      placeholder="content-type: application/json&#10;cache-control: no-store"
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
                      :class="{ 'is-invalid': statusState(variant) === 'invalid' }"
                      :value="variant.statusCode ?? ''"
                      placeholder="200"
                      inputmode="numeric"
                      maxlength="3"
                      :title="statusTip(variant)"
                      :disabled="readonly"
                      spellcheck="false"
                      @input="onField(variant, 'statusCode', ($event.target as HTMLInputElement).value)"
                    />
                  </div>
                  <!-- SSE：发完是否保持长连接，只有流式响应才有意义 -->
                  <div v-if="kindOf(variant) === 'sse'" class="at-variant-sse-keep">
                    <span class="at-variant-foot-label">{{ t('sseKeepOpen') }}</span>
                    <n-switch
                      size="small"
                      :value="variant.sseKeepOpen === true"
                      :disabled="readonly"
                      :title="t('sseKeepOpenHint')"
                      @update:value="(v: boolean) => onField(variant, 'sseKeepOpen', v)"
                    />
                  </div>
                </div>
              </div>
            </div>
          </VueDraggable>
        </template>
        <!-- 方案可以删到空：空分区仍然存在，明确说明它不参与拦截，并保留添加入口 -->
        <p v-if="!variants.length" class="at-lane-empty" data-lane-empty="response">
          {{ t('stageNone') }} · {{ t('laneEmptyResponse') }}
        </p>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * 规则的「响应处理」分区 = 一张「从上往下 = 优先级从高到低」的方案表。
 *
 * 为什么独立成组件：方案有完整的一套编辑语义（条件、类型、响应体、响应头、二进制），
 * 混在 RuleItem 里会让那个文件重新膨胀回 500 行以上。
 *
 * 关键设计：
 *   1. **类型下拉在每个方案头部常驻**，二进制也不例外（曾经切成二进制就再也切不回去）。
 *   2. **没有兜底**：顺序就是优先级，由用户自己排；无条件且已配置的方案是用户显式加的“匹配全部”。
 *      全空的新行只是占位，不参与匹配。
 *   3. **分阶段展示**：静态 Mock 在发请求前判定、JS 转换在真实响应后判定。两个阶段各自按列表顺序
 *      first-match，所以“上移 / 下移”只在同阶段内交换位置。
 *   4. 行默认只露出名称、条件与一行内容摘要；正文编辑区按需展开。
 */
import { computed, reactive, ref, watch } from 'vue';
import type { DropdownDividerOption, DropdownOption } from 'naive-ui';
import type {
  DefaultInterfaceObject,
  FilterField,
  FilterMode,
  ResponseVariant,
  RuleFilter,
  SchemeExecutionMode,
} from '../../../types';
import type { RuleMutator } from '../lib/ruleMutation';
import AppIcon from '../../../components/ui/AppIcon.vue';
import FilterListEditor from '../../../components/rules/FilterListEditor.vue';
import CodeEditor, { type EditorLanguage } from './CodeEditor.vue';
import BinaryRuleEditor from './BinaryRuleEditor.vue';
import { t, type MessageKey } from '../../../utils/i18n';
import { showToast } from '../../../utils/ui/toast';
import { JSON_RESPONSE_EXAMPLES, JS_RESPONSE_EXAMPLES, SSE_EXAMPLES, WS_EXAMPLES } from '../../../utils/rules/examples';
import { FILTER_FIELDS, VARIANT_FILTER_FIELDS } from '@ajax-tools/rule-engine';
import { statusCodeState } from '@ajax-tools/rule-engine';
import {
  textKindOf,
  formatTextByKind,
  languageOfTextKind,
  streamKindOfTextKind,
  defaultContentTypeOfTextKind,
  withContentTypeHeader,
  isFormattableKind,
  type TextKind,
} from '../../../utils/rules/textKind';
import { isResponseSchemeConfigured } from '@ajax-tools/rule-engine';
import { executionModeOf, newVariantId, normalizeRule } from '@ajax-tools/rule-engine';
import { conditionLabel } from '../../../utils/rules/conditionLabel';
import { VueDraggable } from 'vue-draggable-plus';
import { conditionSignature } from '../../../utils/rules/responsePlan';

const props = defineProps<{
  item: DefaultInterfaceObject;
  variants: ResponseVariant[];
  laneEnabled: boolean;
  /**
   * 单阶段聚焦模式：去掉分区自己的折叠，始终展开；折叠交给规则层那一级。
   * both 模式为 false，保留原有分区折叠。
   */
  merged?: boolean;
  readonly?: boolean;
  /** 修改规则 / 方案：由 App 按 key 定位并持久化，组件不直接碰 storage */
  mutate: RuleMutator;
}>();

const emit = defineEmits<{
  (e: 'add'): void;
  (e: 'copy-to-group', id: string): void;
  (e: 'open-variant-editor', id: string): void;
}>();

/** 方案数量上限：顺序即优先级，太多没人能看清谁先生效 */
const VARIANT_LIMIT = 20;
/** 展示顺序 = 判定顺序：静态 Mock 先于 JS 转换 */
const STAGES: SchemeExecutionMode[] = ['mock', 'transform'];
/** JS 真实响应转换可以按真实 status 分流；静态 Mock 在发请求前判定，拿不到 status */
const TRANSFORM_FILTER_FIELDS: FilterField[] = FILTER_FIELDS;

/**
 * 条件面板的展开状态：每个方案独立。
 * 用显式状态而不是 $refs —— script setup 里 $refs 拿不到模板 ref。
 */
const openCond = ref<Record<string, boolean>>({});
/** 正文编辑区的展开状态：默认收起，只露出摘要 */
const expanded = ref<Record<string, boolean>>({});

/** 分区折叠：禁用分区默认收起，启用分区默认展开；用户手动切过就保留本次选择。 */
const collapsed = ref(!props.laneEnabled);
watch(
  () => props.laneEnabled,
  (enabled) => {
    collapsed.value = !enabled;
  },
);

/** 两个阶段各自一个 VueDraggable：跨阶段没有共享容器，天然不能互拖。 */
const stageLists = reactive<Record<SchemeExecutionMode, ResponseVariant[]>>({ mock: [], transform: [] });
// 深度同步：菜单排序、类型切换、阶段变化都要反映到本地副本
watch(
  () => props.variants,
  () => {
    stageLists.mock = props.variants.filter((variant) => executionModeOf(variant) === 'mock');
    stageLists.transform = props.variants.filter((variant) => executionModeOf(variant) === 'transform');
  },
  { immediate: true, deep: true },
);

function persistOrder(): void {
  const before = props.variants.map((variant) => variant.id).join('|');
  const after = [...stageLists.mock, ...stageLists.transform].map((variant) => variant.id).join('|');
  if (before === after) return;
  props.mutate(props.item, (rule) => {
    const list = variantsOf(rule);
    list.splice(0, list.length, ...stageLists.mock, ...stageLists.transform);
  });
}

const TYPE_LABEL: Record<TextKind, MessageKey> = {
  json: 'typeJson',
  javascript: 'typeJs',
  sse: 'typeSse',
  websocket: 'typeWs',
  text: 'typeText',
  html: 'typeHtml',
  xml: 'typeXml',
  css: 'typeCss',
  markdown: 'typeMd',
  binary: 'typeBinary',
};
const TYPE_OPTIONS: TextKind[] = [
  'json',
  'javascript',
  'text',
  'sse',
  'websocket',
  'html',
  'xml',
  'css',
  'markdown',
  'binary',
];
const typeOptions = computed(() => TYPE_OPTIONS.map((value) => ({ label: t(TYPE_LABEL[value]), value })));

function stageOf(variant: ResponseVariant): SchemeExecutionMode {
  return executionModeOf(variant);
}

const laneCount = computed(() => {
  const enabled = props.variants.filter((variant) => variant.open !== false && isConfigured(variant));
  const mocks = enabled.filter((variant) => stageOf(variant) === 'mock').length;
  const transforms = enabled.length - mocks;
  return `${t('mockBadge')} ${mocks} · ${t('transformBadge')} ${transforms}`;
});
const laneCountTitle = computed(() => `${props.variants.length} ${t('rulesUnit')}`);

function isConfigured(variant: ResponseVariant): boolean {
  return isResponseSchemeConfigured(variant);
}

/**
 * 被同阶段更靠前的启用方案完全覆盖：那一行无条件（匹配全部），或条件与这一行完全相同；
 * 两条“匹配全部”也一样，第二条永远不会命中。只做这两种确定性判断。
 */
function isShadowed(variant: ResponseVariant): boolean {
  if (variant.open === false || !isConfigured(variant)) return false;
  const index = props.variants.indexOf(variant);
  const signature = conditionSignature(variant.conditions, variant.conditionMode);
  return props.variants
    .slice(0, index)
    .some(
      (earlier) =>
        earlier.open !== false &&
        isConfigured(earlier) &&
        stageOf(earlier) === stageOf(variant) &&
        (earlier.conditions.length === 0 ||
          (variant.conditions.length > 0 &&
            conditionSignature(earlier.conditions, earlier.conditionMode) === signature)),
    );
}

/**
 * 浮层内容的动态版本号：naive-ui Popover 的默认插槽在父组件更新时不会重渲染（实测）,
 * 绑定一个随条件变化的属性，保证编辑条件时浮层里的输入框同步刷新。
 */
function condVersion(variant: ResponseVariant): string {
  return conditionSignature(variant.conditions, variant.conditionMode ?? 'all');
}

function conditionFields(variant: ResponseVariant): FilterField[] {
  return stageOf(variant) === 'transform' ? TRANSFORM_FILTER_FIELDS : VARIANT_FILTER_FIELDS;
}

/** 一行内容摘要：状态码 · 正文开头；二进制给文件名；透传说明不改响应体 */
function bodySummary(variant: ResponseVariant): string {
  const kind = kindOf(variant);
  if (!isConfigured(variant)) return t('unconfiguredScheme');
  if (kind === 'binary') {
    return variant.binaryMeta?.name ? `${variant.binaryMeta.name} · ${variant.binaryMeta.size} B` : t('typeBinary');
  }
  if (variant.bodyMode === 'passthrough') return t('bodySummaryPassthrough');
  const text = variant.responseText ?? '';
  if (!text.trim()) return [variant.statusCode?.trim(), t('bodySummaryEmptyExplicit')].filter(Boolean).join(' · ');
  return [variant.statusCode?.trim(), text.trim().replace(/\s+/g, ' ').slice(0, 96)].filter(Boolean).join(' · ');
}

function menuOptions(): Array<DropdownOption | DropdownDividerOption> {
  return [
    { label: t('duplicateVariant'), key: 'duplicate', disabled: props.variants.length >= VARIANT_LIMIT },
    { label: t('copyToGroup'), key: 'copy-to-group' },
    { type: 'divider', key: 'd' },
    { label: t('moveUp'), key: 'up' },
    { label: t('moveDown'), key: 'down' },
    { type: 'divider', key: 'd2' },
    { label: t('deleteVariant'), key: 'remove' },
  ];
}
/** 当前规则的响应方案数组：外部数据可能缺字段，读时补齐 */
function variantsOf(rule: DefaultInterfaceObject): ResponseVariant[] {
  return normalizeRule(rule).responses;
}

function toggleLane(value: boolean): void {
  if (props.readonly) return;
  props.mutate(props.item, (rule) => {
    rule.lanes = rule.lanes ?? { request: { enabled: true, schemes: [] }, response: { enabled: true } };
    rule.lanes.response.enabled = value;
  });
}

function onMenuSelect(key: string, variant: ResponseVariant): void {
  if (key === 'copy-to-group') {
    emit('copy-to-group', variant.id);
    return;
  }
  props.mutate(props.item, (rule) => {
    const list = variantsOf(rule);
    const index = list.findIndex((entry) => entry.id === variant.id);
    if (index < 0) return;
    if (key === 'remove') {
      list.splice(index, 1);
      return;
    }
    if (key === 'duplicate') {
      const source = list[index]!;
      const clone: ResponseVariant = {
        ...JSON.parse(JSON.stringify(source)),
        id: newVariantId(),
        conditions: (source.conditions ?? []).map((condition) => ({ ...condition, id: crypto.randomUUID() })),
        name: (source.name ? source.name + ' ' : '') + t('ruleCopied'),
      };
      list.splice(index + 1, 0, clone);
      return;
    }
    if (key === 'up' || key === 'down') {
      const stage = executionModeOf(list[index]!);
      const sameStage = (entry: ResponseVariant): boolean => executionModeOf(entry) === stage;
      let sibling = key === 'up' ? index - 1 : index + 1;
      while (sibling >= 0 && sibling < list.length && !sameStage(list[sibling]!)) sibling += key === 'up' ? -1 : 1;
      if (sibling < 0 || sibling >= list.length) return;
      [list[index], list[sibling]] = [list[sibling]!, list[index]!];
    }
  });
}

function kindOf(variant: ResponseVariant): TextKind {
  // 复用规则级判定：把方案包成规则形状，保证与引擎同源
  return textKindOf({ ...variant } as Partial<DefaultInterfaceObject>);
}
function editorLanguageOf(variant: ResponseVariant): EditorLanguage {
  const map: Record<TextKind, EditorLanguage> = {
    json: 'json',
    javascript: 'javascript',
    sse: 'sse',
    websocket: 'websocket',
    text: 'text',
    html: 'html',
    xml: 'xml',
    css: 'css',
    markdown: 'markdown',
    binary: 'text',
  };
  return map[kindOf(variant)];
}
function examplesOf(variant: ResponseVariant) {
  switch (kindOf(variant)) {
    case 'json':
      return JSON_RESPONSE_EXAMPLES;
    case 'javascript':
      return JS_RESPONSE_EXAMPLES;
    case 'sse':
      return SSE_EXAMPLES;
    case 'websocket':
      return WS_EXAMPLES;
    default:
      return [];
  }
}
function formatableOf(variant: ResponseVariant): boolean {
  return !props.readonly && isFormattableKind(kindOf(variant));
}

/**
 * 状态码就地校验：非法值不写库是引擎侧的兜底，但用户必须当场看见。
 * 留空是合法配置（静态 Mock 缺省 200，JS 转换 = 不改），所以只有「填了但不合法」才标红。
 */
function statusState(variant: ResponseVariant): 'empty' | 'ok' | 'invalid' {
  return statusCodeState(variant.statusCode);
}
function statusTip(variant: ResponseVariant): string {
  if (statusState(variant) === 'invalid') return t('statusCodeInvalid');
  return t('statusCodeHint');
}

function onTypeChange(variant: ResponseVariant, next: TextKind): void {
  if (props.readonly) return;
  const nextKind = textKindOf({
    language: languageOfTextKind(next),
    streamKind: streamKindOfTextKind(next),
  } as Partial<DefaultInterfaceObject>);
  // 执行方式由内容形态决定：JavaScript = 真实响应转换，其余 = 静态 Mock
  const patch: Partial<ResponseVariant> = {
    language: languageOfTextKind(next),
    executionMode: nextKind === 'javascript' ? 'transform' : 'mock',
  };
  const stream = streamKindOfTextKind(next);
  if (stream) {
    patch.streamKind = stream;
  } else {
    patch.streamKind = undefined;
  }
  // 从二进制切走时清掉文件引用；调用方负责判断 IDB 记录是否还有别处引用
  if (next !== 'binary') {
    patch.binaryKey = undefined;
    patch.binaryMeta = undefined;
  }
  if (next === 'sse' && variant.sseKeepOpen === undefined) {
    patch.sseKeepOpen = false;
  }
  // 静态内容在发请求前判定，拿不到真实 status：status 条件只留在 JS 转换里
  if (patch.executionMode === 'mock' && variant.conditions.some((condition) => condition.field === 'status')) {
    patch.conditions = variant.conditions.filter((condition) => condition.field !== 'status');
    showToast(t('dropStatusConditions'), 'info');
  }
  // 切换类型时同步 content-type 默认值（覆盖旧值、保留其它响应头），省得每次手打
  const defaultContentType = defaultContentTypeOfTextKind(next);
  if (defaultContentType !== undefined) {
    const currentHeaders = variant.responseHeaders ?? '';
    const nextHeaders = withContentTypeHeader(currentHeaders, defaultContentType);
    if (nextHeaders !== currentHeaders) {
      patch.responseHeaders = nextHeaders;
    }
  }
  props.mutate(props.item, (rule) => {
    const target = variantsOf(rule).find((entry) => entry.id === variant.id);
    if (target) {
      Object.assign(target, patch);
    }
  });
}

/**
 * 浮层尺寸与方向按当前方案的触发点计算，并用 `flip: false` 关掉二次自动翻转。
 *
 * naive 2.45 的 popover **没有** x-offset / y-offset（只有 placement / width / flip），
 * 所以横向位置只能是「左边缘 = 触发点」。写死 640px 会在 580 侧栏里溢出 iframe
 * （最右边的删除按钮被裁掉）；交给 flip 又会翻到视口左侧。
 * 唯一可控的杠杆就是宽度：取可用空间的实测值，并留 10px 呼吸位。
 */
const condWidth = ref(360);
const condPlacement = ref<'bottom-start' | 'bottom-end' | 'top-start' | 'top-end'>('bottom-start');

function measureCondSpace(variantId: string, event?: MouseEvent): void {
  const trigger = event?.currentTarget as HTMLElement | null;
  const row = document.querySelector<HTMLElement>(`[data-variant-id="${CSS.escape(variantId)}"]`);
  const el = trigger?.classList.contains('at-cond-edit') ? trigger : row?.querySelector<HTMLElement>('.at-cond-edit');
  const rect = el?.getBoundingClientRect();
  if (!rect) return;
  const viewport = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const edgeGap = 12;
  // 正常固定为 360px；靠近边缘时贴锚点向空间更大的一侧展开并收窄。
  const spaceRight = Math.max(0, viewport - rect.left - edgeGap);
  const spaceLeft = Math.max(0, rect.right - edgeGap);
  const preferredWidth = 360;
  const useRight = spaceRight >= preferredWidth || (spaceRight >= spaceLeft && spaceRight > 0);
  const spaceBelow = Math.max(0, viewportHeight - rect.bottom - edgeGap);
  const spaceAbove = Math.max(0, rect.top - edgeGap);
  const useBottom = spaceBelow >= 240 || spaceBelow >= spaceAbove;
  if (useBottom) {
    condPlacement.value = useRight ? 'bottom-start' : 'bottom-end';
  } else {
    condPlacement.value = useRight ? 'top-start' : 'top-end';
  }
  const available = useRight ? spaceRight : spaceLeft;
  condWidth.value = Math.max(1, Math.min(preferredWidth, available));
}

function setConditionsOpen(variant: ResponseVariant, open: boolean): void {
  openCond.value = open ? { [variant.id]: true } : { ...openCond.value, [variant.id]: false };
}

function openConditions(variant: ResponseVariant): void {
  measureCondSpace(variant.id);
  openCond.value = { [variant.id]: true };
}

function closeConditions(variant: ResponseVariant): void {
  openCond.value = { ...openCond.value, [variant.id]: false };
}

function patchVariant(variant: ResponseVariant, patch: Partial<ResponseVariant>): void {
  if (props.readonly) return;
  props.mutate(props.item, (rule) => {
    const target = variantsOf(rule).find((entry) => entry.id === variant.id);
    if (target) {
      Object.assign(target, patch);
    }
  });
}

function onConditions(variant: ResponseVariant, rows: RuleFilter[]): void {
  patchVariant(variant, { conditions: rows });
}
function onConditionMode(variant: ResponseVariant, mode: FilterMode): void {
  patchVariant(variant, { conditionMode: mode });
}
/** 响应头输入：内容交给 CSS field-sizing 自动撑高，这里只同步数据 */
function onHeadersInput(variant: ResponseVariant, event: Event): void {
  patchVariant(variant, { responseHeaders: (event.target as HTMLTextAreaElement).value });
}

function onField(variant: ResponseVariant, key: keyof ResponseVariant, value: unknown): void {
  const patch = { [key]: value } as Partial<ResponseVariant>;
  // 正文一旦有内容就是“替换响应体”；清空后回到占位，除非用户明确要空响应（全屏编辑器里勾选）
  if (key === 'responseText') {
    patch.bodyMode = typeof value === 'string' && value.length ? 'replace' : undefined;
  }
  patchVariant(variant, patch);
}

function onBinaryUpdate(
  variant: ResponseVariant,
  payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } },
): void {
  patchVariant(variant, { binaryKey: payload.binaryKey, binaryMeta: payload.binaryMeta, language: 'binary' });
}
function onBinaryClear(variant: ResponseVariant): void {
  const resetToJson = variant.language === 'binary';
  const patch: Partial<ResponseVariant> = {
    binaryKey: undefined,
    binaryMeta: undefined,
    ...(resetToJson ? { language: 'json' } : {}),
  };
  if (resetToJson) {
    const defaultContentType = defaultContentTypeOfTextKind('json');
    if (defaultContentType !== undefined) {
      patch.responseHeaders = withContentTypeHeader(variant.responseHeaders ?? '', defaultContentType);
    }
  }
  patchVariant(variant, patch);
}
function onFormatVariant(variant: ResponseVariant): void {
  if (props.readonly) return;
  const pretty = formatTextByKind(variant.responseText, kindOf(variant));
  if (pretty === variant.responseText) return;
  patchVariant(variant, { responseText: pretty, bodyMode: 'replace' });
}
</script>
