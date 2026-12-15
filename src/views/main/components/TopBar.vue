<template>
  <nav class="ajax-tools-iframe-action">
    <div class="at-topbar">
      <div v-if="!embedded" class="at-brand">
        <span class="at-brand-mark" :class="{ 'is-off': !switchOn }">
          <AppIcon name="brand" :size="18" :stroke-width="2.2" />
        </span>
        <span class="at-brand-name">{{ t('brand') }}</span>
      </div>

      <button
        v-if="!embedded"
        type="button"
        class="at-status-pill"
        :class="{ 'is-off': !switchOn }"
        :title="t('interceptToggleTip')"
        :aria-label="t('interceptToggleTip')"
        @click="emit('toggle-master')"
      >
        <span class="at-status-dot"></span>
        <span>{{ switchOn ? t('interceptOn') : t('interceptOff') }}</span>
      </button>

      <div class="at-search" :class="{ 'is-active': hasSearch }">
        <AppIcon name="search" :size="15" class="at-search-icon" />
        <input
          ref="searchRef"
          :value="searchText"
          class="at-search-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          :placeholder="t('searchRules')"
          :aria-label="t('searchRules')"
          @input="emit('update:searchText', ($event.target as HTMLInputElement).value)"
          @keydown.esc="clearSearch"
        />
        <span v-if="hasSearch" class="at-search-count" :title="matchedCount + ' / ' + totalCount">
          {{ matchedCount }}/{{ totalCount }}
        </span>
        <button
          v-if="hasSearch"
          type="button"
          class="at-search-clear"
          :title="t('clear')"
          @click="emit('update:searchText', '')"
        >
          <AppIcon name="close" :size="13" />
        </button>
        <kbd v-else class="at-kbd">{{ isMac ? '⌘K' : 'Ctrl K' }}</kbd>
      </div>

      <div class="at-topbar-actions">
        <n-dropdown trigger="click" :options="laneViewItems" @select="onLaneViewSelect">
          <button
            type="button"
            class="at-view-switch"
            :class="{ 'is-active': laneView !== 'both' }"
            :title="`${t('laneViewMode')}: ${laneViewLabel}`"
            :aria-label="`${t('laneViewMode')}: ${laneViewLabel}`"
            :data-lane-view-current="laneView"
            data-testid="lane-view-switch"
          >
            <AppIcon :name="laneViewIconName" :size="16" />
            <span class="at-view-switch-label">{{ laneViewLabel }}</span>
            <AppIcon name="chevron-down" :size="11" class="at-view-switch-chevron" />
          </button>
        </n-dropdown>

        <n-popover trigger="click" placement="bottom-end" :show-arrow="false" style="width: 312px">
          <template #trigger>
            <button type="button" class="at-icon-btn" :title="t('settings')" :aria-label="t('settings')">
              <AppIcon name="settings" />
            </button>
          </template>
          <div class="at-settings">
            <div class="at-settings-title">{{ t('settingsInterception') }}</div>
            <label class="at-setting-row">
              <span class="at-setting-text">
                <span class="at-setting-name">{{ t('topLevelOnly') }}</span>
                <span class="at-setting-desc">{{ t('topLevelOnlyTip') }}</span>
              </span>
              <n-switch
                size="small"
                :value="topLevelOnly"
                @update:value="(v: boolean) => emit('update:topLevelOnly', v)"
              />
            </label>
            <label class="at-setting-row">
              <span class="at-setting-text">
                <span class="at-setting-name">{{ t('non200') }}</span>
                <span class="at-setting-desc">{{ t('non200Tip') }}</span>
              </span>
              <n-switch size="small" :value="non200" @update:value="(v: boolean) => emit('update:non200', v)" />
            </label>
            <div class="at-settings-title">{{ t('language') }}</div>
            <n-radio-group
              :value="locale"
              size="small"
              class="at-lang-group"
              @update:value="(v: Locale) => emit('update:locale', v)"
            >
              <n-radio value="zh">中文</n-radio>
              <n-radio value="en">English</n-radio>
            </n-radio-group>
            <div class="at-settings-sep"></div>
            <div class="at-settings-about">
              <span class="at-settings-version">{{ t('version') }} {{ version }}</span>
              <a href="https://github.com/PengChen96/ajax-tools" target="_blank" rel="noreferrer">
                <AppIcon name="github" :size="14" /> GitHub
              </a>
              <a href="https://github.com/PengChen96/ajax-tools/discussions" target="_blank" rel="noreferrer">
                {{ t('discussions') }}
              </a>
            </div>
          </div>
        </n-popover>

        <button
          v-if="!embedded"
          type="button"
          class="at-icon-btn"
          :title="isDark ? t('themeLight') : t('themeDark')"
          :aria-label="isDark ? t('themeLight') : t('themeDark')"
          @click="emit('toggle-skin')"
        >
          <AppIcon :name="isDark ? 'sun' : 'moon'" />
        </button>

        <button
          v-if="!inIframe && pipSupported"
          type="button"
          class="at-icon-btn at-pip-btn"
          :title="t('pictureInPicture')"
          :aria-label="t('pictureInPicture')"
          @click="emit('pip')"
        >
          <AppIcon name="pip" />
        </button>

        <button
          v-if="pageKnown && hiddenGroupCount"
          type="button"
          class="at-unmatched-toggle"
          :class="{ 'is-on': showUnmatched }"
          :title="t('unmatchedToggleTip')"
          :aria-pressed="showUnmatched"
          data-testid="toggle-unmatched"
          @click="emit('toggle-unmatched')"
        >
          <AppIcon :name="showUnmatched ? 'eye-off' : 'eye'" :size="14" />
          <span>{{ hiddenGroupCount }}</span>
        </button>

        <button type="button" class="at-primary-btn" :title="t('addGroup')" @click="emit('add-group')">
          <AppIcon name="plus" :size="15" />
          <span>{{ t('addGroup') }}</span>
        </button>

        <n-dropdown trigger="click" :options="menuItems" @select="(key: string) => emit('menu', key)">
          <button
            type="button"
            class="at-icon-btn"
            :title="t('moreActions')"
            :aria-label="t('moreActions')"
            data-testid="main-menu"
          >
            <AppIcon name="more" />
          </button>
        </n-dropdown>
      </div>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { computed, h, ref } from 'vue';
import type { LaneView } from '../../../types';
import AppIcon from '../../../components/ui/AppIcon.vue';
import { t, type Locale } from '../../../utils/i18n';
import { isDark } from '../../../utils/ui/skin';
import { supportsDocumentPip } from '../../../utils/ui/pictureInPicture';

/**
 * 主面板顶部工具栏。
 *
 * 只负责「展示 + 上抛意图」：不碰 storage、不持有业务状态，
 * 嵌入态 / 独立窗口态、命中计数、隐藏分组数都由父级算好传进来。
 */
const props = defineProps<{
  embedded: boolean;
  inIframe: boolean;
  switchOn: boolean;
  topLevelOnly: boolean;
  non200: boolean;
  laneView: LaneView;
  locale: Locale;
  searchText: string;
  matchedCount: number;
  totalCount: number;
  isMac: boolean;
  hiddenGroupCount: number;
  showUnmatched: boolean;
  pageKnown: boolean;
  version: string;
}>();

const emit = defineEmits<{
  (e: 'update:searchText', value: string): void;
  (e: 'toggle-master'): void;
  (e: 'toggle-skin'): void;
  (e: 'toggle-unmatched'): void;
  (e: 'update:topLevelOnly', value: boolean): void;
  (e: 'update:non200', value: boolean): void;
  (e: 'update:laneView', value: LaneView): void;
  (e: 'update:locale', value: Locale): void;
  (e: 'add-group'): void;
  (e: 'menu', key: string): void;
  (e: 'pip'): void;
}>();

const searchRef = ref<HTMLInputElement | null>(null);
const hasSearch = computed(() => props.searchText.trim().length > 0);
const laneViewLabel = computed(() => {
  if (props.laneView === 'request') return t('laneViewRequest');
  if (props.laneView === 'response') return t('laneViewResponse');
  return t('laneViewBoth');
});
const laneViewIconName = computed(() => {
  if (props.laneView === 'request') return 'code';
  if (props.laneView === 'response') return 'layers';
  return 'split';
});

function onLaneViewSelect(value: string): void {
  if (value === 'both' || value === 'request' || value === 'response') {
    emit('update:laneView', value);
  }
}

function laneViewIcon(name: string) {
  return () => h(AppIcon, { name, size: 14 });
}

const laneViewItems = computed(() => [
  { label: t('laneViewBoth'), key: 'both', icon: laneViewIcon(props.laneView === 'both' ? 'check' : 'split') },
  {
    label: t('laneViewRequest'),
    key: 'request',
    icon: laneViewIcon(props.laneView === 'request' ? 'check' : 'code'),
  },
  {
    label: t('laneViewResponse'),
    key: 'response',
    icon: laneViewIcon(props.laneView === 'response' ? 'check' : 'layers'),
  },
]);

/** 浏览器没有 Document PiP（Firefox / Safari）就别显示这个按钮：点了只会什么都没发生 */
const pipSupported = supportsDocumentPip();

/** 快捷键由父级统一监听（要避开弹窗遮罩），这里只暴露聚焦能力 */
function focusSearch(): void {
  searchRef.value?.focus();
  searchRef.value?.select();
}
function clearSearch(): void {
  if (!props.searchText) return;
  emit('update:searchText', '');
  searchRef.value?.focus();
}
// 只暴露聚焦能力：快捷键由父级统一监听（要避开弹窗遮罩），Esc 清空则挂在输入框自己身上
defineExpose({ focusSearch });

function iconOf(name: string) {
  return () => h(AppIcon, { name, size: 15 });
}

/** 菜单文案随语言切换，必须是 computed */
const menuItems = computed(() => [
  { label: t('import'), key: 'import', icon: iconOf('inbox') },
  { label: t('importHar'), key: 'importHar', icon: iconOf('file') },
  { label: t('exportBackup'), key: 'exportBackup', icon: iconOf('download') },
  { label: t('operationHistory'), key: 'operationHistory', icon: iconOf('history') },
  { type: 'divider' as const, key: 'd1' },
  { label: t('importSettings'), key: 'importSettings', icon: iconOf('settings') },
  { label: t('exportSettings'), key: 'exportSettings', icon: iconOf('download') },
  { type: 'divider' as const, key: 'd2' },
  { label: t('collapseAllGroups'), key: 'collapseAllGroups', icon: iconOf('chevron-right') },
  { label: t('expandAllGroups'), key: 'expandAllGroups', icon: iconOf('chevron-down') },
  { type: 'divider' as const, key: 'd3' },
  { label: t('dnrPage'), key: 'dnr', icon: iconOf('layers') },
  { label: t('newTab'), key: 'newtab', icon: iconOf('external') },
]);
</script>
