/**
 * 规则持久化：防抖合并写入、冲突保护、外部变更同步与卸载前落盘。
 *
 * 这个 composable 只处理「列表 → storage」这一件事；具体改哪个字段由调用方负责。
 * 本地写入计数从排队一直持续到落盘，期间忽略 storage.onChanged，避免输入框失焦 / 下标失效。
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';
import type { AjaxDataListObject } from '../../../types';
import { readRules, writeRules, cachedRuleSnapshot, RuleConflictError } from '../../../utils/storage/ruleClient';
import { applyRulePatches, cloneRules, diffRules, type RuleSnapshot } from '../../../utils/storage/ruleMutations';
import { stampDraftIdentities } from '../../../utils/storage/draftIdentity';
import { t } from '../../../utils/i18n';

const PERSIST_DEBOUNCE_MS = 250;

export function useRulePersistence(list: Ref<AjaxDataListObject[]>) {
  const ruleSaveError = ref('');
  let localPersistCount = 0;
  let viewBase: RuleSnapshot = { list: [], revision: 0 };
  let writeInFlight = false;
  let persistTimer: number | undefined;
  let persistSettle: ((write: Promise<void>) => void) | null = null;
  let persistPromise: Promise<void> | null = null;

  /** 本页是否正在本地写入：外部同步在此期间必须让路 */
  function isLocalWrite(): boolean {
    return localPersistCount > 0;
  }

  /** 首次加载：优先用本页已有的快照，避免打开面板就把远端 revision 当成自己的基线 */
  function setBaseFromCached(fallbackList: AjaxDataListObject[]): void {
    viewBase = cachedRuleSnapshot() ?? { list: cloneRules(fallbackList), revision: 0 };
  }

  /** 外部 storage 变化：只替换内容，保持数组引用不变，避免正在编辑的输入框被重建 */
  function adoptExternal(incoming: AjaxDataListObject[], revision?: number): void {
    viewBase = { list: cloneRules(incoming), revision: revision ?? viewBase.revision };
    list.value.splice(0, list.value.length, ...incoming);
  }

  /** 用一份完整快照替换草稿（保存重试 / 丢弃重载 / 外部 updatePage 消息） */
  function replaceDraft(snapshot: RuleSnapshot): void {
    viewBase = cloneRules(snapshot);
    list.value = cloneRules(snapshot.list);
  }

  async function retryRuleSave(): Promise<void> {
    try {
      const latest = await readRules();
      const desired = cloneRules(list.value);
      const merged = applyRulePatches(latest.list, diffRules(viewBase.list, desired));
      if (!merged) {
        ruleSaveError.value = t('ruleSaveManualConflict');
        return;
      }
      viewBase = latest;
      list.value = merged;
      ruleSaveError.value = '';
      await persist();
    } catch {
      ruleSaveError.value = t('ruleSaveFailed');
    }
  }

  async function reloadRuleDraft(): Promise<void> {
    if (!window.confirm(t('ruleSaveDiscardConfirm'))) return;
    try {
      replaceDraft(await readRules());
      ruleSaveError.value = '';
    } catch {
      ruleSaveError.value = t('ruleSaveFailed');
    }
  }

  function persist(): Promise<void> {
    if (ruleSaveError.value) return Promise.resolve();
    if (persistPromise) return persistPromise;
    // Explicit editors sometimes await persist() before their own atomic write.
    // Avoid creating a redundant storage mutation when this view has no pending draft.
    if (diffRules(viewBase.list, list.value).length === 0) return Promise.resolve();
    localPersistCount += 1;
    persistPromise = new Promise<void>((resolve, reject) => {
      persistSettle = (write) => write.then(resolve, reject);
    });
    persistTimer = window.setTimeout(flushPersist, PERSIST_DEBOUNCE_MS);
    return persistPromise;
  }

  /** 立刻落盘（到点 / 页面隐藏 / 卸载前）。没有待写入时是空操作。 */
  function flushPersist(): void {
    if (!persistPromise || writeInFlight) return;
    if (persistTimer !== undefined) {
      window.clearTimeout(persistTimer);
      persistTimer = undefined;
    }
    const settle = persistSettle;
    persistSettle = null;
    persistPromise = null;
    stampDraftIdentities(list.value);
    const sent = cloneRules(list.value);
    writeInFlight = true;
    const write = writeRules(sent, { base: viewBase })
      .then((snapshot) => {
        const pending = diffRules(sent, cloneRules(list.value));
        const merged = applyRulePatches(snapshot.list, pending);
        viewBase = cloneRules(snapshot);
        if (!merged) {
          ruleSaveError.value = t('ruleSaveManualConflict');
          return;
        }
        if (JSON.stringify(merged) !== JSON.stringify(list.value)) {
          list.value = merged;
        }
      })
      .catch((error: unknown) => {
        if (error instanceof RuleConflictError) {
          console.warn(
            '[rule-mutation-conflict] ' +
              JSON.stringify({ conflicts: error.conflicts, base: viewBase.revision, remote: error.snapshot.revision }),
          );
        }
        ruleSaveError.value = t(error instanceof RuleConflictError ? 'ruleSaveManualConflict' : 'ruleSaveFailed');
      })
      .finally(() => {
        localPersistCount = Math.max(0, localPersistCount - 1);
        writeInFlight = false;
        if (persistPromise) {
          if (ruleSaveError.value) {
            const finish = persistSettle;
            persistSettle = null;
            persistPromise = null;
            localPersistCount = Math.max(0, localPersistCount - 1);
            finish?.(Promise.resolve());
          } else {
            flushPersist();
          }
        }
      });
    // 没有等待者也要把失败咽掉，否则是一条 unhandled rejection
    if (settle) {
      settle(write);
    } else {
      void write.catch(() => {
        /* storage 自己会上报 */
      });
    }
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === 'hidden') {
      flushPersist();
    }
  }

  onMounted(() => {
    // 防抖窗口里的编辑必须先落盘再走人，否则表现是「刚打的字没保存」。
    // 两个事件都要挂：侧栏收起 / 切后台走 visibilitychange，
    // 标签页或 iframe 被直接销毁时只有 pagehide 会触发（beforeunload 在 iframe 里并不可靠）。
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flushPersist);
  });
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', flushPersist);
    flushPersist();
  });

  return {
    ruleSaveError,
    isLocalWrite,
    setBaseFromCached,
    adoptExternal,
    replaceDraft,
    persist,
    flushPersist,
    retryRuleSave,
    reloadRuleDraft,
  };
}
