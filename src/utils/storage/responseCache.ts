/**
 * 通用持久化缓存（IndexedDB，基于 idb 轻量封装）。
 *
 * 多类型存储：按 `type` 判别，value 可为文本或 Blob（二进制无需 base64，不膨胀）。
 * 泛型 API：put<T>(type, data) / get<T>(type, key) 返回类型随 type 收窄。
 *
 * 缓存策略：
 * - 只有被侧栏"添加到拦截"注册的规则 body 才写库（persisted=true），刷新不受影响；
 * - key = `${hostname}::${ruleKey}`（文本类）或用户选文件时生成的 binaryKey；
 * - TTL 兜底 30 天未访问自动清理；
 * - 删侧栏规则 → 删对应记录；页面 unload → 只清内存捕获。
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

const DB_NAME = 'ajax-tools-response-cache';
const DB_VERSION = 2;
export const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 支持的缓存类型 → 各自的 value 载荷 */
export interface CachePayloads {
  /** 文本响应体（原文或旧版 base64） */
  text: { body: string; isBase64: boolean };
  /** 二进制文件：直接存 Blob，不膨胀 */
  blob: { blob: Blob };
}

export type CacheType = keyof CachePayloads;

/** 单条记录泛型：type 决定 payload 形状 */
export type CacheEntry<T extends CacheType = CacheType> = {
  /** `${hostname}::${ruleKey}` 或 binaryKey */
  key: string;
  type: T;
  hostname: string;
  ruleKey: string;
  mime: string;
  url: string;
  createdAt: number;
  lastAccessed: number;
  persisted: boolean;
} & CachePayloads[T];

/** 写入时由调用方提供的字段（时间戳/persisted 由本模块生成） */
export type CacheEntryInput<T extends CacheType> = Omit<
  CacheEntry<T>,
  'createdAt' | 'lastAccessed' | 'persisted'
>;

/** 兼容旧代码的类型别名（文本响应体） */
export type CachedBody = CacheEntry<'text'>;

interface CacheDB extends DBSchema {
  entries: {
    key: string;
    value: CacheEntry;
    indexes: {
      hostname: string;
      ruleKey: string;
      type: string;
      lastAccessed: number;
    };
  };
  /** v1 旧 store，仅保留供已有数据；新逻辑不再写入 */
  bodies: {
    key: string;
    value: {
      key: string; hostname: string; ruleKey: string; body: string;
      isBase64: boolean; mime: string; url: string;
      createdAt: number; lastAccessed: number; persisted: boolean;
    };
    indexes: { hostname: string; ruleKey: string; lastAccessed: number };
  };
}

let dbPromise: Promise<IDBPDatabase<CacheDB>> | null = null;
function getDb(): Promise<IDBPDatabase<CacheDB>> {
  if (!dbPromise) {
    dbPromise = openDB<CacheDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('bodies')) {
          const b = db.createObjectStore('bodies', { keyPath: 'key' });
          b.createIndex('hostname', 'hostname');
          b.createIndex('ruleKey', 'ruleKey');
          b.createIndex('lastAccessed', 'lastAccessed');
        }
        if (!db.objectStoreNames.contains('entries')) {
          const e = db.createObjectStore('entries', { keyPath: 'key' });
          e.createIndex('hostname', 'hostname');
          e.createIndex('ruleKey', 'ruleKey');
          e.createIndex('type', 'type');
          e.createIndex('lastAccessed', 'lastAccessed');
        }
      },
    });
  }
  return dbPromise;
}

export function cacheKey(hostname: string, ruleKey: string): string {
  return `${hostname}::${ruleKey}`;
}

/** 泛型写入：返回类型随 type 收窄，编译期保证 payload 形状正确 */
export async function putEntry<T extends CacheType>(data: CacheEntryInput<T>): Promise<void> {
  const db = await getDb();
  const now = Date.now();
  const existing = await db.get('entries', data.key);
  await db.put('entries', {
    ...data,
    createdAt: existing?.createdAt ?? now,
    lastAccessed: now,
    persisted: true,
  } as unknown as CacheEntry);
}

/** 泛型读取：get<'blob'>(key) 返回 Blob 记录；get<'text'>(key) 返回文本记录 */
export async function getEntry<T extends CacheType>(type: T, key: string): Promise<CacheEntry<T> | null> {
  const db = await getDb();
  const record = await db.get('entries', key);
  if (!record || record.type !== type) return null;
  if (!record.persisted && Date.now() - record.lastAccessed > CACHE_TTL_MS) {
    await db.delete('entries', key);
    return null;
  }
  await db.put('entries', { ...record, lastAccessed: Date.now() } as unknown as CacheEntry);
  return record as unknown as CacheEntry<T>;
}

/** 列出全部记录：备份导出需要把规则依赖的二进制/文本一起打包 */
export async function listAllEntries(): Promise<CacheEntry[]> {
  const db = await getDb();
  return (await db.getAll('entries')) as CacheEntry[];
}

/** 列出某域名的所有记录（可按 type 过滤） */
export async function listByHost<T extends CacheType>(hostname: string, type?: T): Promise<CacheEntry<T>[]> {
  const db = await getDb();
  const all = await db.getAllFromIndex('entries', 'hostname', hostname);
  return (type ? all.filter((e) => e.type === type) : all) as unknown as CacheEntry<T>[];
}

/** 删除单条 */
export async function removeEntry(key: string): Promise<void> {
  const db = await getDb();
  await db.delete('entries', key);
}

/** 按规则 key 删除（新旧 store 都清）；保留仍被其他规则引用的共享资源 */
export async function removeByRuleKey(ruleKey: string, retainedKeys: ReadonlySet<string> = new Set()): Promise<number> {
  const db = await getDb();
  let n = 0;
  const tx = db.transaction(['entries', 'bodies'], 'readwrite');
  for (const store of ['entries', 'bodies'] as const) {
    const keys = await tx.objectStore(store).index('ruleKey').getAllKeys(ruleKey);
    const removable = keys.filter((key) => !retainedKeys.has(String(key)));
    await Promise.all(removable.map((key) => tx.objectStore(store).delete(key)));
    n += removable.length;
  }
  await tx.done;
  return n;
}

/** 按域名整批删除 */
export async function removeByHost(hostname: string): Promise<number> {
  const db = await getDb();
  let n = 0;
  const tx = db.transaction(['entries', 'bodies'], 'readwrite');
  for (const store of ['entries', 'bodies'] as const) {
    const keys = await tx.objectStore(store).index('hostname').getAllKeys(hostname);
    await Promise.all(keys.map((k) => tx.objectStore(store).delete(k)));
    n += keys.length;
  }
  await tx.done;
  return n;
}

/** 清理超过 TTL 的记录（background 启动时调用） */
export async function pruneExpired(): Promise<number> {
  const db = await getDb();
  const cutoff = Date.now() - CACHE_TTL_MS;
  let n = 0;
  const tx = db.transaction(['entries', 'bodies'], 'readwrite');
  for (const store of ['entries', 'bodies'] as const) {
    const keys = await tx.objectStore(store).index('lastAccessed').getAllKeys(IDBKeyRange.upperBound(cutoff));
    for (const key of keys) {
      const entry = await tx.objectStore(store).get(key);
      if (entry?.persisted) continue;
      await tx.objectStore(store).delete(key);
      n += 1;
    }
  }
  await tx.done;
  return n;
}

/* ---------------- 兼容旧 API（文本响应体），供现有调用方平滑过渡 ---------------- */

/** @deprecated 用 putEntry<'text'> */
export async function persistBody(
  data: Omit<CachedBody, 'type' | 'createdAt' | 'lastAccessed' | 'persisted'>,
): Promise<void> {
  return putEntry<'text'>({ ...data, type: 'text' });
}

/** @deprecated 用 getEntry<'text'> */
export async function getBody(key: string): Promise<CachedBody | null> {
  return getEntry<'text'>('text', key);
}

/** @deprecated 用 listByHost */
export async function listBodies(hostname: string): Promise<CachedBody[]> {
  return listByHost<'text'>(hostname, 'text');
}

/** @deprecated 用 removeEntry */
export async function removeBody(key: string): Promise<void> {
  return removeEntry(key);
}
