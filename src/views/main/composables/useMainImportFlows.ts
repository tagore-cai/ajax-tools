import type { Ref } from 'vue';
import type { AjaxDataListObject, DefaultInterfaceObject } from '../../../types';
import { COLOR_MAP } from '@ajax-tools/rule-engine';
import { t, initLocale } from '../../../utils/i18n';
import { getState } from '../../../utils/storage';
import { collectSettings, buildSettingsFile } from '../../../utils/storage/settingsFile';
import { exportJSON } from '../../../utils/storage/exportJson';
import { planRuleImport, uniqueImportedRules } from '../../../utils/rules/ruleImportPlan';
import { initSkin } from '../../../utils/ui/skin';
import type { ToastKind } from '../../../utils/ui/toast';

type BackupSummary = { rules: number; settings: boolean; binaries: number; bodies: number };
type ImportTarget = {
  groupIndex: number;
  groupId?: string;
  newGroupName?: string;
  rules: DefaultInterfaceObject[];
};

type ImportFlowOptions = {
  groups: Ref<AjaxDataListObject[]>;
  persist: () => void;
  setBaseFromCached: (groups: AjaxDataListObject[]) => void;
  switchOn: Ref<boolean>;
  switchOnNot200: Ref<boolean>;
  topLevelOnly: Ref<boolean>;
  showToast: (message: string, type?: ToastKind, duration?: number) => number;
};

export function useMainImportFlows(options: ImportFlowOptions) {
  const { groups, persist, setBaseFromCached, switchOn, switchOnNot200, topLevelOnly, showToast } = options;

  function onImported(data: AjaxDataListObject[]): void {
    if (!Array.isArray(data)) return;
    const { list, added, dropped } = planRuleImport(groups.value, data);
    groups.value = list;
    persist();
    if (dropped > 0) {
      showToast(`${dropped} ${t('legacyRulesIgnored')}`, 'info', 6000);
    }
    if (added === 0) {
      showToast(t('allDuplicated'), 'info');
    } else {
      showToast(`${t('importDone')} · ${added}`, 'success');
    }
  }

  function onImportedInto(payload: ImportTarget): void {
    if (!Array.isArray(payload.rules) || !payload.rules.length) return;
    let group = payload.groupId
      ? groups.value.find((entry) => entry.id === payload.groupId)
      : payload.groupIndex >= 0
        ? groups.value[payload.groupIndex]
        : undefined;
    if (payload.groupIndex >= 0 && !group) {
      showToast(t('captureTargetChanged'), 'error');
      return;
    }
    if (!group) {
      group = {
        summaryText: payload.newGroupName?.trim() || t('newGroupName'),
        collapsed: false,
        collapseActiveKeys: [],
        headerClass: COLOR_MAP[groups.value.length % COLOR_MAP.length],
        interfaceList: [],
      };
      groups.value.push(group);
    }
    const { rules: fresh, dropped } = uniqueImportedRules(group.interfaceList ?? [], payload.rules);
    if (dropped > 0) {
      showToast(`${dropped} ${t('legacyRulesIgnored')}`, 'info', 6000);
    }
    if (!fresh.length) {
      showToast(t('allDuplicated'), 'info');
      return;
    }
    group.collapsed = false;
    group.interfaceList = [...(group.interfaceList ?? []), ...fresh];
    group.collapseActiveKeys = [...group.collapseActiveKeys, ...fresh.map((rule) => rule.key)];
    persist();
    showToast(`${t('importDone')} · ${fresh.length}`, 'success');
  }

  async function onExportSettings(): Promise<void> {
    const settings = await collectSettings();
    const stamp = new Date().toISOString().slice(0, 10);
    exportJSON(`AjaxInterceptorSettings_${stamp}`, buildSettingsFile(settings));
    showToast(t('settingsExported'), 'success');
  }

  function backupSummaryParts(summary: BackupSummary): string[] {
    return [
      summary.rules ? `${t('backupRules')} ${summary.rules}` : '',
      summary.settings ? t('backupSettings') : '',
      summary.binaries ? `${t('backupBinaries')} ${summary.binaries}` : '',
      summary.bodies ? `${t('backupBodies')} ${summary.bodies}` : '',
    ].filter(Boolean);
  }

  function onBackupExported(summary: BackupSummary): void {
    showToast(`${t('backupExported')} ${backupSummaryParts(summary).join(' · ')}`, 'success', 4200);
  }

  async function refreshFromStorage(): Promise<void> {
    await initLocale();
    const state = await getState([
      'ajaxToolsSwitchOn',
      'ajaxToolsSwitchOnNot200',
      'ajaxToolsTopLevelOnly',
      'ajaxDataList',
    ]);
    switchOn.value = state.ajaxToolsSwitchOn;
    switchOnNot200.value = state.ajaxToolsSwitchOnNot200;
    topLevelOnly.value = state.ajaxToolsTopLevelOnly;
    if (state.ajaxDataList) {
      groups.value = state.ajaxDataList;
    }
    setBaseFromCached(state.ajaxDataList ?? groups.value);
    await initSkin();
  }

  function onBackupRestored(summary: BackupSummary): void {
    void refreshFromStorage().then(() => {
      showToast(`${t('restoreDone')} ${backupSummaryParts(summary).join(' · ')}`, 'success', 4200);
    });
  }

  return { onImported, onImportedInto, onExportSettings, onBackupExported, onBackupRestored };
}
