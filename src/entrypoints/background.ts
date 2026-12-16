import type { RuleFailure } from '../types';
import { StorageKey, normalizeAjaxDataList } from '../utils/storage';
import {
  applyInverseRulePatches,
  conflictingRulePatchPaths,
  createRuleMutationQueue,
  ruleHistoryPatches,
  RULE_PROTOCOL_VERSION,
  type RuleMutation,
} from '../utils/storage/ruleMutations';
import { binaryKeysOf } from '@ajax-tools/rule-engine';
import { dropLegacyRules } from '@ajax-tools/rule-engine';
import { clearRuleFailures, mergeRuleFailures } from '../utils/rules/ruleFailures';
import {
  finishRuleOperation,
  getRuleOperation,
  getEntry,
  invalidateRuleOperations,
  listRuleOperations,
  markRuleOperationUndone,
  prepareRuleOperation,
  releaseExpiredRuleResources,
  removeEntry,
  removeByRuleKey,
  pinnedRuleResourceKeys,
} from '../utils/storage/responseCache';
import { setupCaptureBus } from '../utils/capture/bus';
import { setupNetObserver } from '../utils/capture/netObserver';
import { bytesToBase64 } from '@ajax-tools/interceptor-core';
import { nextIframeVisible } from '../utils/ui/sidePanel';
import { sessionGet, sessionSet } from '../utils/storage/sessionStorage';
import { debugLog, debugError, describeError } from '../utils/debug';
import { withReply } from '../utils/messageReply';

const PANEL_CONTEXT_KEY = 'ajaxToolsPanelContext';
const DNR_REVISION_KEY = 'ajaxToolsDnrRevision';
/** true = 有待展示的一次性提示（旧结构规则已被忽略）；'seen' = 已提示过 */
const LEGACY_NOTICE_KEY = 'ajaxToolsLegacyNotice';
interface PanelContext {
  tabId: number;
  origin: string;
  visible: boolean;
  pageUrl: string;
  /** 迷你态与面板几何：只属于当前标签页，刷新恢复，新标签页不继承 */
  mini?: boolean;
  width?: number;
  miniX?: number;
  miniY?: number;
}
let panelContextQueue: Promise<unknown> = Promise.resolve();
let dnrQueue: Promise<unknown> = Promise.resolve();

function serializeDnr<Value>(action: () => Promise<Value>): Promise<Value> {
  const result = dnrQueue.then(action);
  dnrQueue = result.catch(() => undefined);
  return result;
}

function serializePanelContext<Value>(action: () => Promise<Value>): Promise<Value> {
  const result = panelContextQueue.then(action);
  panelContextQueue = result.catch(() => undefined);
  return result;
}

async function readPanelContexts(): Promise<Record<string, PanelContext>> {
  const stored = await sessionGet(PANEL_CONTEXT_KEY);
  return stored[PANEL_CONTEXT_KEY] && typeof stored[PANEL_CONTEXT_KEY] === 'object'
    ? (stored[PANEL_CONTEXT_KEY] as Record<string, PanelContext>)
    : {};
}

async function panelContext(tabId: number, origin?: string): Promise<PanelContext> {
  const contexts = await readPanelContexts();
  const current = contexts[String(tabId)];
  if (!current || (origin && current.origin !== origin)) {
    return { tabId, origin: origin ?? current?.origin ?? '', visible: false, pageUrl: '', mini: false };
  }
  return current;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function setSwitchIcon(on: boolean): void {
  const prefix = on ? 'tools' : 'tools-off';
  const icon = {
    16: `icons/${prefix}16.png`,
    24: `icons/${prefix}24.png`,
    32: `icons/${prefix}32.png`,
  };
  browser.action.setBadgeText({ text: '' });
  browser.action.setIcon({ path: icon });
  browser.action.setTitle({ title: `${browser.runtime.getManifest().name} · ${on ? 'ON' : 'OFF'}` });
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener(withReply((message: unknown, sender) => {
    const request = message as {
      type?: string;
      action?: 'get' | 'set';
      tabId?: number;
      visible?: boolean;
      pageUrl?: string;
      mini?: boolean;
      width?: number;
      miniX?: number;
      miniY?: number;
    };
    if (request.type !== 'ajaxTools_panel_context') return undefined;
    const extensionSender = sender.url?.startsWith(browser.runtime.getURL('/')) === true;
    const tabId = extensionSender ? request.tabId : sender.tab?.id;
    if (tabId === undefined) return Promise.resolve({ error: 'panel-tab' });
    const origin = !extensionSender && sender.frameId === 0 && sender.url ? new URL(sender.url).origin : undefined;
    return serializePanelContext(async () => {
      if (request.action === 'get') return panelContext(tabId, origin);
      if (request.action !== 'set' || sender.tab?.id === undefined || sender.frameId !== 0) {
        return { error: 'panel-sender' };
      }
      const contexts = await readPanelContexts();
      const previous = contexts[String(tabId)];
      const width = finiteNumber(request.width);
      const miniX = finiteNumber(request.miniX);
      const miniY = finiteNumber(request.miniY);
      const layout = {
        ...(typeof request.mini === 'boolean' ? { mini: request.mini } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(miniX !== undefined ? { miniX } : {}),
        ...(miniY !== undefined ? { miniY } : {}),
      };
      let next: PanelContext;
      if (previous?.origin === origin) {
        next = {
          ...previous,
          ...layout,
          visible: request.visible ?? previous.visible,
          pageUrl: request.pageUrl ?? previous.pageUrl,
        };
      } else {
        next = {
          tabId,
          origin: origin ?? '',
          visible: request.visible === true,
          pageUrl: request.pageUrl ?? '',
          mini: request.mini === true,
          ...layout,
        };
      }
      contexts[String(tabId)] = next;
      await sessionSet({ [PANEL_CONTEXT_KEY]: contexts });
      void browser.runtime
        .sendMessage({ type: 'ajaxTools_panel_context_changed', context: next })
        .catch(() => undefined);
      return next;
    }).catch((error) => {
      console.error('[Ajax Tools] panel context failed', error);
      return { error: 'panel-context' };
    });
  }));
  browser.runtime.onMessage.addListener(withReply((message: unknown, sender) => {
    const request = message as { type?: string; action?: string; baseRevision?: number; rules?: unknown[] };
    if (request.type !== 'ajaxTools_dnr') return undefined;
    if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('/'))) {
      return Promise.resolve({ error: 'dnr-sender' });
    }
    return serializeDnr(async () => {
      const stored = await browser.storage.local.get(DNR_REVISION_KEY);
      const revision = Number(stored[DNR_REVISION_KEY]) || 0;
      const rules = await browser.declarativeNetRequest.getDynamicRules();
      if (request.action === 'read') return { rules, revision };
      if (request.action !== 'save' || !Array.isArray(request.rules) || !Number.isInteger(request.baseRevision)) {
        return { error: 'dnr-protocol' };
      }
      if (request.baseRevision !== revision) return { conflict: true, rules, revision };
      await browser.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: rules.map((rule) => rule.id),
        addRules: request.rules as Parameters<typeof browser.declarativeNetRequest.updateDynamicRules>[0]['addRules'],
      });
      const nextRevision = revision + 1;
      await browser.storage.local.set({ [DNR_REVISION_KEY]: nextRevision });
      return { rules: request.rules, revision: nextRevision };
    }).catch((error) => ({ error: error instanceof Error ? error.message : String(error) }));
  }));
  browser.tabs.onRemoved.addListener((tabId) => {
    void serializePanelContext(async () => {
      const contexts = await readPanelContexts();
      delete contexts[String(tabId)];
      await sessionSet({ [PANEL_CONTEXT_KEY]: contexts });
    }).catch(() => undefined);
  });
  browser.tabs.onUpdated.addListener((tabId, change) => {
    if (!change.url) return;
    const pageUrl = change.url;
    void serializePanelContext(async () => {
      const contexts = await readPanelContexts();
      const previous = contexts[String(tabId)];
      if (!previous) return;
      const origin = new URL(pageUrl).origin;
      // 跨 origin 只收起面板；宽度 / 迷你位置仍属于这个标签页，由页面侧按新视口收敛
      const next = { ...previous, tabId, origin, visible: previous.origin === origin && previous.visible, pageUrl };
      contexts[String(tabId)] = next;
      await sessionSet({ [PANEL_CONTEXT_KEY]: contexts });
      void browser.runtime
        .sendMessage({ type: 'ajaxTools_panel_context_changed', context: next })
        .catch(() => undefined);
    }).catch(() => undefined);
  });
  const ruleQueue = createRuleMutationQueue(
    async () => {
      const state = await browser.storage.local.get([
        'ajaxDataList',
        'ajaxToolsRuleRevision',
        'ajaxToolsRuleOperations',
        LEGACY_NOTICE_KEY,
      ]);
      // 旧结构的规则（没有 lanes）按“没有规则”处理：不解释、不执行。这里滤掉后由队列的装载逻辑写回，
      // 界面与页面拿到的都是干净的新模型列表；只在第一次发现时留一个一次性提示的标记
      const { list, dropped } = dropLegacyRules(normalizeAjaxDataList(state.ajaxDataList));
      if (dropped > 0 && state[LEGACY_NOTICE_KEY] === undefined) {
        void browser.storage.local.set({ [LEGACY_NOTICE_KEY]: true }).catch(() => undefined);
      }
      return {
        list,
        revision: Number(state.ajaxToolsRuleRevision) || 0,
        operations: Array.isArray(state.ajaxToolsRuleOperations) ? state.ajaxToolsRuleOperations : [],
      };
    },
    async (state) => {
      const previous = await browser.storage.local.get('ajaxDataList');
      const oldList = normalizeAjaxDataList(previous.ajaxDataList);
      const oldKeys = new Set(oldList.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf)));
      const newKeys = new Set(state.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf)));
      const pinnedKeys = await pinnedRuleResourceKeys().catch(() => new Set<string>());
      for (const key of pinnedKeys) newKeys.add(key);
      const newRuleKeys = new Set(state.list.flatMap((group) => group.interfaceList.map((rule) => rule.key)));
      for (const key of newKeys) {
        const nested = oldKeys.has(key);
        const hasBlob = nested ? true : !!(await getEntry('blob', key));
        debugLog('bg.rule-save-check', { key, inOldList: nested, hasBlobInIDB: hasBlob });
        if (!nested && !hasBlob) {
          debugError('bg.rule-save-check', '资源缺失，抛出 missing-rule-resource:', key);
          throw new Error('missing-rule-resource');
        }
      }
      await browser.storage.local.set({
        ajaxDataList: state.list,
        ajaxToolsRuleRevision: state.revision,
        ajaxToolsRuleOperations: state.operations,
      });
      for (const group of oldList) {
        for (const rule of group.interfaceList) {
          if (newRuleKeys.has(rule.key)) continue;
          const sharedKeys = new Set(binaryKeysOf(rule).filter((key) => newKeys.has(key)));
          await removeByRuleKey(rule.key, sharedKeys).catch(() => undefined);
        }
      }
      for (const key of oldKeys) {
        if (!newKeys.has(key)) {
          await removeEntry(key).catch(() => undefined);
        }
      }
    },
    {
      recover: async (state) => {
        const history = await listRuleOperations();
        for (const operation of history) {
          if (state.operations.some((entry) => entry.id === `undo:${operation.id}`)) {
            if (operation.status !== 'undone') {
              await markRuleOperationUndone(operation.id);
            }
            continue;
          }
          if (operation.status === 'prepared' && state.operations.some((entry) => entry.id === operation.id)) {
            const revision = state.operations.find((entry) => entry.id === operation.id)!.revision;
            await finishRuleOperation(operation.id, { revision });
          }
        }
        await releaseExpiredRuleResources(
          new Set(state.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf))),
        );
      },
      prepare: async (mutation, before, after) => {
        if (mutation.undo) return;
        if (!mutation.history) return;
        const patches = ruleHistoryPatches(before.list, after.list);
        const resources = new Set(mutation.history.resourceKeys ?? []);
        const collect = (value: unknown): void => {
          if (Array.isArray(value)) {
            value.forEach(collect);
            return;
          }
          if (!value || typeof value !== 'object') return;
          for (const [field, item] of Object.entries(value)) {
            if (field === 'binaryKey' && typeof item === 'string') {
              resources.add(item);
            } else {
              collect(item);
            }
          }
        };
        collect(patches);
        for (const patch of patches) {
          if (patch.path.at(-1) !== 'binaryKey') continue;
          if (patch.before.exists && typeof patch.before.value === 'string') {
            resources.add(patch.before.value);
          }
          if (patch.after.exists && typeof patch.after.value === 'string') {
            resources.add(patch.after.value);
          }
        }
        const operation = await prepareRuleOperation({
          id: mutation.operationId,
          kind: mutation.history.kind,
          summary: mutation.history.summary,
          resourceKeys: [...resources],
          patches,
        });
        if (operation.status === 'not-undoable' && !mutation.history.allowWithoutUndo) {
          throw new Error('history-budget');
        }
      },
      complete: async (mutation, state) => {
        // 规则被保存过：之前的失败现场不再对应现在的配置
        await clearRuleFailures().catch(() => undefined);
        if (mutation.replacement) {
          await invalidateRuleOperations();
        }
        if (mutation.undo) {
          const operation = await getRuleOperation(mutation.undo.id);
          if (!operation) return;
          await markRuleOperationUndone(operation.id);
          const referenced = new Set(state.list.flatMap((group) => group.interfaceList.flatMap(binaryKeysOf)));
          for (const key of await pinnedRuleResourceKeys()) referenced.add(key);
          for (const key of operation.resourceKeys) {
            if (!referenced.has(key)) {
              await removeEntry(key).catch(() => undefined);
            }
          }
          return;
        }
        if (mutation.history) {
          const entry = state.operations.find((item) => item.id === mutation.operationId);
          if (entry) {
            await finishRuleOperation(mutation.operationId, { revision: entry.revision });
          }
        }
      },
      fail: async (mutation) => {
        if (mutation.history) {
          await finishRuleOperation(mutation.operationId, { conflictPaths: ['storage'] });
        }
      },
      undo: async (mutation, state) => {
        if (!mutation.undo) return undefined;
        const operation = await getRuleOperation(mutation.undo.id);
        if (
          !operation ||
          operation.status !== 'committed' ||
          operation.expiresAt <= Date.now() ||
          !operation.patches.length
        ) {
          return undefined;
        }
        const list = applyInverseRulePatches(state.list, operation.patches);
        if (!list) {
          await finishRuleOperation(operation.id, {
            conflictPaths: conflictingRulePatchPaths(state.list, operation.patches),
          });
          return undefined;
        }
        return list;
      },
    },
  );
  void ruleQueue.read().catch(() => undefined);
  browser.runtime.onMessage.addListener(withReply((message: unknown, sender) => {
    const request = message as { type?: string; action?: string; version?: number; mutation?: RuleMutation };
    if (request.type !== 'ajaxTools_rules') return undefined;
    if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('/'))) {
      return Promise.resolve({ error: 'rule-sender' });
    }
    if (request.action === 'read' && request.version === RULE_PROTOCOL_VERSION) {
      return ruleQueue
        .read()
        .then((snapshot) => ({ snapshot }))
        .catch((error) => {
          console.error('[Ajax Tools] rule read failed', error);
          return { error: 'rule-storage' };
        });
    }
    if (request.action === 'mutate' && request.mutation) {
      debugLog('bg.rules-mutate', '收到:', {
        operationId: request.mutation.operationId,
        basedOnRevision: request.mutation.basedOnRevision,
        patches: request.mutation.patches?.length,
        replacement: !!request.mutation.replacement,
        history: request.mutation.history ? { resourceKeys: request.mutation.history.resourceKeys } : null,
      });
      return ruleQueue.mutate(request.mutation).catch((error) => {
        debugError('bg.rules-mutate', 'mutate 抛错:', describeError(error));
        throw error;
      });
    }
    return Promise.resolve({ error: 'rule-protocol' });
  }));

  // 规则执行失败（pageScript → content 节流转发）：只接收本扩展 content script 的消息
  browser.runtime.onMessage.addListener(withReply((message: unknown, sender) => {
    const msg = message as { type?: string; failures?: unknown };
    if (msg?.type !== 'ajaxTools_rule_failures' || sender.id !== browser.runtime.id || sender.tab?.id === undefined) {
      return undefined;
    }
    if (!Array.isArray(msg.failures)) return undefined;
    return mergeRuleFailures(msg.failures as RuleFailure[]).catch(() => undefined);
  }));

  setupCaptureBus();
  // webRequest 观察者：给 U-Network 的 HTTP 表格提供元数据（面板不在 DevTools 时也能有数据）
  setupNetObserver();

  // 按需提供二进制文件：content → pageScript 拦截时请求，从 IDB 读 Blob 转 ArrayBuffer 返回
  browser.runtime.onMessage.addListener(withReply((message: unknown) => {
    const msg = message as { type?: string; key?: string };
    if (msg?.type !== 'ajaxTools_getBlob' || !msg.key) return undefined;
    const key = msg.key;
    // 用原生 IDB 直读，避免 responseCache 缓存的 dbPromise 跨上下文失效
    return new Promise((resolve) => {
      const req = indexedDB.open('ajax-tools-response-cache');
      req.onerror = () => resolve({ base64: null, mime: '' });
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('entries')) {
          db.close();
          resolve({ base64: null, mime: '' });
          return;
        }
        const get = db.transaction('entries', 'readonly').objectStore('entries').get(key);
        get.onerror = () => {
          db.close();
          resolve({ base64: null, mime: '' });
        };
        get.onsuccess = () => {
          const entry = get.result as { blob?: Blob; mime?: string } | undefined;
          if (!entry?.blob) {
            db.close();
            resolve({ base64: null, mime: '' });
            return;
          }
          // 读取为 ArrayBuffer → base64 字符串跨 world 传输（二进制结构化克隆在 content→MAIN 会丢类型）
          entry.blob
            .arrayBuffer()
            .then((buffer) => {
              db.close();
              resolve({ base64: bytesToBase64(buffer), mime: entry.mime ?? '' });
            })
            .catch(() => {
              db.close();
              resolve({ base64: null, mime: '' });
            });
        };
      };
    });
  }));

  // 点击图标：切换右侧规则侧栏（需求 #4：点开、再点关）。
  // 页面不接受注入（chrome://、扩展商店、PDF 阅读器、content script 尚未注入等）时，
  // 退回打开完整配置页 —— 侧栏里的「打开新标签页」图标也仍然指向 main.html。
  browser.action.onClicked.addListener((tab) => {
    const tabId = tab.id;
    if (tabId === undefined) return;
    void (async () => {
      const current = await panelContext(tabId, tab.url ? new URL(tab.url).origin : undefined);
      const next = nextIframeVisible(current.visible);
      try {
        await browser.tabs.sendMessage(tabId, { type: 'iframeToggle', iframeVisible: next });
      } catch {
        void browser.tabs.create({ url: browser.runtime.getURL(`/main.html?tabId=${tabId}`) });
      }
    })();
  });

  // 初始化图标状态；不叠加文本徽标，避免小尺寸下遮挡图形。
  void browser.storage.local.get('ajaxToolsSwitchOn').then((state) => setSwitchIcon(state.ajaxToolsSwitchOn !== false));

  // 开关变化时更新图标
  browser.storage.onChanged.addListener((changes, namespace) => {
    if (namespace !== 'local') return;
    const change = changes[StorageKey.ajaxToolsSwitchOn];
    if (change) {
      setSwitchIcon(change.newValue as boolean);
    }
  });
});
