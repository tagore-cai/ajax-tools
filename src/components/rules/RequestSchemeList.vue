<template>
  <section class="at-lane at-lane-request" :class="{ 'is-off': !laneEnabled }" data-lane="request">
    <header class="at-lane-head">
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
        @update:value="(v: boolean) => emit('toggle-lane', v)"
      />
      <button v-if="!readonly" type="button" class="at-lane-add" data-lane-add="request" :disabled="schemes.length >= SCHEME_LIMIT" :title="t('addRequestScheme')" :aria-label="t('addRequestScheme')" @click="emit('add')">
        <AppIcon name="plus" :size="12" />
        <span>{{ t('addRequestScheme') }}</span>
      </button>
    </header>
    <p v-if="!laneEnabled" class="at-lane-off-note">{{ t('laneOffNote') }}</p>

    <div
      v-for="(scheme, index) in schemes"
      :key="scheme.id"
      class="at-scheme at-variant"
      :class="{ 'is-off': scheme.enabled === false, 'is-placeholder': !isConfigured(scheme) }"
      :data-scheme-id="scheme.id"
    >
      <div class="at-variant-head">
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
        <n-dropdown v-if="!readonly" trigger="click" :options="menuOptions(index)" @select="(key: string) => onMenuSelect(key, scheme)">
          <button type="button" class="at-icon-btn" :title="t('more')" :aria-label="t('more')">
            <AppIcon name="more" />
          </button>
        </n-dropdown>
      </div>

      <div class="at-variant-conds">
        <template v-if="scheme.conditions?.length">
          <span v-for="row in scheme.conditions" :key="row.id" class="at-cond-chip">{{ conditionLabel(row) }}</span>
          <span v-if="scheme.conditions.length > 1" class="at-cond-mode">
            {{ scheme.conditionMode === 'any' ? t('condModeAny') : t('condModeAll') }}
          </span>
        </template>
        <span v-else-if="isConfigured(scheme)" class="at-match-all-chip">{{ t('schemeMatchAll') }}</span>
        <span v-else class="at-cond-static">{{ t('schemeNoActions') }}</span>
      </div>

      <div v-if="linesOf(scheme).length" class="at-scheme-summary" :title="linesOf(scheme).join(' · ')" data-scheme-summary>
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
    <p v-if="!schemes.length" class="at-lane-empty" data-lane-empty="request">{{ t('stageNone') }} · {{ t('laneEmptyRequest') }}</p>
  </section>
</template>

<script setup lang="ts">
/**
 * 规则的「请求改写」分区：一张从上往下 = 优先级从高到低的方案表。
 *
 * 每行只露出名称、条件与一行动作摘要；动作内容在方案编辑器（RequestSchemeModal）里改。
 * 组件只发事件，不直接改存储（数据写入由 App.vue 统一负责）。
 */
import { computed } from 'vue';
import type { DropdownDividerOption, DropdownOption } from 'naive-ui';
import type { DefaultInterfaceObject, RequestScheme } from '../../types';
import AppIcon from '../ui/AppIcon.vue';
import { t } from '../../utils/i18n';
import { conditionLabel } from '../../utils/rules/conditionLabel';
import { isRequestSchemeConfigured } from '../../utils/rules/lanes';
import { coveringMockOf } from '../../utils/rules/simulate';
import { requestSchemeLines, type SchemeLine } from '../../utils/rules/requestSummary';

/** 一个分区里的方案数上限：顺序即优先级，太多的方案没人能看清谁先生效 */
const SCHEME_LIMIT = 20;

const props = defineProps<{
  item: DefaultInterfaceObject;
  schemes: RequestScheme[];
  laneEnabled: boolean;
  readonly?: boolean;
}>();

const emit = defineEmits<{
  (e: 'toggle-lane', value: boolean): void;
  (e: 'add'): void;
  (e: 'edit', id: string): void;
  (e: 'remove', id: string): void;
  (e: 'duplicate', id: string): void;
  (e: 'move', id: string, placement: 'up' | 'down'): void;
  (e: 'update', id: string, patch: Partial<RequestScheme>): void;
}>();

const laneCount = computed(() => {
  const enabled = props.schemes.filter((scheme) => scheme.enabled !== false).length;
  return enabled === props.schemes.length ? String(props.schemes.length) : `${enabled}/${props.schemes.length}`;
});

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
    const label = line.kind === 'query' ? t('actionQuery') : line.kind === 'header' ? t('actionHeader') : t('actionBody');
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

function onMenuSelect(key: string, scheme: RequestScheme): void {
  if (key === 'edit') emit('edit', scheme.id);
  else if (key === 'duplicate') emit('duplicate', scheme.id);
  else if (key === 'remove') emit('remove', scheme.id);
  else if (key === 'up' || key === 'down') emit('move', scheme.id, key);
}

function onField(scheme: RequestScheme, key: keyof RequestScheme, value: unknown): void {
  if (props.readonly) return;
  emit('update', scheme.id, { [key]: value } as Partial<RequestScheme>);
}
</script>
