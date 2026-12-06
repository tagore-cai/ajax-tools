import { getState, type StoredState } from './index';
import { readRules, writeRules } from './ruleClient';
import { collectSettings, buildSettingsFile, parseSettingsFile, applySettings } from './settingsFile';
import { listAllEntries, putEntry } from './responseCache';
import { createZip, readZip, type ZipFileInput } from './zip';
import { binaryKeysOf } from '../rules/variant';

/**
 * 备份包：一个 zip 里放 manifest.json + 各类数据文件，导出时按勾选项生成。
 *
 * 目录结构：
 *   manifest.json        清单（format/version/内容项/资源索引）
 *   rules.json           规则数据
 *   settings.json        偏好设置
 *   binaries/<n>.<ext>   规则引用的二进制（binaryKey → IDB blob）
 *   bodies/<n>.json      缓存下来的文本响应体
 *
 * 为什么要带 binaries：规则的 binaryKey 只是 IDB 里的一个指针，只导 rules.json 的话
 * 换台机器恢复出来就是「响应体丢失」的空规则。
 */

export const BACKUP_FORMAT = 'ajax-tools-backup';
export const BACKUP_VERSION = 1;

export interface BackupSelection {
  rules: boolean;
  settings: boolean;
  /** 规则引用的二进制资源 */
  binaries: boolean;
  /** 缓存下来的文本响应体 */
  bodies: boolean;
}

export interface BackupSummary {
  rules: number;
  settings: boolean;
  binaries: number;
  bodies: number;
}

interface BackupAsset {
  kind: 'blob' | 'text';
  key: string;
  hostname: string;
  ruleKey: string;
  mime: string;
  url: string;
  file: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const jsonBytes = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value, null, 2));

/** zip 内文件名只留安全字符（key 里可能有 :: / 空格 / 中文） */
function safeName(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60) || 'asset';
}

/** 生成备份 zip；返回的 summary 用于导出后提示「包含了什么」 */
export async function buildBackup(selection: BackupSelection): Promise<{ blob: Blob; summary: BackupSummary }> {
  const files: ZipFileInput[] = [];
  const assets: BackupAsset[] = [];
  const summary: BackupSummary = { rules: 0, settings: false, binaries: 0, bodies: 0 };

  const rules = selection.rules ? (await getState(['ajaxDataList'])).ajaxDataList ?? [] : [];
  if (selection.rules) {
    summary.rules = rules.reduce((n, g) => n + (g.interfaceList?.length ?? 0), 0);
    files.push({ name: 'rules.json', data: jsonBytes({ format: 'ajax-tools-rules', version: 1, ajaxDataList: rules }) });
  }
  if (selection.settings) {
    files.push({ name: 'settings.json', data: jsonBytes(buildSettingsFile(await collectSettings())) });
    summary.settings = true;
  }

  if ((selection.binaries || selection.bodies) && selection.rules) {
    const referenced = new Set(
      // 必须走 binaryKeysOf：二进制引用挂在**变体**上，只读规则的扁平字段会漏掉全部新数据
      rules.flatMap((g) => (g.interfaceList ?? []).flatMap(binaryKeysOf)),
    );
    const all = await listAllEntries();
    let blobIndex = 0;
    let bodyIndex = 0;
    for (const entry of all) {
      if (entry.type === 'blob') {
        // 只导规则真正引用到的二进制，避免把无关缓存一起塞进包里
        if (!selection.binaries || !referenced.has(entry.key)) continue;
        const blob = (entry as { blob?: Blob }).blob;
        if (!blob) continue;
        const file = `binaries/${blobIndex++}_${safeName(entry.key)}`;
        files.push({ name: file, data: new Uint8Array(await blob.arrayBuffer()) });
        assets.push({ kind: 'blob', key: entry.key, hostname: entry.hostname, ruleKey: entry.ruleKey, mime: entry.mime, url: entry.url, file });
        summary.binaries += 1;
      } else if (entry.type === 'text') {
        if (!selection.bodies) continue;
        const payload = entry as { body?: string; isBase64?: boolean };
        if (typeof payload.body !== 'string') continue;
        const file = `bodies/${bodyIndex++}_${safeName(entry.key)}.json`;
        files.push({
          name: file,
          data: jsonBytes({
            key: entry.key, hostname: entry.hostname, ruleKey: entry.ruleKey,
            mime: entry.mime, url: entry.url, body: payload.body, isBase64: !!payload.isBase64,
          }),
        });
        assets.push({ kind: 'text', key: entry.key, hostname: entry.hostname, ruleKey: entry.ruleKey, mime: entry.mime, url: entry.url, file });
        summary.bodies += 1;
      }
    }
  }

  const manifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    contents: selection,
    assets,
  };
  files.unshift({ name: 'manifest.json', data: jsonBytes(manifest) });
  return { blob: await createZip(files), summary };
}

/**
 * 恢复备份：规则 **覆盖** 当前列表（备份恢复语义），设置按白名单应用，
 * 二进制/文本缓存写回 IDB（已存在则覆盖）。
 */
export async function restoreBackup(blob: Blob): Promise<BackupSummary> {
  const base = await readRules();
  const entries = await readZip(blob);
  const map = new Map(entries.map((e) => [e.name, e.data]));
  const manifestRaw = map.get('manifest.json');
  if (!manifestRaw) throw new Error('备份包缺少 manifest.json');
  const manifest = JSON.parse(decoder.decode(manifestRaw)) as {
    format?: string; version?: number; assets?: BackupAsset[];
  };
  if (manifest.format !== BACKUP_FORMAT) throw new Error('不是 ajax-tools 备份包');

  const summary: BackupSummary = { rules: 0, settings: false, binaries: 0, bodies: 0 };

  const rulesRaw = map.get('rules.json');
  let restoredRules: StoredState['ajaxDataList'] | undefined;
  if (rulesRaw) {
    const parsed = JSON.parse(decoder.decode(rulesRaw)) as { ajaxDataList?: unknown };
    if (Array.isArray(parsed.ajaxDataList)) {
      restoredRules = parsed.ajaxDataList as StoredState['ajaxDataList'];
      summary.rules = (parsed.ajaxDataList as StoredState['ajaxDataList'])
        .reduce((n, g) => n + (g.interfaceList?.length ?? 0), 0);
    }
  }

  const settingsRaw = map.get('settings.json');
  if (settingsRaw) {
    const { settings } = parseSettingsFile(JSON.parse(decoder.decode(settingsRaw)));
    if (Object.keys(settings).length) {
      await applySettings(settings);
      summary.settings = true;
    }
  }

  for (const asset of manifest.assets ?? []) {
    const data = map.get(asset.file);
    if (!data) continue;
    if (asset.kind === 'blob') {
      await putEntry({
        key: asset.key,
        type: 'blob',
        blob: new Blob([data as BlobPart], { type: asset.mime || 'application/octet-stream' }),
        hostname: asset.hostname,
        ruleKey: asset.ruleKey,
        mime: asset.mime,
        url: asset.url,
      });
      summary.binaries += 1;
    } else {
      const parsed = JSON.parse(decoder.decode(data)) as { body?: string; isBase64?: boolean };
      if (typeof parsed.body !== 'string') continue;
      await putEntry({
        key: asset.key,
        type: 'text',
        body: parsed.body,
        isBase64: !!parsed.isBase64,
        hostname: asset.hostname,
        ruleKey: asset.ruleKey,
        mime: asset.mime,
        url: asset.url,
      });
      summary.bodies += 1;
    }
  }
  if (restoredRules) await writeRules(restoredRules, { base, replace: true });
  return summary;
}
