import { browser } from 'wxt/browser';
import { getState, setState, StorageKey, type StoredState } from './index';
import { STORAGE_KEY_LOCALE } from '../i18n';

/**
 * 设置文件的导出 / 导入。
 *
 * 只包含「偏好设置」：开关、皮肤、语言、U-Network 数据源等。
 * 不含规则数据（ajaxDataList），也不含 iframeVisible 这类纯 UI 瞬时状态 ——
 * 规则本身已有独立的导入导出口。
 */

export type ExportableSettings = Pick<
  StoredState,
  | 'ajaxToolsSwitchOn'
  | 'ajaxToolsSwitchOnNot200'
  | 'ajaxToolsTopLevelOnly'
  | 'ajaxToolsCaptureOn'
  | 'ajaxToolsLaneView'
  | 'ajaxToolsSkin'
  | 'unetworkMetaSource'
  | 'unetworkMergeWindow'
> & { locale?: 'en' | 'zh' };

export const SETTINGS_FILE_FORMAT = 'ajax-tools-settings';
export const SETTINGS_FILE_VERSION = 1;

const BOOLEAN_KEYS = [
  'ajaxToolsSwitchOn',
  'ajaxToolsSwitchOnNot200',
  'ajaxToolsTopLevelOnly',
  'ajaxToolsCaptureOn',
] as const;
const ENUM_KEYS = {
  ajaxToolsSkin: ['light', 'dark'],
  unetworkMetaSource: ['auto', 'capture'],
  ajaxToolsLaneView: ['both', 'request', 'response'],
  locale: ['en', 'zh'],
} as const;

/** 导出：从存储读取当前值（只读一次，避免读取过程中设置变化导致文件前后不一致） */
export async function collectSettings(): Promise<ExportableSettings> {
  const state = await getState([
    'ajaxToolsSwitchOn',
    'ajaxToolsSwitchOnNot200',
    'ajaxToolsTopLevelOnly',
    'ajaxToolsCaptureOn',
    'ajaxToolsLaneView',
    'ajaxToolsSkin',
    'unetworkMetaSource',
    'unetworkMergeWindow',
  ]);
  const raw = (await browser.storage.local.get(STORAGE_KEY_LOCALE)) as Record<string, unknown>;
  const locale = raw[STORAGE_KEY_LOCALE];
  return {
    ajaxToolsSwitchOn: state.ajaxToolsSwitchOn,
    ajaxToolsSwitchOnNot200: state.ajaxToolsSwitchOnNot200,
    ajaxToolsTopLevelOnly: state.ajaxToolsTopLevelOnly,
    ajaxToolsCaptureOn: state.ajaxToolsCaptureOn,
    ajaxToolsLaneView: state.ajaxToolsLaneView,
    ajaxToolsSkin: state.ajaxToolsSkin,
    unetworkMetaSource: state.unetworkMetaSource,
    unetworkMergeWindow: state.unetworkMergeWindow,
    ...(locale === 'en' || locale === 'zh' ? { locale } : {}),
  };
}

export function buildSettingsFile(settings: ExportableSettings): Record<string, unknown> {
  return {
    format: SETTINGS_FILE_FORMAT,
    version: SETTINGS_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    settings,
  };
}

export interface ParsedSettings {
  settings: Partial<ExportableSettings>;
  /** 被忽略的键（未知或类型不对），用于导入后提示 */
  ignored: string[];
}

/**
 * 解析设置文件：白名单 + 类型校验。
 * 兼容两种写法：带 format 标记的完整文件，或直接给一个设置对象（方便手改）。
 */
export function parseSettingsFile(raw: unknown): ParsedSettings {
  const root = raw as { format?: unknown; settings?: unknown } | null;
  if (!root || typeof root !== 'object') throw new Error('设置文件不是对象');
  const isWrapped = typeof root.format === 'string';
  if (isWrapped && root.format !== SETTINGS_FILE_FORMAT) throw new Error('设置文件格式不匹配');
  const source = (isWrapped ? root.settings : root) as Record<string, unknown> | undefined;
  if (!source || typeof source !== 'object') throw new Error('设置文件缺少 settings');

  const settings: Partial<ExportableSettings> = {};
  const ignored: string[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (BOOLEAN_KEYS.includes(key as (typeof BOOLEAN_KEYS)[number])) {
      if (typeof value === 'boolean') {
        (settings as Record<string, unknown>)[key] = value;
      } else {
        ignored.push(key);
      }
      continue;
    }
    if (key in ENUM_KEYS) {
      const allowed = ENUM_KEYS[key as keyof typeof ENUM_KEYS] as readonly string[];
      if (typeof value === 'string' && allowed.includes(value)) {
        (settings as Record<string, unknown>)[key] = value;
      } else {
        ignored.push(key);
      }
      continue;
    }
    if (key === 'unetworkMergeWindow') {
      // 合并时间窗限制在 0.2s~30s：文件可能被手改成离谱的值，夹一下避免面板表现异常
      if (typeof value === 'number' && Number.isFinite(value)) {
        settings.unetworkMergeWindow = Math.min(30000, Math.max(200, Math.round(value)));
      } else {
        ignored.push(key);
      }
      continue;
    }
    ignored.push(key);
  }
  return { settings, ignored };
}

/** 写入：storage 键走 setState，语言单独存（它有自己的 storage key） */
export async function applySettings(settings: Partial<ExportableSettings>): Promise<void> {
  const { locale, ...rest } = settings;
  if (Object.keys(rest).length) {
    await setState(rest as Partial<StoredState>);
  }
  if (locale) {
    await browser.storage.local.set({ [STORAGE_KEY_LOCALE]: locale });
  }
}

export { StorageKey };
