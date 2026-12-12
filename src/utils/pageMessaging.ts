import type { PageScriptMessage, PageSyncKey } from '../types';
import { browser } from 'wxt/browser';
import { PAGE_SYNC_KEYS, StorageKey, normalizeAjaxDataList, type StoredState } from './storage/index';

const captureRevisions = new WeakMap<Window, number>();

export function postCaptureControl(on: boolean, target: Window = window): void {
  captureRevisions.set(target, (captureRevisions.get(target) ?? 0) + 1);
  postToPageScript('ajaxToolsCaptureOn', on, target);
}

/** 发往页面 MAIN world 脚本（pageScript）的状态同步消息 */
export function postToPageScript(key: PageSyncKey, value: unknown, target: Window = window): void {
  const message: PageScriptMessage = { type: 'ajaxTools', to: 'pageScript', key, value };
  target.postMessage(message, '*');
}

/** 把关键拦截状态广播给页面脚本（键列表来自 PAGE_SYNC_KEYS，不在这里重复） */
export function broadcastPageState(
  state: Pick<StoredState, (typeof PAGE_SYNC_KEYS)[number]>,
  target: Window = window,
): void {
  for (const key of PAGE_SYNC_KEYS) postToPageScript(key, state[key], target);
}

/**
 * 从 storage 读取拦截状态并广播给指定 window。
 * 顶层页面与动态 iframe 注入后都调用它，避免两处重复读取 + 默认值逻辑。
 */
export async function broadcastPageStateFromStorage(target: Window = window): Promise<void> {
  const revision = (captureRevisions.get(target) ?? 0) + 1;
  captureRevisions.set(target, revision);
  const result = (await browser.storage.local.get([
    StorageKey.ajaxDataList,
    StorageKey.ajaxToolsSwitchOn,
    StorageKey.ajaxToolsSwitchOnNot200,
  ])) as Partial<StoredState>;
  broadcastPageState(
    {
      // 统一归一化：storage 里可能残留旧版本写坏的 {"0":...} / collapseActiveKeys:{}
      ajaxDataList: normalizeAjaxDataList(result.ajaxDataList),
      ajaxToolsSwitchOn: result.ajaxToolsSwitchOn ?? true,
      ajaxToolsSwitchOnNot200: result.ajaxToolsSwitchOnNot200 ?? true,
    },
    target,
  );
  const reply = (await browser.runtime.sendMessage({ type: 'ajaxTools_capture_query' })) as
    { on?: boolean } | undefined;
  if (captureRevisions.get(target) === revision) {
    postToPageScript('ajaxToolsCaptureOn', reply?.on === true, target);
  }
}
