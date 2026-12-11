<template>
  <n-collapse-item
    :name="item.key"
    :data-rule-key="item.key"
    v-show="visible"
    class="at-rule-item"
    :class="{
      'is-dragging': dragging,
      'is-drop-before': dropIndicator === 'before',
      'is-drop-after': dropIndicator === 'after',
      'is-readonly': readOnly,
      'is-disabled': item.open === false,
    }"
  >
    <template #header>
      <div
        class="ajax-tools-rule-row1 at-rule-header"
        @dragover="onDragOver"
        @drop="onDrop"
      >
        <span
          class="at-drag-handle"
          :class="{ 'is-disabled': readOnly }"
          :draggable="!readOnly"
          :title="t('dragHandle')"
          :aria-label="t('dragHandle')"
          @dragstart="onDragStart"
          @dragend="emit('drag-end')"
          @click.stop
        >
          <AppIcon name="grip" :size="12" />
        </span>
        <span class="at-rule-method" :class="methodClass" :title="methodTip">{{ method }}</span>
        <!--
          路径与别名就地可编辑：它们是最常改的两个字段，过去只有只读文本，
          要改必须打开弹窗再翻到「筛选」页，实际用起来就像「不能改」。
        -->
        <input
          v-if="!readOnly"
          class="at-rule-path at-inline-edit"
          :value="pathText"
          :title="t('matchingUrl')"
          :placeholder="t('matchingUrl')"
          spellcheck="false"
          @click.stop
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @keydown.esc="onPathEscape"
          @change="onPathCommit"
        />
        <span v-else class="at-rule-path" :title="item.sourceUrl || item.request">{{ pathText || '—' }}</span>
        <input
          v-if="!readOnly"
          class="at-rule-alias at-inline-edit"
          :value="alias"
          :title="t('aliasLabel')"
          :placeholder="t('aliasPlaceholder')"
          spellcheck="false"
          @click.stop
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @keydown.esc="onAliasEscape"
          @change="onAliasCommit"
        />
        <span class="at-rule-spacer"></span>
        <!--
          筛选入口：规则的「什么时候管」全在这里。必须 @click.stop——
          它在 n-collapse 的 header 里，不阻止冒泡就会顺带折叠/展开整行。
        -->
        <button
          type="button"
          class="at-filter-chip"
          :class="{ 'is-on': filterCount > 0 }"
          :title="filterTip"
          :aria-label="filterTip"
          @click.stop="onOpenFilters"
        >
          <AppIcon name="filter" :size="11" />
          <span v-if="filterCount">{{ filterCount }}</span>
        </button>
        <span class="at-variant-count" :title="t('variantCountTip')">
          <AppIcon name="layers" :size="11" />
          <span>{{ variants.length }}</span>
        </span>
        <!--
          双通道徽标：规则到底改不改请求、碰不碰响应，行头就要能看出来。
          只标「有额外行为」的那一侧，两个通道都开也只多一枚 REQ，避免行头变成标签墙。
        -->
        <span
          v-if="requestOn"
          class="at-channel-chip is-req"
          :title="t('channelRequestBadgeTip')"
        >{{ t('channelRequestBadge') }}</span>
        <span
          v-if="!responseOn"
          class="at-channel-chip is-off"
          :title="t('channelResponseOffBadgeTip')"
        >{{ t('ruleShapePassthrough') }}</span>
        <span
          v-if="kind === 'binary'"
          class="at-bin-dot"
          :title="t('binaryBadge')"
          :aria-label="t('binaryBadge')"
        >{{ t('typeBinary') }}</span>
        <span v-else-if="mixedKinds" class="at-type-chip type-mixed" :title="t('variantMixedTip')">MIX</span>
        <span v-else class="at-type-chip" :class="'type-' + kind" :title="typeHint">{{ typeLabel }}</span>
      </div>
    </template>

    <template #header-extra>
      <div class="at-rule-actions" @click.stop>
        <n-switch
          size="small"
          :value="item.open !== false"
          :disabled="readOnly"
          :title="t('enableRule')"
          @update:value="(value: boolean) => emit('update-field', 'open', value)"
        />
        <n-dropdown
          v-if="!readOnly"
          trigger="click"
          :options="menuItems"
          @select="onSelect"
        >
          <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
            <AppIcon name="more" />
          </button>
        </n-dropdown>
      </div>
    </template>

    <div class="at-rule-body">
      <!--
        双通道：一条规则下两条独立的修改通道，各自折叠、各自总开关。
        请求通道在下、响应通道在上之外没有强弱关系 —— 两者都开就是「先改参数，
        再按响应变体决定短路还是加工真实响应」的链式路径（见 docs/dual-channel-rules.md）。
      -->
      <section class="at-channel at-channel-req" :class="{ 'is-off': !requestOn }">
        <div class="at-channel-head" @click.stop="reqOpen = !reqOpen">
          <span class="at-channel-caret" :class="{ 'is-open': reqOpen }">
            <AppIcon name="chevron-down" :size="11" />
          </span>
          <span class="at-channel-title">{{ t('channelRequest') }}</span>
          <span class="at-channel-hint">{{ requestOn ? t('channelRequestHint') : t('channelRequestOff') }}</span>
          <span class="at-rule-spacer"></span>
          <span v-if="requestOn" class="at-channel-count" :title="t('requestVariantCountTip')">
            {{ requestVariants.length }}
          </span>
          <span @click.stop>
            <n-switch
              size="small"
              :value="requestOn"
              :disabled="readOnly"
              :title="t('channelRequest')"
              @update:value="onRequestChannelToggle"
            />
          </span>
        </div>
        <div v-if="reqOpen && requestOn" class="at-channel-body">
          <RequestVariantList
            :item="item"
            :variants="requestVariants"
            :readonly="readOnly"
            @add="emit('add-request-variant')"
            @remove="(id: string) => emit('remove-request-variant', id)"
            @duplicate="(id: string) => emit('duplicate-request-variant', id)"
            @move="(id: string, placement: 'up' | 'down') => emit('move-request-variant', id, placement)"
            @update-variant="(id: string, patch) => emit('update-request-variant', id, patch)"
          />
        </div>
      </section>

      <section class="at-channel at-channel-res" :class="{ 'is-off': !responseOn }">
        <div class="at-channel-head" @click.stop="resOpen = !resOpen">
          <span class="at-channel-caret" :class="{ 'is-open': resOpen }">
            <AppIcon name="chevron-down" :size="11" />
          </span>
          <span class="at-channel-title">{{ t('channelResponse') }}</span>
          <span class="at-channel-hint">{{ responseOn ? t('channelResponseHint') : t('channelResponseOff') }}</span>
          <span class="at-rule-spacer"></span>
          <span v-if="responseOn" class="at-channel-count" :title="t('variantCountTip')">
            {{ variants.length }}
          </span>
          <span @click.stop>
            <n-switch
              size="small"
              :value="responseOn"
              :disabled="readOnly"
              :title="t('channelResponse')"
              @update:value="onResponseChannelToggle"
            />
          </span>
        </div>
        <div v-if="resOpen && responseOn" class="at-channel-body">
          <VariantList
            :item="item"
            :variants="variants"
            :readonly="readOnly"
            @add="emit('add-variant')"
            @remove="(id: string) => emit('remove-variant', id)"
            @duplicate="(id: string) => emit('duplicate-variant', id)"
            @copy-to-group="(id: string) => emit('copy-variant-to-group', id)"
            @move="(id: string, placement: 'up' | 'down') => emit('move-variant', id, placement)"
            @update-variant="(id: string, patch) => emit('update-variant', id, patch)"
            @update-binary="(id: string, payload) => emit('update-variant-binary', id, payload)"
            @clear-binary="(id: string) => emit('clear-variant-binary', id)"
            @format="(id: string) => emit('format-variant', id)"
            @open-variant-editor="(id: string) => emit('open-variant-editor', item, id)"
          />
        </div>
      </section>
    </div>
  </n-collapse-item>
</template>

<script setup lang="ts">
import { computed, h, ref, watch } from 'vue';
import type { DefaultInterfaceObject, RequestVariant, ResponseVariant } from '../../types';
import { textKindOf, type TextKind } from '../../utils/rules/textKind';
import { normalizeRule } from '../../utils/rules/variant';
import { t, type MessageKey } from '../../utils/i18n';
import AppIcon from '../ui/AppIcon.vue';

import RequestVariantList from './RequestVariantList.vue';
import VariantList from './VariantList.vue';

/**
 * 侧栏单条规则。
 *
 * 收起态只展示「method + 捕获时的完整路径 + 别名」，其余匹配信息都在筛选大列表里；
 * 展开后按响应体类型切换编辑方式：文本 / SSE / WS / 二进制。
 * 组件只发事件，不直接改存储（数据写入由 App.vue 统一负责）。
 */
const props = withDefaults(defineProps<{
  item: DefaultInterfaceObject;
  groupIndex: number;
  index: number;
  readOnly?: boolean;
  dragging?: boolean;
  /** 搜索时该行是否命中（父级统一判定） */
  visible?: boolean;
  dropIndicator?: 'before' | 'after' | null;
}>(), { readOnly: false, dragging: false, dropIndicator: null, visible: true });

const emit = defineEmits<{
  (e: 'update-field', key: string, value: string | boolean): void;
  (e: 'open-editor'): void;
  (e: 'open-filters'): void;
  (e: 'delete'): void;
  (e: 'duplicate'): void;
  (e: 'copy-to-group'): void;
  (e: 'move', placement: 'up' | 'down' | 'top' | 'bottom'): void;
  (e: 'add-variant'): void;
  (e: 'remove-variant', id: string): void;
  (e: 'duplicate-variant', id: string): void;
  (e: 'copy-variant-to-group', id: string): void;
  (e: 'move-variant', id: string, placement: 'up' | 'down'): void;
  (e: 'update-variant', id: string, patch: Partial<ResponseVariant>): void;
  (e: 'update-variant-binary', id: string, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }): void;
  (e: 'clear-variant-binary', id: string): void;
  (e: 'format-variant', id: string): void;
  (e: 'open-variant-editor', item: DefaultInterfaceObject, id: string): void;
  (e: 'add-request-variant'): void;
  (e: 'remove-request-variant', id: string): void;
  (e: 'duplicate-request-variant', id: string): void;
  (e: 'move-request-variant', id: string, placement: 'up' | 'down'): void;
  (e: 'update-request-variant', id: string, patch: Partial<RequestVariant>): void;
  (e: 'drag-start', event: DragEvent): void;
  (e: 'drag-over', position: 'before' | 'after'): void;
  (e: 'drop', position: 'before' | 'after', copy: boolean): void;
  (e: 'drag-end'): void;
}>();

const TYPE_LABEL: Record<TextKind, MessageKey> = {
  json: 'typeJson', javascript: 'typeJs', sse: 'typeSse', websocket: 'typeWs',
  text: 'typeText', html: 'typeHtml', xml: 'typeXml', css: 'typeCss', markdown: 'typeMd', binary: 'typeBinary',
};
const TYPE_HINT: Record<TextKind, MessageKey> = {
  json: 'typeHintJson', javascript: 'typeHintJs', sse: 'typeHintSse', websocket: 'typeHintWs',
  text: 'typeHintText', html: 'typeHintMarkup', xml: 'typeHintMarkup', css: 'typeHintMarkup',
  markdown: 'typeHintMarkup', binary: 'binaryDropDesc',
};

/** 变体列表：读时归一化，保证老数据也至少有一个变体 */
const normalized = computed(() => normalizeRule(props.item));
const variants = computed<ResponseVariant[]>(() => normalized.value.responses);

/**
 * 双通道状态。缺省值由 normalizeRule 补齐：
 * 老数据有请求改写扁平字段 → 请求通道自动开（所见即既往行为）；响应通道缺省开。
 */
const requestVariants = computed<RequestVariant[]>(() => normalized.value.requestVariants ?? []);
const requestOn = computed(() => normalized.value.requestModifyOn === true);
const responseOn = computed(() => normalized.value.responseModifyOn !== false);

/**
 * 通道折叠状态：本地，不落库。
 * 响应通道默认展开（这是老用户打开规则就想看的东西）；请求通道默认收起，
 * 需要时再点开 —— 否则每条规则一展开就是两屏高。
 */
const reqOpen = ref(false);
const resOpen = ref(true);

/**
 * 通道开着却收起 = 配置被藏起来：请求通道一旦打开就自动展开一次。
 * 只在「关 → 开」时自动展开，用户手动收起后不会被反复弹开（watch 只认开关值变化）。
 */
watch(requestOn, (value) => {
  if (value) reqOpen.value = true;
}, { immediate: true });

function onRequestChannelToggle(value: boolean): void {
  if (props.readOnly) return;
  emit('update-field', 'requestModifyOn', value);
  if (!value) return;
  // 开了却没有任何变体 = 通道空转（引擎要求至少一条变体才应用改写），直接补一条
  reqOpen.value = true;
  if (!requestVariants.value.length) emit('add-request-variant');
}

function onResponseChannelToggle(value: boolean): void {
  if (props.readOnly) return;
  emit('update-field', 'responseModifyOn', value);
  if (value) resOpen.value = true;
}

/** 行头徽标用的类型：只有一个变体时显示它的类型，多个变体且类型不同则显示 MIX */
const kinds = computed(() => new Set(variants.value.map((v) => textKindOf({ ...v } as Partial<DefaultInterfaceObject>))));
/**
 * 类型徽标取自**变体**，不能取 `props.item` 的扁平字段：扁平字段现在只是老数据的
 * 读取入口，用户在变体表里改了类型不会回写它，读它会让徽标停在旧值上。
 * 类型不一致时按兜底行（最后一项）判定，MIX 由 mixedKinds 负责。
 */
const kind = computed<TextKind>(() => {
  const list = [...kinds.value];
  if (list.length === 1) return list[0]!;
  const row = variants.value[variants.value.length - 1];
  return row ? textKindOf({ ...row } as Partial<DefaultInterfaceObject>) : textKindOf(props.item);
});
const mixedKinds = computed(() => kinds.value.size > 1);
const typeLabel = computed(() => t(TYPE_LABEL[kind.value]));
const typeHint = computed(() => t(TYPE_HINT[kind.value]));

/** 行头筛选入口：条数 = 「什么时候管」的条件数（0 时只留图标，不给噪音） */
const filterCount = computed(() => props.item.filters?.length ?? 0);
const filterTip = computed(() => t('filtersEntryTip') + ' · ' + t('filterCountTip') + ' ' + filterCount.value);

const method = computed(() => props.item.matchMethod || '*');
const methodClass = computed(() => ('method-' + (props.item.matchMethod || 'any')).toLowerCase());
/** 方法徽标说明：空值 = 任意方法（星号容易看不懂），否则标明当前锁定的方法 */
const methodTip = computed(() => props.item.matchMethod ? t('filterFieldMethod') + ': ' + method.value : t('methodAnyTip'));
const alias = computed(() => props.item.alias || props.item.requestDes || '');
/**
 * 行头展示的路径：优先 sourceUrl（捕获时的完整 URL，带查询串），
 * 它比手写的 request 更完整。用户改过 request 后 sourceUrl 会被清空，
 * 那时自然回落到 request —— 不会出现「改完还显示旧路径」。
 */
/**
 * 「包含」类匹配（normal / contains / ncontains）存的是 URL 子串，展示成
 * `pathname + search` 既好看又等价；但 eq / neq 是**完整 URL 相等**，
 * regex 存的是**模式串**——把这两种也简化成路径再提交，规则会当场失效：
 *   eq   `https://api.x.com/v1/order?id=7` → 提交 `/v1/order?id=7` → 永不相等
 *   regex `https://api\.x\.com/v1/.*` → new URL() 解析出 `/.x/.com/v1/.*` → 模式被破坏
 * 就地编辑提交的值就是引擎要存的值：非「包含」类原样显示 request，所见即所存。
 */
const pathLikeMatch = computed(() => {
  const type = props.item.matchType || 'normal';
  return type !== 'eq' && type !== 'neq' && type !== 'regex';
});
const pathText = computed(() => {
  if (!pathLikeMatch.value) return props.item.request || '';
  const raw = props.item.sourceUrl || props.item.request || '';
  try {
    const url = new URL(raw);
    return url.pathname + url.search;
  } catch { return raw; }
});

/** 输入框失焦/回车提交；提交的是用户在框里看到的那个值（可能是路径，也可能是完整 URL） */
function onPathCommit(event: Event): void {
  const next = (event.target as HTMLInputElement).value.trim();
  if (next === pathText.value) return;
  emit('update-field', 'request', next);
}
function onPathEscape(event: KeyboardEvent): void {
  const input = event.target as HTMLInputElement;
  input.value = pathText.value;
  input.blur();
}
function onAliasCommit(event: Event): void {
  const next = (event.target as HTMLInputElement).value.trim();
  if (next === alias.value) return;
  emit('update-field', 'alias', next);
  // 别名同步旧字段，保证导出/旧版本导入仍可读
  emit('update-field', 'requestDes', next);
}
function onAliasEscape(event: KeyboardEvent): void {
  const input = event.target as HTMLInputElement;
  input.value = alias.value;
  input.blur();
}

const menuItems = computed(() => {
  if (props.readOnly) return [];
  return [
    { label: t('modalTitleMatchRequest'), key: 'edit', icon: () => h(AppIcon, { name: 'pencil', size: 14 }) },
    { label: t('copyRule'), key: 'duplicate', icon: () => h(AppIcon, { name: 'copy', size: 14 }) },
    { label: t('copyRuleToGroup'), key: 'copy-to-group', icon: () => h(AppIcon, { name: 'copy', size: 14 }) },
    { type: 'divider', key: 'd0' },
    { label: t('moveUp'), key: 'up', icon: () => h(AppIcon, { name: 'arrow-up', size: 14 }) },
    { label: t('moveDown'), key: 'down', icon: () => h(AppIcon, { name: 'arrow-down', size: 14 }) },
    { label: t('moveTop'), key: 'top', icon: () => h(AppIcon, { name: 'chevron-up', size: 14 }) },
    { label: t('moveBottom'), key: 'bottom', icon: () => h(AppIcon, { name: 'chevron-down', size: 14 }) },
    { type: 'divider', key: 'd1' },
    { label: t('deleteRule'), key: 'delete', icon: () => h(AppIcon, { name: 'trash', size: 14 }) },
  ];
});

function onSelect(key: string): void {
  if (key === 'edit') emit('open-editor');
  else if (key === 'duplicate') emit('duplicate');
  else if (key === 'copy-to-group') emit('copy-to-group');
  else if (key === 'delete') emit('delete');
  else emit('move', key as 'up' | 'down' | 'top' | 'bottom');
}

/** 筛选入口：只读时不弹窗（弹窗本身也按只读渲染，但没必要给一次空白交互） */
function onOpenFilters(): void {
  if (props.readOnly) return;
  emit('open-filters');
}

function onDragStart(event: DragEvent): void {
  if (props.readOnly) return;
  emit('drag-start', event);
}

function positionOf(event: DragEvent): 'before' | 'after' {
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return 'after';
  const rect = el.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

function onDragOver(event: DragEvent): void {
  if (props.readOnly) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = (event.altKey || event.metaKey || event.ctrlKey) ? 'copy' : 'move';
  emit('drag-over', positionOf(event));
}

function onDrop(event: DragEvent): void {
  if (props.readOnly) return;
  event.preventDefault();
  emit('drop', positionOf(event), !!(event.altKey || event.metaKey || event.ctrlKey));
}

</script>
