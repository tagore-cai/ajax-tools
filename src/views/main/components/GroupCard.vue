<template>
  <div v-show="visible" class="ajax-tools-group" :class="{ 'is-collapsed': collapsedState, 'is-unmatched': unmatched }">
    <div
      class="ajax-tools-iframe-body-header"
      :class="group.headerClass"
      @dragover.prevent="emit('drag-over-group')"
      @drop.prevent="emit('drop-on-group', $event)"
    >
      <span v-if="!readOnly" class="at-group-drag" data-testid="group-drag-handle">
        <AppIcon name="grip" :size="12" />
      </span>
      <button
        type="button"
        class="at-group-toggle"
        :class="{ 'is-open': !collapsedState }"
        :title="searching ? t('collapseWhileSearching') : collapsedState ? t('expandGroup') : t('collapseGroup')"
        :aria-label="searching ? t('collapseWhileSearching') : collapsedState ? t('expandGroup') : t('collapseGroup')"
        :aria-expanded="!collapsedState"
        :disabled="searching"
        @click="toggleCollapse"
      >
        <AppIcon name="chevron-right" :size="15" />
      </button>

      <div style="width: 100%; flex: 1">
        <n-input
          :value="group.summaryText"
          size="small"
          class="ajax-tools-iframe-body-header-input at-group-name"
          :placeholder="t('groupName')"
          :disabled="readOnly"
          @update:value="onNameChange"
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

      <n-popover
        trigger="click"
        placement="bottom-end"
        :show-arrow="false"
        :style="{ width: `${scopePopoverWidth}px`, boxSizing: 'border-box' }"
      >
        <template #trigger>
          <button
            type="button"
            class="at-scope-chip"
            :class="{ 'is-on': !!pageFilter || filterCount > 0, 'is-invalid': pageFilterInvalid }"
            :title="pageFilter || t('pageFilterTip')"
            :aria-label="t('pageScope')"
            @click="measureScopePopover"
          >
            <AppIcon name="filter" :size="13" />
            <span v-if="filterCount" class="at-scope-label">{{ filterCount }}</span>
            <span v-else-if="pageFilter" class="at-scope-label">{{ t('pageScopeOn') }}</span>
          </button>
        </template>
        <div class="at-scope-panel" style="width: 100%">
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
        @update:value="setGroupOpen"
      />
      <n-dropdown v-if="!readOnly" trigger="click" :options="menuItems" @select="onMenuSelect">
        <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
          <AppIcon name="more" />
        </button>
      </n-dropdown>
      <span v-if="dropHint" class="at-group-drop-hint">
        <AppIcon name="arrow-down" :size="12" />
        <span>{{ t('dropToGroup') }}</span>
      </span>
    </div>

    <div v-if="!collapsedState || searching" class="at-group-content">
      <n-collapse :key="index" :expanded-names="expandedNames" @update:expanded-names="onCollapseNames">
        <RuleItem
          v-for="(item, i) in group.interfaceList"
          :key="item.key"
          :item="item"
          :group-index="index"
          :index="i"
          :lane-view="laneView"
          :expanded="expandedNames.includes(item.key)"
          :read-only="readOnly"
          :visible="ruleVisible(item)"
          :drop-indicator="dropIndicator(i)"
          :dragging="draggingKey === item.key"
          :failure="ruleFailures?.[item.key]"
          :mutate="mutateRule"
          @add-request-scheme="emit('rule-add-request-scheme', item)"
          @open-request-scheme-editor="(id: string) => emit('rule-open-request-scheme-editor', item, id)"
          @open-editor="emit('rule-edit', item)"
          @open-filters="emit('rule-filters', item)"
          @delete="deleteRule(item.key)"
          @duplicate="duplicateRule(item.key)"
          @copy-to-group="emit('rule-copy-to-group', item)"
          @move="(placement: 'up' | 'down' | 'top' | 'bottom') => moveRule(item.key, placement)"
          @add-variant="emit('rule-add-variant', item)"
          @copy-variant-to-group="(id: string) => emit('rule-copy-variant-to-group', item, id)"
          @open-variant-editor="(id: string) => emit('rule-open-variant-editor', item, id)"
          @drag-start="(event: DragEvent) => emit('rule-drag-start', item, event)"
          @drag-over="(position: 'before' | 'after') => emit('rule-drag-over', i, position)"
          @drop="(position: 'before' | 'after', copy: boolean) => emit('rule-drop', i, position, copy)"
          @drag-end="emit('rule-drag-end')"
        />
      </n-collapse>

      <div
        class="ajax-tools-iframe-body-footer"
        @dragover.prevent.stop="emit('drag-over-group')"
        @drop.prevent.stop="emit('drop-on-group', $event)"
      >
        <button v-if="!readOnly" type="button" class="ajax-tools-add-rule" @click="addRule">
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
import { computed, h, ref } from 'vue';
import type {
  AjaxDataListObject,
  DefaultInterfaceObject,
  FilterMode,
  LaneView,
  RuleFailureRecord,
  RuleFilter,
} from '../../../types';
import type { GroupMutator, RuleMutator } from '../lib/ruleMutation';
import AppIcon from '../../../components/ui/AppIcon.vue';
import RuleItem from './RuleItem.vue';
import FilterListEditor from '../../../components/rules/FilterListEditor.vue';
import { t } from '../../../utils/i18n';
import { showToast } from '../../../utils/ui/toast';
import { defaultInterface, isValidRegex } from '@ajax-tools/rule-engine';

/**
 * 一个分组卡片：组头（名称 / 计数 / 页面范围 / 组规则 / 开关 / 菜单）+ 规则列表 + 底部添加。
 *
 * 只接收「这一个分组」的数据与只读态，所有写操作以事件上抛给 App.vue ——
 * 组件目录可整体搬到别处复用，不依赖父级的内部状态。
 */
const props = defineProps<{
  group: AjaxDataListObject;
  index: number;
  /** 全局阶段视图（纯 UI）：决定规则行展示请求改写 / 响应处理 / 两者 */
  laneView: LaneView;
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
  /** 修改分组 / 规则：由 App 按 id / key 定位并持久化 */
  mutateGroup: GroupMutator;
  mutateRule: RuleMutator;
  /** 复制规则要搬 IDB 二进制，仍由 App 的拖拽模块统一处理 */
  duplicateRule: (key: string) => void;
  removeGroup: () => void;
  moveGroup: (placement: 'top' | 'bottom') => void;
  /** 规则行的搜索可见性判定：由父级统一提供，避免两处各写一份匹配逻辑 */
  ruleVisible: (item: DefaultInterfaceObject) => boolean;
  /** 本组第 i 条规则的落点指示：由父级按拖拽状态算好 */
  dropIndicator: (index: number) => 'before' | 'after' | null;
  /** 最近一次执行失败的规则（按规则 key） */
  ruleFailures?: Record<string, RuleFailureRecord>;
  /** 正在拖规则，且本组不是源组：组头显示「拖到此处加入本组」 */
  dropHint?: boolean;
}>();

const emit = defineEmits<{
  (e: 'drag-over-group'): void;
  (e: 'drop-on-group', event: DragEvent): void;
  (e: 'rule-edit', item: DefaultInterfaceObject): void;
  (e: 'rule-filters', item: DefaultInterfaceObject): void;
  (e: 'rule-copy-to-group', item: DefaultInterfaceObject): void;
  (e: 'rule-add-request-scheme', item: DefaultInterfaceObject): void;
  (e: 'rule-open-request-scheme-editor', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-add-variant', item: DefaultInterfaceObject): void;
  (e: 'rule-copy-variant-to-group', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-open-variant-editor', item: DefaultInterfaceObject, id: string): void;
  (e: 'rule-drag-start', item: DefaultInterfaceObject, event: DragEvent): void;
  (e: 'rule-drag-over', index: number, position: 'before' | 'after'): void;
  (e: 'rule-drop', index: number, position: 'before' | 'after', copy: boolean): void;
  (e: 'rule-drag-end'): void;
}>();

const total = computed(() => props.group.interfaceList?.length ?? 0);
/** 窄屏时按触发器右侧可用空间收宽度，避免 popover 往左溢出被裁 */
const scopePopoverWidth = ref(360);
function measureScopePopover(event: MouseEvent): void {
  const right = (event.currentTarget as HTMLElement).getBoundingClientRect().right;
  scopePopoverWidth.value = Math.max(260, Math.min(360, Math.round(right - 12)));
}
const pageFilter = computed(() => props.group.pageUrlFilter ?? '');
const pageFilterInvalid = computed(() => !!pageFilter.value && !isValidRegex(pageFilter.value));
const filterCount = computed(() => props.group.filter?.length ?? 0);
const collapsedState = computed(() => props.collapsed);

function toggleCollapse(): void {
  if (props.searching) return;
  props.mutateGroup(props.group, (group) => {
    group.collapsed = !props.collapsed;
  });
}
function onNameChange(value: string): void {
  if (props.readOnly) return;
  props.mutateGroup(props.group, (group) => {
    group.summaryText = value;
  });
}
function onPageFilter(value: string): void {
  if (props.readOnly) return;
  props.mutateGroup(props.group, (group) => {
    group.pageUrlFilter = value;
  });
}
function onFilterRows(rows: RuleFilter[]): void {
  if (props.readOnly) return;
  props.mutateGroup(props.group, (group) => {
    group.filter = rows;
  });
}
function onFilterMode(mode: FilterMode): void {
  if (props.readOnly) return;
  props.mutateGroup(props.group, (group) => {
    group.filterMode = mode;
  });
}
function onCollapseNames(names: string[]): void {
  if (props.readOnly || props.searching) return;
  props.mutateGroup(props.group, (group) => {
    group.collapseActiveKeys = names;
  });
}
function setGroupOpen(open: boolean): void {
  if (props.readOnly) return;
  props.mutateGroup(props.group, (group) => {
    group.interfaceList = group.interfaceList.map((rule) => {
      rule.open = open;
      return rule;
    });
  });
}
function addRule(): void {
  if (props.readOnly) return;
  const key = String(Date.now());
  props.mutateGroup(props.group, (group) => {
    group.collapsed = false;
    group.collapseActiveKeys.push(key);
    group.interfaceList.push({ ...defaultInterface(), key });
  });
}
function deleteRule(key: string): void {
  props.mutateGroup(props.group, (group) => {
    group.collapseActiveKeys = group.collapseActiveKeys.filter((item) => item !== key);
    group.interfaceList = group.interfaceList.filter((item) => item.key !== key);
  });
  showToast(t('ruleDeleted'), 'info');
}
function moveRule(key: string, placement: 'up' | 'down' | 'top' | 'bottom'): void {
  props.mutateGroup(props.group, (group) => {
    const index = group.interfaceList.findIndex((rule) => rule.key === key);
    if (index < 0) return;
    const list = group.interfaceList.slice();
    const [item] = list.splice(index, 1);
    if (!item) return;
    if (placement === 'up') {
      list.splice(Math.max(0, index - 1), 0, item);
    } else if (placement === 'down') {
      list.splice(Math.min(list.length, index + 1), 0, item);
    } else if (placement === 'top') {
      list.unshift(item);
    } else {
      list.push(item);
    }
    group.interfaceList = list;
  });
}

function iconOf(name: string) {
  return () => h(AppIcon, { name, size: 15 });
}
const menuItems = computed(() => [
  { label: t('enableAll'), key: 'enableAll', icon: iconOf('check') },
  { label: t('disableAll'), key: 'disableAll', icon: iconOf('pause') },
  { type: 'divider' as const, key: 'd0' },
  { label: t('expandAllRules'), key: 'expandAllRules', icon: iconOf('chevron-down'), disabled: props.collapsed },
  { label: t('collapseAllRules'), key: 'collapseAllRules', icon: iconOf('chevron-right'), disabled: props.collapsed },
  { type: 'divider' as const, key: 'd1' },
  { label: t('moveTop'), key: 'top', icon: iconOf('arrow-up'), disabled: props.index === 0 },
  { label: t('moveBottom'), key: 'bottom', icon: iconOf('arrow-down') },
  { type: 'divider' as const, key: 'd2' },
  { label: t('deleteGroup'), key: 'delete', icon: iconOf('trash') },
]);
function onMenuSelect(key: string): void {
  if (key === 'enableAll' || key === 'disableAll') {
    setGroupOpen(key === 'enableAll');
    return;
  }
  if (key === 'expandAllRules' || key === 'collapseAllRules') {
    props.mutateGroup(props.group, (group) => {
      group.collapsed = false;
      group.collapseActiveKeys = key === 'expandAllRules' ? group.interfaceList.map((rule) => rule.key) : [];
    });
    return;
  }
  if (key === 'top' || key === 'bottom') {
    props.moveGroup(key);
    return;
  }
  if (key === 'delete') {
    props.removeGroup();
  }
}
</script>
