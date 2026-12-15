import { browser } from 'wxt/browser';
import type { AjaxDataListObject, LaneView, PageSyncKey } from '../../types';
import { readRules, writeRules } from './ruleClient';

/**
 * 统一的本地存储读写层。
 * 迁移前，读写散落在各个 React 组件与脚本中（chrome.storage.local.get/set 回调地狱）。
 * 这里收敛为 Promise 化的 typed helper，并集中管理默认值（存储同步设计师规范）。
 */
export const StorageKey = {
  ajaxDataList: 'ajaxDataList',
  ajaxToolsSwitchOn: 'ajaxToolsSwitchOn',
  ajaxToolsSwitchOnNot200: 'ajaxToolsSwitchOnNot200',
  ajaxToolsSkin: 'ajaxToolsSkin',
  ajaxToolsTopLevelOnly: 'ajaxToolsTopLevelOnly',
  /** U-Network 录制开关：同时控制 devtools.network 与 pageScript 的 SSE/WS 捕获 */
  ajaxToolsCaptureOn: 'ajaxToolsCaptureOn',
  /** U-Network 网络元数据来源：auto=devtools>webRequest>捕获；capture=只靠页面注入（关掉 webRequest 观察） */
  unetworkMetaSource: 'unetworkMetaSource',
  /** U-Network 多源合并时间窗（ms）：同 URL 同方法的记录在这个窗口内视为同一次请求 */
  unetworkMergeWindow: 'unetworkMergeWindow',
  /** 主面板「显示未匹配分组」开关 */
  ajaxToolsShowUnmatchedGroups: 'ajaxToolsShowUnmatchedGroups',
  /**
   * 全局阶段视图（纯 UI）：侧栏聚焦请求改写 / 响应处理 / 两者都看。
   * 不进 PAGE_SYNC_KEYS：只影响面板展示，不注入页面、不改引擎执行。
   */
  ajaxToolsLaneView: 'ajaxToolsLaneView',
  /** content script 写入的当前页面 URL：组规则 / 未匹配分组按它判定 */
  ajaxToolsPageUrl: 'ajaxToolsPageUrl',
  iframeVisible: 'iframeVisible',
  ajaxToolsPipBtnNewHideFlag: 'ajaxToolsPipBtnNewHideFlag',
  ajaxToolsCodeNetBtnNewHideFlag: 'ajaxToolsCodeNetBtnNewHideFlag',
} as const;

export interface StoredState {
  ajaxDataList: AjaxDataListObject[];
  ajaxToolsSwitchOn: boolean;
  ajaxToolsSwitchOnNot200: boolean;
  ajaxToolsSkin: 'light' | 'dark';
  ajaxToolsTopLevelOnly: boolean;
  ajaxToolsCaptureOn: boolean;
  iframeVisible: boolean;
  unetworkMetaSource: 'auto' | 'capture';
  unetworkMergeWindow: number;
  ajaxToolsShowUnmatchedGroups: boolean;
  ajaxToolsLaneView: LaneView;
  ajaxToolsPageUrl: string;
}

/**
 * 需要实时同步到页面 MAIN world 的键（唯一来源）。
 * broadcastPageState 与 content 的 storage.onChanged 都遍历它，避免三处各写一遍字符串。
 */
export const PAGE_SYNC_KEYS = [
  StorageKey.ajaxDataList,
  StorageKey.ajaxToolsSwitchOn,
  StorageKey.ajaxToolsSwitchOnNot200,
] as const satisfies readonly PageSyncKey[];

export const DEFAULTS: StoredState = {
  ajaxDataList: [],
  ajaxToolsSwitchOn: true,
  ajaxToolsSwitchOnNot200: true,
  ajaxToolsSkin: 'light',
  ajaxToolsTopLevelOnly: true,
  ajaxToolsCaptureOn: false,
  // 面板容器在页面上默认是收起的（content 侧 setContainerTransform(container, false)），
  // 这里的默认值必须与之一致，语义统一为「容器当前是否可见」
  iframeVisible: false,
  unetworkMetaSource: 'auto',
  unetworkMergeWindow: 1500,
  ajaxToolsShowUnmatchedGroups: false,
  ajaxToolsLaneView: 'both',
  ajaxToolsPageUrl: '',
};

/**
 * 一次性迁移：把 storage 里被旧版本写坏的 ajaxDataList 还原为标准结构并写回。
 * 不仅处理顶层 {"0":...}，也处理嵌套数组字段被写成 {} 的情况（如 collapseActiveKeys）。
 * 在 background 启动时调用，不依赖任何页面是否已打开/刷新。
 */
export async function migrateLegacyStorage(): Promise<void> {
  await readRules();
}

/**
 * 统一的规则列表归一化入口：任何来源（storage / runtime 消息 / storage.onChanged）的规则数据
 * 都必须经过这里，保证顶层是数组、每个 group 的 collapseActiveKeys / interfaceList 也是数组。
 * 旧版本把 Vue Proxy 写进 storage 后，空数组会变成 {}、非空数组会变成 {"0":...}。
 */
export function normalizeAjaxDataList(value: unknown): AjaxDataListObject[] {
  const list = reviveArray(value) as AjaxDataListObject[];
  return list.map((g) => ({
    ...g,
    collapseActiveKeys: Array.isArray(g?.collapseActiveKeys) ? g.collapseActiveKeys : [],
    interfaceList: Array.isArray(g?.interfaceList) ? g.interfaceList : [],
  }));
}

/**
 * 把被错误序列化成 {"0":a,"1":b} 的对象还原成数组（递归处理嵌套）。
 * 正常数组原样返回；非"纯数字 key 对象"返回空数组。
 */
function reviveArray(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    // 数组内部元素也可能是被序列化的对象，递归还原其数组字段
    // 注意：不能用 map(reviveValue)，否则下标会被当成 fieldKey 参数传入
    return value.map((v) => reviveValue(v));
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as object);
    if (keys.length && keys.every((k) => /^\d+$/.test(k))) {
      return keys.sort((a, b) => Number(a) - Number(b)).map((k) => reviveValue((value as Record<string, unknown>)[k]));
    }
  }
  return [];
}

/** 数据模型里已知为数组的字段名：这些字段即使值是 {}（空对象）也要还原成 [] */
const KNOWN_ARRAY_FIELDS = new Set(['collapseActiveKeys', 'interfaceList']);

/** 递归还原对象里的数组字段（collapseActiveKeys / interfaceList 等） */
function reviveValue(value: unknown, fieldKey?: string): unknown {
  if (Array.isArray(value)) return value.map((v) => reviveValue(v));
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    // 已知数组字段：{} 或 {"0":...} 都还原成数组（空对象 keys.length=0 也要还原）
    if (fieldKey && KNOWN_ARRAY_FIELDS.has(fieldKey)) return reviveArray(obj);
    // 纯数字 key 对象 → 数组
    if (keys.length && keys.every((k) => /^\d+$/.test(k))) return reviveArray(obj);
    // 普通对象 → 逐字段递归，把当前 key 传下去以便识别已知数组字段
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = reviveValue(v, k);
    return out;
  }
  return value;
}

/** 读取全部设置（带默认值），替代原来的回调式 get */
export async function getState(keys?: (keyof StoredState)[]): Promise<StoredState> {
  const wanted = keys ?? (Object.keys(DEFAULTS) as (keyof StoredState)[]);
  // 传数组而非空格拼接字符串：Chrome storage.get 官方签名接受 key 数组，兼容性最好
  const result = (await browser.storage.local.get(wanted)) as Partial<StoredState>;
  if (wanted.includes('ajaxDataList')) {
    result.ajaxDataList = (await readRules()).list;
  }
  const state = { ...DEFAULTS } as StoredState;
  for (const key of wanted) {
    const v = result[key];
    if (v !== undefined) {
      // ajaxDataList 必须是数组：旧版本把 Vue Proxy 写成了 {"0":...} 对象，
      // 且嵌套数组字段写成 {}，这里统一归一化（顶层 + collapseActiveKeys/interfaceList）
      if (key === 'ajaxDataList') {
        state.ajaxDataList = normalizeAjaxDataList(v);
      } else {
        (state as unknown as Record<string, unknown>)[key] = v;
      }
    }
  }
  return state;
}

/**
 * 写入部分设置。
 * 关键：先 JSON 序列化再写 —— Vue 的 ref/reactive 是 Proxy，直接传给 storage.local.set
 * 会被结构化克隆成普通对象（数组变 {0:...}），导致 ajaxDataList.flatMap 崩溃 / 规则全丢。
 */
export async function setState(patch: Partial<StoredState>): Promise<void> {
  const plain = JSON.parse(JSON.stringify(patch)) as Partial<StoredState>;
  if (plain.ajaxDataList) {
    await writeRules(plain.ajaxDataList);
    delete plain.ajaxDataList;
  }
  if (Object.keys(plain).length) {
    await browser.storage.local.set(plain);
  }
}
