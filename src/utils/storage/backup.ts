import { getState, type StoredState } from './index';
import { readRules, writeRules } from './ruleClient';
import { collectSettings, buildSettingsFile, parseSettingsFile, applySettings } from './settingsFile';
import { listAllEntries, putEntry, removeEntry, type CacheEntry, type CacheEntryInput } from './responseCache';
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
  if (manifest.version !== BACKUP_VERSION) throw new Error('备份包版本不受支持');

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
  let restoredSettings: ReturnType<typeof parseSettingsFile>['settings'] | undefined;
  if (settingsRaw) {
    restoredSettings = parseSettingsFile(JSON.parse(decoder.decode(settingsRaw))).settings;
    summary.settings = Object.keys(restoredSettings).length > 0;
  }

  const assets = manifest.assets ?? [];
  const assetFiles = new Set<string>();
  const assetKeys = new Set<string>();
  const preparedAssets: Array<{ asset: BackupAsset; input: CacheEntryInput<'blob'> | CacheEntryInput<'text'> }> = [];
  for (const asset of assets) {
    if (!asset || !['blob', 'text'].includes(asset.kind) || !asset.key || !asset.file
      || !asset.hostname || !asset.ruleKey || !asset.file.startsWith(asset.kind === 'blob' ? 'binaries/' : 'bodies/')
      || asset.file.split(/[\\/]/).includes('..') || assetFiles.has(asset.file) || assetKeys.has(asset.key)) {
      throw new Error('备份清单包含无效资源');
    }
    assetFiles.add(asset.file);
    assetKeys.add(asset.key);
    const data = map.get(asset.file);
    if (!data) throw new Error(`备份资源缺失：${asset.file}`);
    if (asset.kind === 'blob') {
      preparedAssets.push({ asset, input: {
        key: asset.key,
        type: 'blob',
        blob: new Blob([data as BlobPart], { type: asset.mime || 'application/octet-stream' }),
        hostname: asset.hostname,
        ruleKey: asset.ruleKey,
        mime: asset.mime,
        url: asset.url,
      } });
      summary.binaries += 1;
    } else {
      const parsed = JSON.parse(decoder.decode(data)) as { body?: string; isBase64?: boolean };
      if (typeof parsed.body !== 'string') throw new Error(`备份文本资源无效：${asset.file}`);
      preparedAssets.push({ asset, input: {
        key: asset.key,
        type: 'text',
        body: parsed.body,
        isBase64: !!parsed.isBase64,
        hostname: asset.hostname,
        ruleKey: asset.ruleKey,
        mime: asset.mime,
        url: asset.url,
      } });
      summary.bodies += 1;
    }
  }

  // 先完整解析/校验包，再触碰持久化数据。规则 revision 冲突会在资源和设置写入前失败。
  const allPreviousEntries = new Map((await listAllEntries()).map((entry) => [entry.key, entry]));
  const previousEntries = new Map<string, CacheEntry | null>();
  for (const { asset } of preparedAssets) previousEntries.set(asset.key, allPreviousEntries.get(asset.key) ?? null);
  const providedBlobKeys = new Set(preparedAssets.filter(({ input }) => input.type === 'blob').map(({ asset }) => asset.key));
  const existingBlobKeys = new Set([...allPreviousEntries].filter(([, entry]) => entry.type === 'blob').map(([key]) => key));
  const missingKeys: string[] = [];
  const collectBinaryKeys = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(collectBinaryKeys); return; }
    if (!value || typeof value !== 'object') return;
    for (const [field, item] of Object.entries(value)) {
      if (field === 'binaryKey' && typeof item === 'string' && item.length > 0 && !providedBlobKeys.has(item) && !existingBlobKeys.has(item)) missingKeys.push(item);
      else collectBinaryKeys(item);
    }
  };
  if (restoredRules) collectBinaryKeys(restoredRules);
  if (missingKeys.length) throw new Error(`备份缺少规则引用的资源：${[...new Set(missingKeys)].join(', ')}`);
  const previousSettings = restoredSettings ? await collectSettings() : undefined;
  let committedRules: Awaited<ReturnType<typeof writeRules>> | undefined;
  const writtenKeys: string[] = [];
  let settingsAttempted = false;
  try {
    // 必须先落资源：后台会拒绝引用不存在二进制的规则写入。
    // 写入前已快照同 key 旧资源，任一后续步骤失败都会整体回滚。
    for (const { input, asset } of preparedAssets) {
      writtenKeys.push(asset.key);
      if (input.type === 'blob') await putEntry(input);
      else await putEntry(input);
    }
    if (restoredSettings) {
      settingsAttempted = true;
      await applySettings(restoredSettings);
    }
    if (restoredRules) committedRules = await writeRules(restoredRules, { base, replace: true });
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const key of writtenKeys.reverse()) {
      try {
        const previous = previousEntries.get(key);
        if (previous) {
          const { createdAt: _createdAt, lastAccessed: _lastAccessed, persisted: _persisted, ...entry } = previous;
          if (entry.type === 'blob') await putEntry(entry);
          else await putEntry(entry);
        } else await removeEntry(key);
      } catch (rollbackError) { rollbackErrors.push(rollbackError); }
    }
    if (previousSettings && settingsAttempted) {
      try { await applySettings(previousSettings); } catch (rollbackError) { rollbackErrors.push(rollbackError); }
    }
    if (committedRules) {
      try { await writeRules(base.list, { base: committedRules, replace: true }); } catch (rollbackError) { rollbackErrors.push(rollbackError); }
    }
    if (rollbackErrors.length) {
      throw new Error(`备份恢复失败，且有 ${rollbackErrors.length} 项回滚未完成：${error instanceof Error ? error.message : String(error)}`);
    }
    throw error;
  }
  return summary;
}
