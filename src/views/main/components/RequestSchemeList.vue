<template>
  <section
    class="at-lane at-lane-request"
    :class="{ 'is-off': !laneEnabled, 'is-collapsed': collapsed && !merged, 'is-merged': merged }"
    data-lane="request"
  >
    <header class="at-lane-head">
      <button
        v-if="schemes.length && !merged"
        type="button"
        class="at-lane-collapse"
        data-lane-collapse="request"
        :aria-expanded="!collapsed"
        :aria-label="collapsed ? t('showBody') : t('hideBody')"
        :title="collapsed ? t('showBody') : t('hideBody')"
        @click="collapsed = !collapsed"
      >
        <AppIcon :name="collapsed ? 'chevron-right' : 'chevron-down'" :size="12" />
      </button>
      <div class="at-lane-title">
        <AppIcon name="code" :size="12" />
        <span>{{ t('laneRequest') }}</span>
      </div>
      <span class="at-lane-hint">{{ t('laneRequestHint') }}</span>
      <span class="at-rule-spacer"></span>
      <span class="at-lane-count" data-lane-count="request">{{ laneCount }}</span>
      <n-switch
        size="small"
        :value="laneEnabled"
        :disabled="readonly"
        :title="t('laneRequest') + ' · ' + (laneEnabled ? t('laneEnabled') : t('laneDisabled'))"
        :aria-label="t('laneRequest')"
        data-lane-toggle="request"
        @update:value="(v: boolean) => toggleLane(v)"
      />
      <button
        v-if="!readonly"
        type="button"
        class="at-lane-add"
        data-lane-add="request"
        :disabled="schemes.length >= SCHEME_LIMIT"
        :title="t('addRequestScheme')"
        :aria-label="t('addRequestScheme')"
        @click="emit('add')"
      >
        <AppIcon name="plus" :size="12" />
        <span>{{ t('addRequestScheme') }}</span>
      </button>
    </header>
    <div
      class="at-lane-body-wrap"
      :class="{ 'is-collapsed': collapsed && !merged }"
      :aria-hidden="collapsed && !merged"
    >
      <div class="at-lane-body">
        <p v-if="!laneEnabled" class="at-lane-off-note">{{ t('laneOffNote') }}</p>

        <VueDraggable
          v-model="orderedSchemes"
          class="at-lane-list"
          handle=".at-scheme-drag"
          :animation="120"
          :disabled="readonly"
          ghost-class="at-drag-ghost"
          @end="persistOrder"
        >
          <div
            v-for="(scheme, index) in orderedSchemes"
            :key="scheme.id"
            class="at-scheme at-variant"
            :class="{ 'is-off': scheme.enabled === false, 'is-placeholder': !isConfigured(scheme) }"
            :data-scheme-id="scheme.id"
          >
            <div class="at-variant-head">
              <span v-if="!readonly" class="at-scheme-drag" :title="t('dragHandle')" :aria-label="t('dragHandle')">
                <AppIcon name="grip" :size="12" />
              </span>
              <span class="at-variant-index">{{ index + 1 }}</span>
              <input
                class="at-variant-name"
                :value="scheme.name ?? ''"
                :placeholder="t('schemeNamePlaceholder')"
                :disabled="readonly"
                spellcheck="false"
                @input="onField(scheme, 'name', ($event.target as HTMLInputElement).value)"
              />
              <span class="at-rule-spacer"></span>
              <button
                type="button"
                class="at-scheme-open"
                :title="t('editRequestScheme')"
                :aria-label="t('editRequestScheme')"
                data-scheme-edit
                @click="emit('edit', scheme.id)"
              >
                <AppIcon name="pencil" :size="12" />
              </button>
              <n-switch
                size="small"
                :value="scheme.enabled !== false"
                :disabled="readonly"
                :title="t('enableScheme')"
                :aria-label="t('enableScheme')"
                @update:value="(v: boolean) => onField(scheme, 'enabled', v)"
              />
              <n-dropdown
                v-if="!readonly"
                trigger="click"
                :options="menuOptions(index)"
                @select="(key: string) => onMenuSelect(key, scheme)"
              >
                <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
                  <AppIcon name="more" />
                </button>
              </n-dropdown>
            </div>

            <div class="at-variant-conds">
              <template v-if="scheme.conditions?.length">
                <span v-for="row in scheme.conditions" :key="row.id" class="at-cond-chip">{{
                  conditionLabel(row)
                }}</span>
                <span v-if="scheme.conditions.length > 1" class="at-cond-mode">
                  {{ scheme.conditionMode === 'any' ? t('condModeAny') : t('condModeAll') }}
                </span>
              </template>
              <span v-else-if="isConfigured(scheme)" class="at-match-all-chip">{{ t('schemeMatchAll') }}</span>
              <span v-else class="at-cond-static">{{ t('schemeNoActions') }}</span>
            </div>

            <div
              v-if="linesOf(scheme).length"
              class="at-scheme-summary"
              :title="linesOf(scheme).join(' · ')"
              data-scheme-summary
            >
              <span v-for="(line, lineIndex) in linesOf(scheme)" :key="lineIndex" class="at-scheme-line">
                {{ lineIndex ? ' · ' : '' }}{{ line }}
              </span>
            </div>

            <!-- 规则内遮挡：条件被同一父规则下启用的无条件静态 Mock 完全覆盖 -->
            <div v-if="coveredByMock(scheme)" class="at-variant-warn" data-scheme-covered>
              <AppIcon name="alert" :size="11" />
              <span>{{ t('schemeCoveredByMock') }}</span>
            </div>
          </div>
        </VueDraggable>
        <p v-if="!schemes.length" class="at-lane-empty" data-lane-empty="request">
          {{ t('stageNone') }} · {{ t('laneEmptyRequest') }}
        </p>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * 规则的「请求改写」分区：一张从上往下 = 优先级从高到低的方案表。
 *
 * 每行只露出名称、条件与一行动作摘要；动作内容在方案编辑器（RequestSchemeModal）里改。
 * 组件只发事件，不直接改存储（数据写入由 App.vue 统一负责）。
 */
import { computed, ref, watch } from 'vue';
import type { DropdownDividerOption, DropdownOption } from 'naive-ui';
import type { DefaultInterfaceObject, RequestScheme } from '../../../types';
import type { RuleMutator } from '../lib/ruleMutation';
import AppIcon from '../../../components/ui/AppIcon.vue';
import { t } from '../../../utils/i18n';
import { conditionLabel } from '../../../utils/rules/conditionLabel';
import { createLanes, isRequestSchemeConfigured, newVariantId } from '@ajax-tools/rule-engine';
import { coveringMockOf } from '@ajax-tools/rule-engine';
import { requestSchemeLines, type SchemeLine } from '../../../utils/rules/requestSummary';
import { VueDraggable } from 'vue-draggable-plus';

/** 一个分区里的方案数上限：顺序即优先级，太多的方案没人能看清谁先生效 */
const SCHEME_LIMIT = 20;

const props = defineProps<{
  item: DefaultInterfaceObject;
  schemes: RequestScheme[];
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
  (e: 'edit', id: string): void;
}>();

/** 分区折叠：禁用分区默认收起，启用分区默认展开；用户手动切过就保留本次选择。 */
const collapsed = ref(!props.laneEnabled);
watch(
  () => props.laneEnabled,
  (enabled) => {
    collapsed.value = !enabled;
  },
);

const laneCount = computed(() => {
  const enabled = props.schemes.filter((scheme) => scheme.enabled !== false).length;
  return enabled === props.schemes.length ? String(props.schemes.length) : `${enabled}/${props.schemes.length}`;
});

/** VueDraggable 用本地副本承接排序，落点结束后再按 id 顺序写回规则。 */
const orderedSchemes = ref<RequestScheme[]>([]);
// 深度同步：菜单排序、方案字段替换都要反映到本地副本
watch(
  () => props.schemes,
  () => {
    orderedSchemes.value = [...props.schemes];
  },
  { immediate: true, deep: true },
);

function persistOrder(): void {
  const before = props.schemes.map((scheme) => scheme.id).join('|');
  const after = orderedSchemes.value.map((scheme) => scheme.id).join('|');
  if (before === after) return;
  props.mutate(props.item, (rule) => {
    const schemes = schemesOf(rule);
    schemes.splice(0, schemes.length, ...orderedSchemes.value);
  });
}

function isConfigured(scheme: RequestScheme): boolean {
  return isRequestSchemeConfigured(scheme);
}

function coveredByMock(scheme: RequestScheme): boolean {
  return scheme.enabled !== false && props.laneEnabled && isConfigured(scheme) && !!coveringMockOf(props.item, scheme);
}

/** 一行动作摘要：URL → … / Query · 移除 … / Header · … = … */
function linesOf(scheme: RequestScheme): string[] {
  return requestSchemeLines(scheme.actions).map((line: SchemeLine) => {
    const target = line.target ?? '';
    if (line.kind === 'url') return `${t('actionUrl')} → ${target}`;
    if (line.kind === 'method') return `${t('actionMethod')} → ${target}`;
    const label =
      line.kind === 'query' ? t('actionQuery') : line.kind === 'header' ? t('actionHeader') : t('actionBody');
    if (line.op === 'remove') return `${label} · ${t('rwLineRemove')} ${target}`;
    return `${label} · ${target} = ${line.value ?? ''}`;
  });
}

function menuOptions(index: number): Array<DropdownOption | DropdownDividerOption> {
  return [
    { label: t('editRequestScheme'), key: 'edit' },
    { label: t('duplicateScheme'), key: 'duplicate', disabled: props.schemes.length >= SCHEME_LIMIT },
    { type: 'divider', key: 'd' },
    { label: t('moveUp'), key: 'up', disabled: index === 0 },
    { label: t('moveDown'), key: 'down', disabled: index === props.schemes.length - 1 },
    { type: 'divider', key: 'd2' },
    { label: t('deleteScheme'), key: 'remove' },
  ];
}

function toggleLane(value: boolean): void {
  if (props.readonly) return;
  props.mutate(props.item, (rule) => {
    rule.lanes = rule.lanes ?? createLanes();
    rule.lanes.request.enabled = value;
  });
}

/** 当前规则里的请求方案数组；外部数据可能缺字段，读时补齐 */
function schemesOf(rule: DefaultInterfaceObject): RequestScheme[] {
  rule.lanes = rule.lanes ?? createLanes();
  if (!Array.isArray(rule.lanes.request.schemes)) {
    rule.lanes.request.schemes = [];
  }
  return rule.lanes.request.schemes;
}

function onMenuSelect(key: string, scheme: RequestScheme): void {
  if (key === 'edit') {
    emit('edit', scheme.id);
    return;
  }
  if (key === 'duplicate') {
    props.mutate(props.item, (rule) => {
      const schemes = schemesOf(rule);
      const index = schemes.findIndex((entry) => entry.id === scheme.id);
      const source = schemes[index];
      if (!source) return;
      const clone: RequestScheme = {
        ...JSON.parse(JSON.stringify(source)),
        id: newVariantId(),
        conditions: (source.conditions ?? []).map((condition) => ({ ...condition, id: crypto.randomUUID() })),
        name: (source.name ? source.name + ' ' : '') + t('ruleCopied'),
      };
      schemes.splice(index + 1, 0, clone);
    });
    return;
  }
  if (key === 'remove') {
    props.mutate(props.item, (rule) => {
      const schemes = schemesOf(rule);
      const index = schemes.findIndex((entry) => entry.id === scheme.id);
      if (index >= 0) {
        schemes.splice(index, 1);
      }
    });
    return;
  }
  if (key === 'up' || key === 'down') {
    props.mutate(props.item, (rule) => {
      const schemes = schemesOf(rule);
      const index = schemes.findIndex((entry) => entry.id === scheme.id);
      const next = key === 'up' ? index - 1 : index + 1;
      if (index < 0 || next < 0 || next >= schemes.length) return;
      [schemes[index], schemes[next]] = [schemes[next]!, schemes[index]!];
    });
  }
}

function onField(scheme: RequestScheme, key: keyof RequestScheme, value: unknown): void {
  if (props.readonly) return;
  props.mutate(props.item, (rule) => {
    const target = schemesOf(rule).find((entry) => entry.id === scheme.id);
    if (target) {
      Object.assign(target, { [key]: value } as Partial<RequestScheme>);
    }
  });
}
</script>
