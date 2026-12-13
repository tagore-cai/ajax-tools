import { reactive, ref } from 'vue';
import { onBeforeUnmount } from 'vue';
import type { NetworkRecord } from '../../../utils/capture/types';
import { readCapturedResponse } from '../../../utils/capture/capturedExchange';
import type { NetworkRow } from '../lib/networkRows';
import { isSseNetworkRequest } from '@ajax-tools/interceptor-core';

const DEVTOOLS_ROW_LIMIT = 1000;
const DEVTOOLS_BODY_CHAR_LIMIT = 32 * 1024 * 1024;
const DEVTOOLS_BODY_ROW_CHAR_LIMIT = 8 * 1024 * 1024;
const FLUSH_DELAY_MS = 16;
const FLUSH_BATCH_LIMIT = 200;

type DevtoolsNetworkApi = {
  onRequestFinished: {
    addListener: (callback: (request: unknown) => void) => void;
    removeListener: (callback: (request: unknown) => void) => void;
  };
};

function getDevtoolsNetwork(): DevtoolsNetworkApi | undefined {
  return browser.devtools?.network as unknown as DevtoolsNetworkApi | undefined;
}

/** 管理 DevTools Network 记录、响应体预取和短时合批。 */
export function useDevtoolsCapture() {
  const devtoolsNetwork = getDevtoolsNetwork();
  const rows = ref<NetworkRow[]>([]);
  const prefetchedBodies = reactive(new Map<string, { text: string; encoding?: string }>());
  const pendingRows: NetworkRow[] = [];
  const pendingBodies = new Map<string, { text: string; encoding?: string }>();
  const bodyOrder: string[] = [];
  let sequence = 0;
  let bodyChars = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let listenerAttached = false;
  let disposed = false;

  function flushPending(): void {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (pendingRows.length) {
      rows.value.push(...pendingRows);
      pendingRows.length = 0;
      if (rows.value.length > DEVTOOLS_ROW_LIMIT) {
        const dropped = rows.value.splice(0, rows.value.length - DEVTOOLS_ROW_LIMIT);
        for (const row of dropped) {
          const body = prefetchedBodies.get(row.key);
          if (body) {
            bodyChars -= body.text.length;
          }
          prefetchedBodies.delete(row.key);
        }
      }
    }
    if (pendingBodies.size) {
      const alive = new Set(rows.value.map((row) => row.key));
      for (const [key, body] of pendingBodies) {
        if (alive.has(key)) {
          prefetchedBodies.set(key, body);
        } else {
          bodyChars -= body.text.length;
        }
      }
      pendingBodies.clear();
    }
  }

  function trimOldestBody(): boolean {
    while (bodyOrder.length) {
      const key = bodyOrder.shift()!;
      const cached = prefetchedBodies.get(key);
      const pending = pendingBodies.get(key);
      const body = cached ?? pending;
      if (!body) continue;
      bodyChars -= body.text.length;
      prefetchedBodies.delete(key);
      pendingBodies.delete(key);
      const row = rows.value.find((entry) => entry.key === key) ?? pendingRows.find((entry) => entry.key === key);
      if (row) {
        row.responseBodyAvailability = 'truncated';
      }
      return true;
    }
    return false;
  }

  function compactBodyOrder(): void {
    if (bodyOrder.length < 2048) return;
    const retained = new Set([...prefetchedBodies.keys(), ...pendingBodies.keys()]);
    let nextIndex = 0;
    for (const key of bodyOrder) {
      if (retained.has(key)) {
        bodyOrder[nextIndex++] = key;
      }
    }
    bodyOrder.length = nextIndex;
  }

  function retainBody(key: string, body: { text: string; encoding?: string }): void {
    const row = rows.value.find((entry) => entry.key === key) ?? pendingRows.find((entry) => entry.key === key);
    if (!row) return;
    if (body.text.length > DEVTOOLS_BODY_ROW_CHAR_LIMIT) {
      row.responseBodyAvailability = 'truncated';
      return;
    }
    if (!body.text.length) {
      row.responseBodyAvailability = 'empty';
      return;
    }
    while (bodyChars + body.text.length > DEVTOOLS_BODY_CHAR_LIMIT) {
      if (!trimOldestBody()) return;
    }
    pendingBodies.set(key, body);
    bodyOrder.push(key);
    compactBodyOrder();
    bodyChars += body.text.length;
    row.responseBodyAvailability = 'available';
    scheduleFlush();
  }

  function scheduleFlush(): void {
    if (pendingRows.length + pendingBodies.size >= FLUSH_BATCH_LIMIT) {
      flushPending();
      return;
    }
    if (flushTimer === undefined) {
      flushTimer = setTimeout(flushPending, FLUSH_DELAY_MS);
    }
  }

  function onRequestFinished(raw: unknown): void {
    const request = raw as NetworkRecord;
    if (
      isSseNetworkRequest({
        resourceType: request._resourceType,
        requestHeaders: request.request.headers,
        responseHeaders: request.response?.headers,
      })
    ) {
      return;
    }
    if (!['fetch', 'xhr'].includes(request._resourceType || '')) return;

    const key = String(++sequence);
    const row: NetworkRow = { ...request, key, index: sequence, source: 'devtools', at: Date.now() };
    pendingRows.push(row);
    scheduleFlush();
    void readCapturedResponse(request).then((body) => {
      if (disposed || typeof body.text !== 'string') return;
      if (pendingRows.some((entry) => entry.key === key) || rows.value.some((entry) => entry.key === key)) {
        retainBody(key, { text: body.text, encoding: body.isBase64 ? 'base64' : undefined });
      }
    });
  }

  function attach(): void {
    if (listenerAttached || !devtoolsNetwork || disposed) return;
    devtoolsNetwork.onRequestFinished.addListener(onRequestFinished);
    listenerAttached = true;
  }

  function detach(): void {
    if (!listenerAttached || !devtoolsNetwork) return;
    devtoolsNetwork.onRequestFinished.removeListener(onRequestFinished);
    listenerAttached = false;
  }

  function clear(): void {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    pendingRows.length = 0;
    pendingBodies.clear();
    bodyOrder.length = 0;
    bodyChars = 0;
    rows.value = [];
    prefetchedBodies.clear();
  }

  onBeforeUnmount(() => {
    disposed = true;
    detach();
    clear();
  });

  return { rows, prefetchedBodies, available: !!devtoolsNetwork, attach, detach, clear };
}
