/**
 * storage.session 兼容层。
 *
 * 背景：chrome.storage.session 是 Chrome 102 才引入的 API（Firefox 115+），
 * 但本扩展 manifest 声明 minimum_chrome_version = 97。在 101 上
 * browser.storage.session 为 undefined，直接调用会抛
 * "Cannot read properties of undefined"，导致消息端口提前关闭
 * （unetwork 面板报 "The message port closed before a response was received"、
 * 添加失败、侧栏打不开）。
 *
 * 策略：
 * - 原生支持 session 时：原样透传，行为与之前完全一致（含浏览器重启清空语义）。
 * - 不支持时（Chrome 101 / 老 Firefox）：回退到 storage.local，键名加
 *   SESSION_PREFIX 前缀做命名空间隔离，避免与业务键冲突。
 * - 不做主动清理：两类数据自带失效机制——面板上下文靠 tabs.onRemoved 删除 +
 *   origin 校验，失败记录有 30 分钟 TTL + 100 条封顶，落盘也不会累积。主动清理
 *   反而会重置侧栏的展开/迷你/宽度状态（那些本设计为跨面板重开保持）。
 *
 * 毒数据防护：即使某个上下文拿到的是回退实现，也不会污染原生 session。
 */
import { browser } from 'wxt/browser';

const SESSION_PREFIX = 'ajaxToolsSession:';

/** 原生 session 存储区（Chrome 102+ / Firefox 115+），不支持时为 undefined。 */
const nativeSession = browser.storage.session as
  | {
      get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
      clear(): Promise<void>;
    }
  | undefined;

export const hasNativeSession = !!nativeSession && typeof nativeSession.get === 'function';

export interface SessionChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export type SessionChanges = Record<string, SessionChange>;
type ChangeCallback = (changes: SessionChanges) => void;

function prefixed(key: string): string {
  return key.startsWith(SESSION_PREFIX) ? key : `${SESSION_PREFIX}${key}`;
}

function unprefixed(key: string): string {
  return key.startsWith(SESSION_PREFIX) ? key.slice(SESSION_PREFIX.length) : key;
}

/** 从 storage.local 的全量结果里挑出属于 session 命名空间的键，并去掉前缀。 */
function pickSessionKeys(items: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(items)) {
    if (key.startsWith(SESSION_PREFIX)) result[unprefixed(key)] = value;
  }
  return result;
}

/**
 * get：与 chrome.storage.session.get 同签名。
 * 回退实现会把前缀键还原成原始键名返回，调用方无感知。
 */
export async function sessionGet(keys?: string | string[] | null): Promise<Record<string, unknown>> {
  if (hasNativeSession && nativeSession) return nativeSession.get(keys as never);
  const wanted = keys == null ? null : Array.isArray(keys) ? keys.map(prefixed) : prefixed(keys);
  // get(null) 时取全量后只挑 session 命名空间，不把业务键暴露给调用方
  const items = await browser.storage.local.get(wanted ?? undefined);
  return pickSessionKeys(items);
}

export async function sessionSet(items: Record<string, unknown>): Promise<void> {
  if (hasNativeSession && nativeSession) return nativeSession.set(items);
  const wrapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(items)) wrapped[prefixed(key)] = value;
  await browser.storage.local.set(wrapped);
}

export async function sessionRemove(keys: string | string[]): Promise<void> {
  if (hasNativeSession && nativeSession) return nativeSession.remove(keys);
  const list = Array.isArray(keys) ? keys.map(prefixed) : prefixed(keys);
  await browser.storage.local.remove(list);
}

/**
 * onChanged 订阅：原生用 storage.session.onChanged；回退时复用 storage.onChanged，
 * 只转发 session 命名空间的变更，并把键名前缀去掉，保持回调参数一致。
 */
export function onSessionChanged(callback: ChangeCallback): () => void {
  if (hasNativeSession && nativeSession && 'onChanged' in nativeSession) {
    const area = nativeSession as typeof nativeSession & { onChanged: {
      addListener(cb: ChangeCallback): void;
      removeListener(cb: ChangeCallback): void;
    } };
    area.onChanged.addListener(callback);
    return () => area.onChanged.removeListener(callback);
  }
  const handler = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, namespace: string): void => {
    if (namespace !== 'local') return;
    const forwarded: SessionChanges = {};
    for (const [key, change] of Object.entries(changes)) {
      if (!key.startsWith(SESSION_PREFIX)) continue;
      forwarded[unprefixed(key)] = { oldValue: change.oldValue, newValue: change.newValue };
    }
    if (Object.keys(forwarded).length) callback(forwarded);
  };
  browser.storage.onChanged.addListener(handler);
  return () => browser.storage.onChanged.removeListener(handler);
}
