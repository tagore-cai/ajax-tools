<template>
  <div
    v-show="visible"
    class="ajax-tools-group"
    :class="{ 'is-collapsed': collapsedState, 'is-unmatched': unmatched }"
  >
    <div
      class="ajax-tools-iframe-body-header"
      :class="group.headerClass"
      @dragover.prevent="emit('drag-over-group')"
      @drop.prevent="emit('drop-on-group', $event)"
    >
      <button
        type="button"
        class="at-group-toggle"
        :class="{ 'is-open': !collapsedState }"
        :title="searching ? t('collapseWhileSearching') : collapsedState ? t('expandGroup') : t('collapseGroup')"
        :aria-label="searching ? t('collapseWhileSearching') : collapsedState ? t('expandGroup') : t('collapseGroup')"
        :aria-expanded="!collapsedState"
        :disabled="searching"
        @click="emit('toggle-collapse')"
      >
        <AppIcon name="chevron-right" :size="15" />
      </button>

      <div style="width:100%;flex:1">
        <n-input
          :value="group.summaryText"
          size="small"
          class="ajax-tools-iframe-body-header-input at-group-name"
          :placeholder="t('groupName')"
          :disabled="readOnly"
          @update:value="(v: string) => emit('update-name', v)"
        />
      </div>
      <span
        class="ajax-tools-group-count"
        :title="searching ? matchedCount + ' / ' + total + ' ' + t('rulesUnit') : total + ' ' + t('rulesUnit')"
      >
        <strong>{{ searching ? matchedCount : total }}</strong><span class="at-count-label"> {{ t('rulesUnit') }}</span>
      </span>
      <span v-if="enabledCount < total" class="at-group-disabled-count" :title="t('enabledRules')">
        {{ enabledCount }}/{{ total }}
      </span>
      <span v-if="unmatched" class="at-unmatched-badge" :title="t('unmatchedToggleTip')">
        <AppIcon name="lock" :size="10" />
        {{ t('unmatchedBadge') }}
      </span>

      <n-popover trigger="click" placement="bottom-end" :show-arrow="false" style="width: 360px;">
        <template #trigger>
          <button
            type="button"
            class="at-scope-chip"
            :class="{ 'is-on': !!pageFilter || filterCount > 0, 'is-invalid': pageFilterInvalid }"
            :title="pageFilter || t('pageFilterTip')"
            :aria-label="t('pageScope')"
          >
            <AppIcon name="filter" :size="13" />
            <span v-if="filterCount" class="at-scope-label">{{ filterCount }}</span>
            <span v-else-if="pageFilter" class="at-scope-label">{{ t('pageScopeOn') }}</span>
          </button>
        </template>
        <div class="at-scope-panel" style="width: 100%;">
          <div class="at-scope-head">
            <AppIcon name="scope" :size="14" />
            <strong>{{ t('pageScope') }}</strong>
          </div>
          <p class="at-scope-hint">{{ t('groupRuleHint') }}</p>
          <FilterListEditor
            :model-value="group.filter ?? []"
            :mode="group.filterMode ?? 'all'"
            page-scope
            compact
            :readonly="readOnly"
            @update:model-value="onFilterRows"
            @update:mode="onFilterMode"
          />

          <details class="at-scope-advanced" :open="!!pageFilter">
            <summary>{{ t('pageRegexAdvanced') }}</summary>
            <p class="at-scope-hint">{{ t('pageFilterTip') }}</p>
            <n-input
              size="small"
              :value="pageFilter"
              :placeholder="t('pageFilterPlaceholder')"
              :status="pageFilterInvalid ? 'error' : undefined"
              :disabled="readOnly"
              @update:value="onPageFilter"
            />
            <div class="at-scope-footer">
              <span v-if="pageFilterInvalid" class="at-scope-error">{{ t('scopeInvalid') }}</span>
              <button v-if="pageFilter && !readOnly" type="button" class="at-link-btn" @click="onPageFilter('')">
                {{ t('clear') }}
              </button>
            </div>
          </details>
        </div>
      </n-popover>

      <n-switch
        size="small"
        :value="enabledCount > 0"
        :title="t('groupEnableToggle')"
        :disabled="readOnly"
        @update:value="(v: boolean) => emit('toggle-enabled', v)"
      />
      <n-dropdown v-if="!readOnly" trigger="click" :options="menuItems" @select="(k: string) => emit('menu', k)">
        <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
          <AppIcon name="more" />
        </button>
      </n-dropdown>
    </div>

    <div v-if="!collapsedState || searching" class="at-group-content">
      <n-collapse
        :key="index"
        :expanded-names="expandedNames"
        @update:expanded-names="(names: string[]) => emit('collapse-change', names)"
      >
        <RuleItem
          v-for="(item, i) in group.interfaceList"
          :key="item.key"
          :item="item"
          :group-index="index"
          :index="i"
          :read-only="readOnly"
          :visible="ruleVisible(item)"
          :drop-indicator="dropIndicator(i)"
          :dragging="draggingKey === item.key"
          :failure="ruleFailures?.[item.key]"
          @update-field="(key: string, value: string | boolean) => emit('rule-field', item, key, value)"
          @toggle-lane="(lane: keyof RuleLanes, value: boolean) => emit('rule-toggle-lane', item, lane, value)"
          @add-request-scheme="emit('rule-add-request-scheme', item)"
          @remove-request-scheme="(_item: DefaultInterfaceObject, id: string) => emit('rule-remove-request-scheme', item, id)"
          @duplicate-request-scheme="(_item: DefaultInterfaceObject, id: string) => emit('rule-duplicate-request-scheme', item, id)"
          @move-request-scheme="(_item: DefaultInterfaceObject, id: string, placement: 'up' | 'down') => emit('rule-move-request-scheme', item, id, placement)"
          @update-request-scheme="(_item: DefaultInterfaceObject, id: string, patch: Partial<RequestScheme>) => emit('rule-update-request-scheme', item, id, patch)"
          @open-request-scheme-editor="(_item: DefaultInterfaceObject, id: string) => emit('rule-open-request-scheme-editor', item, id)"
          @open-editor="emit('rule-edit', item)"
          @open-filters="emit('rule-filters', item)"
          @delete="emit('rule-delete', item.key)"
          @duplicate="emit('rule-duplicate', item.key)"
          @copy-to-group="emit('rule-copy-to-group', item)"
          @move="(placement: 'up' | 'down' | 'top' | 'bottom') => emit('rule-move', item.key, placement)"
          @add-variant="emit('rule-add-variant', item)"
          @remove-variant="(id: string) => emit('rule-remove-variant', item, id)"
          @duplicate-variant="(id: string) => emit('rule-duplicate-variant', item, id)"
          @copy-variant-to-group="(id: string) => emit('rule-copy-variant-to-group', item, id)"
          @move-variant="(id: string, placement: 'up' | 'down') => emit('rule-move-variant', item, id, placement)"
          @update-variant="(id: string, patch: Partial<ResponseVariant>) => emit('rule-update-variant', item, id, patch)"
          @update-variant-binary="(id: string, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }) => emit('rule-variant-binary', item, id, payload)"
          @clear-variant-binary="(id: string) => emit('rule-clear-variant-binary', item, id)"
          @format-variant="(id: string) => emit('rule-format-variant', item, id)"
          @open-variant-editor="(_item: DefaultInterfaceObject, id: string) => emit('rule-open-variant-editor', item, id)"
          @drag-start="(event: DragEvent) => emit('rule-drag-start', item, event)"
          @drag-over="(position: 'before' | 'after') => emit('rule-drag-over', i, position)"
          @drop="(position: 'before' | 'after', copy: boolean) => emit('rule-drop', i, position, copy)"
          @drag-end="emit('rule-drag-end')"
        />
      </n-collapse>

      <div
        v-if="draggingKey"
        class="at-group-dropzone"
        @dragover.prevent.stop="emit('drag-over-group')"
        @drop.prevent.stop="emit('drop-on-group', $event)"
      >
        <AppIcon name="arrow-down" :size="12" />
        <span>{{ t('dropToGroup') }}</span>
      </div>

      <div class="ajax-tools-iframe-body-footer">
        <button v-if="!readOnly" type="button" class="ajax-tools-add-rule" @click="emit('add-rule')">
          <AppIcon name="plus" :size="14" />
          <span>{{ t('addInterface') }}</span>
        </button>
        <div v-else class="at-group-readonly-hint">
          <AppIcon name="lock" :size="12" />
          <span>{{ t('groupReadonlyHint') }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject, FilterMode, RequestScheme, ResponseVariant, RuleFailureRecord, RuleFilter, RuleLanes } from '../../types';
import AppIcon from '../ui/AppIcon.vue';
import RuleItem from '../rules/RuleItem.vue';
import FilterListEditor from '../rules/FilterListEditor.vue';
import { t } from '../../utils/i18n';
import { isValidRegex } from '../../utils/rules/match';

/**
 * 一个分组卡片：组头（名称 / 计数 / 页面范围 / 组规则 / 开关 / 菜单）+ 规则列表 + 底部添加。
 *
 * 只接收「这一个分组」的数据与只读态，所有写操作以事件上抛给 App.vue ——
 * 组件目录可整体搬到别处复用，不依赖父级的内部状态。
 */
const props = defineProps<{
  group: AjaxDataListObject;
  index: number;
  /**
   * 真正的只读（如未来加「锁定分组」）。注意与 unmatched 区分：
   * 未匹配只表示「不在当前页生效」，不是无权限，不禁用任何编辑。
   */
  readOnly: boolean;
  /** 当前页是否不匹配本组：只影响视觉标记，不影响可编辑性 */
  unmatched: boolean;
  collapsed: boolean;
  /** 搜索中：强制展开命中的规则 */
  searching: boolean;
  /** 搜索关键字是否命中本组 */
  visible: boolean;
  expandedNames: string[];
  /** 当前被拖拽规则的 key（本组内才高亮） */
  draggingKey: string | null;
  enabledCount: number;
  matchedCount: number;
  /** 组菜单项：由父级按语言生成 */
  menuItems: unknown[];
  /** 规则行的搜索可见性判定：由父级统一提供，避免两处各写一份匹配逻辑 */
  ruleVisible: (item: DefaultInterfaceObject) => boolean;
  /** 本组第 i 条规则的落点指示：由父级按拖拽状态算好 */
  dropIndicator: (index: number) => 'before' | 'after' | null;
  /** 最近一次执行失败的规则（按规则 key） */
  ruleFailures?: Record<string, RuleFailureRecord>;
}>();

const emit = defineEmits<{
  (e: 'toggle-collapse'): void;
  (e: 'update-name', value: string): void;
  (e: 'update-page-filter', value: string): void;
  (e: 'update-filter', filters: RuleFilter[], mode: FilterMode): void;
  (e: 'toggle-enabled', value: boolean): void;
  (e: 'menu', key: string): void;
  (e: 'collapse-change', names: string[]): void;
  (e: 'add-rule'): void;
  (e: 'drag-over-group'): void;
  (e: 'drop-on-group', event: DragEvent): void;
  // 规则级事件直接透传
  (e: 'rule-field', item: DefaultInterfaceObject, key: string, value: string | boolean): void;
  (e: 'rule-edit', item: DefaultInterfaceObject): void;
  (e: 'rule-filters', item: DefaultInterfaceObject): void;
  (e: 'rule-delete', key: string): void;
  (e: 'rule-duplicate', key: string): void;
  (e: 'rule-copy-to-group', item: DefaultInterfaceObject): void;
  (e: 'rule-move', key: string, placement: 'up' | 'down' | 'top' | 'bottom'): void;
  (e: 'rule-toggle-lane', item: DefaultInterfaceObject, lane: keyof RuleLanes, value: boolean): void;
  (e: 'rule-add-request-scheme', item: DefaultInterfaceObject): void;
  (e: 'rule-remove-request-scheme', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-duplicate-request-scheme', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-move-request-scheme', item: DefaultInterfaceObject, id: string, placement: 'up' | 'down'): void;
  (e: 'rule-update-request-scheme', item: DefaultInterfaceObject, id: string, patch: Partial<RequestScheme>): void;
  (e: 'rule-open-request-scheme-editor', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-add-variant', item: DefaultInterfaceObject): void;
  (e: 'rule-remove-variant', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-duplicate-variant', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-copy-variant-to-group', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-move-variant', item: DefaultInterfaceObject, id: string, placement: 'up' | 'down'): void;
  (e: 'rule-update-variant', item: DefaultInterfaceObject, id: string, patch: Partial<ResponseVariant>): void;
  (e: 'rule-variant-binary', item: DefaultInterfaceObject, id: string, payload: { binaryKey: string; binaryMeta: { name: string; size: number; mime: string } }): void;
  (e: 'rule-clear-variant-binary', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-format-variant', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-open-variant-editor', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-drag-start', item: DefaultInterfaceObject, event: DragEvent): void;
  (e: 'rule-drag-over', index: number, position: 'before' | 'after'): void;
  (e: 'rule-drop', index: number, position: 'before' | 'after', copy: boolean): void;
  (e: 'rule-drag-end'): void;
}>();

const total = computed(() => props.group.interfaceList?.length ?? 0);
const pageFilter = computed(() => props.group.pageUrlFilter ?? '');
const pageFilterInvalid = computed(() => !!pageFilter.value && !isValidRegex(pageFilter.value));
const filterCount = computed(() => props.group.filter?.length ?? 0);
const collapsedState = computed(() => props.collapsed);

function onPageFilter(value: string): void {
  if (props.readOnly) return;
  emit('update-page-filter', value);
}
function onFilterRows(rows: RuleFilter[]): void {
  if (props.readOnly) return;
  emit('update-filter', rows, props.group.filterMode ?? 'all');
}
function onFilterMode(mode: FilterMode): void {
  if (props.readOnly) return;
  emit('update-filter', props.group.filter ?? [], mode);
}

</script>
