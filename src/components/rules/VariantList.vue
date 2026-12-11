<template>
  <div ref="variantsRoot" class="at-variants">
    <!-- 响应顺序：1 条变体时没有顺序可言，不占高度 -->
    <div v-if="variants.length > 1" class="at-variant-order">
      <span>{{ t('responseOrder') }}</span>
      <span>{{ t('responseOrderHint') }}</span>
    </div>

    <template v-for="(variant, index) in variants" :key="variant.id">
      <!-- 「否则」连接线：把最后一个条件响应和兜底分开，让「兜底接在所有条件之后」可见 -->
      <div v-if="showElseConnector(index)" class="at-else-connector">{{ t('elseConnector') }}</div>

      <div
        class="at-variant"
        :class="{ 'is-off': variant.open === false, 'is-fallback': isFallbackRow(index) }"
        :data-variant-id="variant.id"
      >
        <div class="at-variant-head">
          <span class="at-variant-index">{{ index + 1 }}</span>
          <input
            class="at-variant-name"
            :value="variant.name ?? ''"
            :placeholder="isFallbackRow(index) ? t('variantFallbackName') : t('variantNamePlaceholder')"
            :disabled="readonly"
            spellcheck="false"
            @input="onField(variant, 'name', ($event.target as HTMLInputElement).value)"
          />
          <!-- 兜底标签：锁 + 常驻文案，说明这行无条件、永远在最后 -->
          <span v-if="isFallbackRow(index)" class="at-fallback-chip" :title="t('fallbackLockTip')">
            <AppIcon name="lock" :size="10" />
            <span>{{ t('fallbackAlwaysReturn') }}</span>
          </span>
          <span class="at-rule-spacer"></span>
          <!--
            执行策略：这条变体到底发不发真实请求。放在行头而不是藏在编辑器里，
            因为它是「这条响应怎么来」的核心语义，和类型同等重要。
            只有脚本形式的变体可以点着切换（脚本短路 ↔ 脚本基于真实）；
            静态数据点了也没意义（发真实再整个覆盖），流 / 二进制则只能用声明式生成。
          -->
          <button
            v-if="strategyLabelOf(variant)"
            type="button"
            class="at-strategy-chip"
            :class="['is-' + strategyOf(variant), { 'is-locked': strategyLocked(variant), 'is-forced': statusForced }]"
            :title="strategyTip(variant)"
            :disabled="readonly || strategyLocked(variant)"
            :data-variant-strategy="variant.id"
            @click.stop="cycleStrategy(variant)"
          >{{ strategyLabelOf(variant) }}</button>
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
            :options="menuOptions(index)"
            @select="(key: string) => onMenuSelect(key, variant)"
          >
            <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
              <AppIcon name="more" />
            </button>
          </n-dropdown>
        </div>

        <!--
          无条件、有内容、却被更靠后的兜底占了位：这一行永远不会命中。
          它不是配置错误，但结果和「白配」一样，所以要说出来并给一个出口（加条件）。
        -->
        <div v-if="isShadowedByFallback(index)" class="at-variant-warn">
          <AppIcon name="alert" :size="11" />
          <span>{{ t('shadowedByFallback') }}</span>
          <span class="at-rule-spacer"></span>
          <button type="button" class="at-link-btn" @click="openConditions(variant)">
            {{ t('addCondition') }}
          </button>
        </div>

        <div class="at-variant-conds">
          <template v-if="variant.conditions.length">
            <span v-for="row in variant.conditions" :key="row.id" class="at-cond-chip">{{ conditionLabel(row) }}</span>
            <span v-if="variant.conditions.length > 1" class="at-cond-mode">
              {{ variant.conditionMode === 'any' ? t('condModeAny') : t('condModeAll') }}
            </span>
          </template>
          <!-- 兜底没有条件可编：留着静态文字说明「无条件即命中」，不放按钮 -->
          <span v-else-if="isFallbackRow(index)" class="at-cond-static">
            {{ fallbackHint(variant) }}
          </span>
          <span v-else-if="isUnconfigured(index)" class="at-cond-static">{{ t('unconfiguredRow') }}</span>
          <n-popover
            v-if="!readonly && !isFallbackRow(index)"
            :show="!!openCond[variant.id]"
            @update:show="(v: boolean) => setConditionsOpen(variant, v)"
            trigger="click"
            :placement="condPlacement"
            :show-arrow="false"
            :width="condWidth"
            :flip="false"
            content-class="at-cond-popover"
            style="padding: 0;"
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
                <button type="button" class="at-link-btn" @click="closeConditions(variant)">{{ t('collapse') }}</button>
              </div>
              <p class="at-cond-panel-hint">{{ t('variantConditionsHint') }}</p>
              <FilterListEditor
                :model-value="variant.conditions"
                :mode="variant.conditionMode ?? 'all'"
                :fields="VARIANT_FILTER_FIELDS"
                :empty-text="conditionEmptyText(variant, index)"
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
            @format="emit('format', variant.id)"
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
    </template>

    <button v-if="!readonly" type="button" class="at-variant-add" @click="emit('add')">
      <AppIcon name="plus" :size="13" />
      <span>{{ t('addConditionalResponse') }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DropdownDividerOption, DropdownOption } from 'naive-ui';
import type { DefaultInterfaceObject, FilterMode, ResponseStrategy, ResponseVariant, RuleFilter } from '../../types';
import AppIcon from '../ui/AppIcon.vue';
import FilterListEditor from './FilterListEditor.vue';
import CodeEditor, { type EditorLanguage } from '../editor/CodeEditor.vue';
import BinaryRuleEditor from './BinaryRuleEditor.vue';
import { t } from '../../utils/i18n';
import { JSON_RESPONSE_EXAMPLES, JS_RESPONSE_EXAMPLES, SSE_EXAMPLES, WS_EXAMPLES } from '../../utils/rules/examples';
import { VARIANT_FILTER_FIELDS } from '../../utils/rules/filter';
import { isFallbackVariant, inferResponseStrategy } from '../../utils/rules/variant';
import { statusCodeState } from '../../utils/rules/status';
import { textKindOf, languageOfTextKind, streamKindOfTextKind, isFormattableKind, type TextKind } from '../../utils/rules/textKind';
import { effectiveFallbackId, hasVariantContent } from '../../utils/rules/variant';
import type { MessageKey } from '../../utils/i18n';

/**
 * 一条规则下的响应变体列表 = 一张「从上往下 = 优先级从高到低」的响应表。
 *
 * 为什么独立成组件：变体是「1 条 URL → N 个响应」的载体，自身有完整的一套
 * 编辑语义（条件、类型、响应体、响应头、二进制），混在 RuleItem 里会让那个文件
 * 重新膨胀回 500 行以上。
 *
 * 关键设计：
 *   1. **类型下拉在每个变体头部常驻**，二进制变体也不例外。曾经类型下拉只在
 *      「非二进制」分支里渲染，一旦切成二进制就再也切不回来——本次改造根治它。
 *   2. **兜底钉在最后**（由 normalizeRule 保证）：它不渲染上/下移、删除、条件编辑，
 *      只保留启用/复制——语义上它就是「以上都不满足时返回什么」。
 *   3. 无条件却不在最后的行是存量脏数据：给提示 + 一键移到最后，不静默重排。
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
  (e: 'copy-to-group', id: string): void;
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
  // 新建行的占位条件值为空：显示破折号而不是留白，否则胶囊看起来像渲染坏了
  return head + ' ' + op + ' ' + (row.value || '—');
}

/** 兜底行 = 最后一项且无条件；其余无条件行都是存量脏数据 */
/**
 * 有效兜底 = 最后一个「无条件且有内容」的行（与引擎同源，见 variant.ts）。
 * 不再用「是不是最后一项」判定：新加的空行也排在兜底之前，位置说明不了什么。
 */
function isFallbackRow(index: number): boolean {
  const variant = props.variants[index];
  return !!variant && isFallbackVariant(variant) && variant.id === fallbackId.value;
}
const fallbackId = computed(() => effectiveFallbackId(props.variants));

/** 无条件、有内容、但兜底位已被更靠后的行占了 → 这一行永远不会命中 */
function isShadowedByFallback(index: number): boolean {
  const variant = props.variants[index];
  return !!variant && isFallbackVariant(variant) && hasVariantContent(variant) && variant.id !== fallbackId.value;
}

/** 无条件、也还没内容：新建后尚未配置的中间行，惰性，不算异常 */
function isUnconfigured(index: number): boolean {
  const variant = props.variants[index];
  return !!variant && isFallbackVariant(variant) && !hasVariantContent(variant) && variant.id !== fallbackId.value;
}
/** 「否则」只在兜底之前画，且上面得真的有条件响应才有意义 */
function showElseConnector(index: number): boolean {
  if (!isFallbackRow(index) || index === 0) return false;
  return props.variants.slice(0, index).some((variant) => variant.conditions.length);
}
/**
 * 兜底行的静态说明（替代条件编辑按钮）：
 * 有响应体 → 说明它为什么永远命中；响应体为空 → 中性说明「放行真实请求」，
 * 而不是琥珀警告（放行是合法配置，不是脏数据）。
 */
function fallbackHint(variant: ResponseVariant): string {
  if (variant.bodyMode === 'replace' && !variant.responseText.length) return t('fallbackExplicitEmpty');
  return (variant.responseText ?? '').trim() ? t('variantFallbackHint') : t('fallbackEmptyBody');
}

function menuOptions(index: number): Array<DropdownOption | DropdownDividerOption> {
  const options: Array<DropdownOption | DropdownDividerOption> = [
    { label: t('duplicateVariant'), key: 'duplicate', disabled: props.variants.length >= 20 },
    { label: t('copyToGroup'), key: 'copy-to-group' },
  ];
  // 兜底不可删、不可移：不是禁用置灰，而是整项不渲染
  if (!isFallbackRow(index)) {
    options.push(
      { label: t('moveUp'), key: 'up', disabled: index === 0 },
      { label: t('moveDown'), key: 'down', disabled: index === props.variants.length - 1 },
      { type: 'divider', key: 'd' },
      { label: t('deleteVariant'), key: 'remove', disabled: props.variants.length <= 1 },
    );
  }
  return options;
}
function onMenuSelect(key: string, variant: ResponseVariant): void {
  if (key === 'duplicate') emit('duplicate', variant.id);
  else if (key === 'copy-to-group') emit('copy-to-group', variant.id);
  else if (key === 'remove') emit('remove', variant.id);
  else if (key === 'up' || key === 'down') emit('move', variant.id, key);
}

function kindOf(variant: ResponseVariant): TextKind {
  // 复用规则级判定：把变体包成规则形状，保证与引擎同源
  return textKindOf({ ...variant } as Partial<DefaultInterfaceObject>);
}

/**
 * 变体的执行策略：显式字段优先，缺省按响应体内容推断（与 normalizeRule / 引擎同源）。
 * 空响应体 → undefined，表示「放行真实响应」，不显示策略标签。
 */
function strategyOf(variant: ResponseVariant): ResponseStrategy | undefined {
  return variant.strategy ?? inferResponseStrategy(variant.responseText);
}

/** 流 / 二进制：只能声明式物化，没有「发真实」这一档 */
function strategyLocked(variant: ResponseVariant): boolean {
  const kind = kindOf(variant);
  return kind === 'sse' || kind === 'websocket' || kind === 'binary';
}

/**
 * 规则级 status 条件会强制所有变体走真实（请求阶段拿不到状态码）。
 * 这里要说出来，否则用户看到「静态短路」标签却打了一次真实请求，会以为是 bug。
 */
const statusForced = computed(() => (props.item.filters ?? []).some((row) => row.field === 'status'));

function strategyLabelOf(variant: ResponseVariant): string {
  if (strategyLocked(variant)) return t('strategyStatic');
  const strategy = strategyOf(variant);
  if (strategy === 'static') return t('strategyStatic');
  if (strategy === 'script') return t('strategyScript');
  if (strategy === 'script-real') return t('strategyScriptReal');
  return '';
}

function strategyTip(variant: ResponseVariant): string {
  if (strategyLocked(variant)) return t('strategyLockedTip');
  if (statusForced.value) return t('strategyForcedRealTip');
  const strategy = strategyOf(variant);
  if (strategy === 'static') return t('strategyStaticTip');
  if (strategy === 'script') return t('strategyScriptTip');
  return t('strategyScriptRealTip');
}

/** 脚本形式的变体才可切换：短路生成 ↔ 基于真实响应加工 */
function cycleStrategy(variant: ResponseVariant): void {
  if (props.readonly || strategyLocked(variant)) return;
  const strategy = strategyOf(variant);
  if (strategy !== 'script' && strategy !== 'script-real') return;
  emit('update-variant', variant.id, { strategy: strategy === 'script' ? 'script-real' : 'script' });
}
function editorLanguageOf(variant: ResponseVariant): EditorLanguage {
  const map: Record<TextKind, EditorLanguage> = {
    json: 'json', javascript: 'javascript', sse: 'sse', websocket: 'websocket',
    text: 'text', html: 'html', xml: 'xml', css: 'css', markdown: 'markdown', binary: 'text',
  };
  return map[kindOf(variant)];
}
function examplesOf(variant: ResponseVariant) {
  switch (kindOf(variant)) {
    case 'json': return JSON_RESPONSE_EXAMPLES;
    case 'javascript': return JS_RESPONSE_EXAMPLES;
    case 'sse': return SSE_EXAMPLES;
    case 'websocket': return WS_EXAMPLES;
    default: return [];
  }
}
function formatableOf(variant: ResponseVariant): boolean {
  return !props.readonly && isFormattableKind(kindOf(variant));
}

/**
 * 状态码就地校验：非法值不写库是引擎侧的兜底，但用户必须当场看见。
 * 留空是合法配置（= 不改状态码），所以只有「填了但不合法」才标红。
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
/**
 * 条件编辑器的空态文案必须跟着这行的真实状态走。
 * 一律写「无条件 = 永远命中」是错的：被更靠后的兜底占了位时它其实永远不命中，
 * 而新建的空行只是还没配置 —— 说错比不说更糟。
 */
function conditionEmptyText(variant: ResponseVariant, index: number): string {
  if (isShadowedByFallback(index)) return t('shadowedByFallback');
  if (!hasVariantContent(variant)) return t('unconfiguredRow');
  return t('variantCondEmpty');
}

/**
 * 浮层尺寸与方向按当前变体的触发点计算，并用 `flip: false` 关掉二次自动翻转。
 *
 * naive 2.45 的 popover **没有** x-offset / y-offset（只有 placement / width / flip），
 * 所以横向位置只能是「左边缘 = 触发点」。写死 640px 会在 580 侧栏里溢出 iframe
 * （最右边的删除按钮被裁掉）；交给 flip 又会翻到视口左侧（实测 x = -85）。
 * 唯一可控的杠杆就是宽度：取可用空间的实测值，并留 10px 呼吸位。
 */
const condWidth = ref(360);
const condPlacement = ref<'bottom-start' | 'bottom-end' | 'top-start' | 'top-end'>('bottom-start');
const variantsRoot = ref<HTMLElement | null>(null);

/**
 * 触发点不在固定位置：420 侧栏里它在 x≈48（卡片窄、胶囊少），580 里却在 x≈339
 * （卡片宽、胶囊占位把它推到右边）。所以单一锚点必然一头溢出：
 * 左对齐在 580 下右缘越界，右对齐在 420 下没有向左的空间。
 *
 * 这里按实测位置选锚点 + 算宽度，保证面板贴锚点、最多 360px；靠近视口边缘时收窄，
 * 纵向空间不足时翻到触发点上方。当前规则一次只展开一个面板，避免共用尺寸状态互相影响。
 */
function measureCondSpace(variantId: string, event?: MouseEvent): void {
  const trigger = event?.currentTarget as HTMLElement | null;
  const row = [...(variantsRoot.value?.querySelectorAll<HTMLElement>('.at-variant[data-variant-id]') ?? [])]
    .find((element) => element.dataset.variantId === variantId);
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
  if (useBottom) condPlacement.value = useRight ? 'bottom-start' : 'bottom-end';
  else condPlacement.value = useRight ? 'top-start' : 'top-end';
  const available = useRight ? spaceRight : spaceLeft;
  condWidth.value = Math.max(1, Math.min(preferredWidth, available));
}

function setConditionsOpen(variant: ResponseVariant, open: boolean): void {
  openCond.value = open
    ? { [variant.id]: true }
    : { ...openCond.value, [variant.id]: false };
}

function openConditions(variant: ResponseVariant): void {
  measureCondSpace(variant.id);
  openCond.value = { [variant.id]: true };
}

function closeConditions(variant: ResponseVariant): void {
  openCond.value = { ...openCond.value, [variant.id]: false };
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
