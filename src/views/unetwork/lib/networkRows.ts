import type { NetworkRecord } from '../../../utils/capture/types';

export interface NetworkRow extends NetworkRecord {
  key: string;
  index: number;
  source: 'devtools' | 'webrequest' | 'capture';
  at: number;
}

function cloneRow(row: NetworkRow): NetworkRow {
  return {
    ...row,
    request: {
      ...row.request,
      headers: row.request.headers.map((header) => ({ ...header })),
      queryString: row.request.queryString.map((entry) => ({ ...entry })),
      postData: row.request.postData
        ? { ...row.request.postData, params: row.request.postData.params?.map((param) => ({ ...param })) }
        : undefined,
    },
    response: { ...row.response, headers: row.response.headers.map((header) => ({ ...header })) },
  };
}

function mayAssociate(left: NetworkRow, right: NetworkRow, windowMs: number): boolean {
  if (
    left.request.url !== right.request.url ||
    left.request.method.toUpperCase() !== right.request.method.toUpperCase()
  ) {
    return false;
  }
  if (!Number.isFinite(left.at) || !Number.isFinite(right.at) || Math.abs(left.at - right.at) > windowMs) return false;
  if (left.response.status && right.response.status && Number(left.response.status) !== Number(right.response.status)) {
    return false;
  }
  const leftBody = left.request.postData?.text;
  const rightBody = right.request.postData?.text;
  return leftBody === undefined || rightBody === undefined || leftBody === rightBody;
}

/**
 * 把 incoming 逐条并入 rows。
 *
 * 早先每条 incoming 都对整个 rows 做一次 filter（O(行数)），累计 O(n²)；
 * 而 uNetwork 每来一条记录就全量重跑一遍合并，累计 O(n³) —— 2000 条实测主线程 40s。
 * `mayAssociate` 的第一个条件就是 url + method 全等，所以这里按「url + method」建桶，
 * 只在同桶内做时间窗 / 状态码 / body 比对，语义完全等价。
 */
function associate(
  rows: NetworkRow[],
  incoming: NetworkRow[],
  windowMs: number,
  accept: (row: NetworkRow) => boolean,
  merge: (target: NetworkRow, source: NetworkRow) => void,
): void {
  const bucketKey = (row: NetworkRow): string => `${row.request.url}\u0000${row.request.method.toUpperCase()}`;
  // 候选池在循环前快照：循环中 push 进 rows 的新行不参与匹配，与原实现一致。
  const buckets = new Map<string, NetworkRow[]>();
  for (const row of rows) {
    if (!accept(row)) continue;
    const key = bucketKey(row);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(row);
    } else {
      buckets.set(key, [row]);
    }
  }

  const candidates = incoming.map((source) =>
    (buckets.get(bucketKey(source)) ?? []).filter((target) => mayAssociate(target, source, windowMs)),
  );
  const uses = new Map<NetworkRow, number>();
  for (const targets of candidates) for (const target of targets) uses.set(target, (uses.get(target) ?? 0) + 1);
  incoming.forEach((source, index) => {
    const targets = candidates[index]!;
    const target = targets[0];
    if (targets.length === 1 && target && uses.get(target) === 1) {
      merge(target, source);
      return;
    }
    if (targets.length) {
      for (const candidate of targets) candidate.bodyAssociation = 'ambiguous';
      rows.push({ ...source, bodyAssociation: 'ambiguous' });
    } else {
      rows.push(source);
    }
  });
}

export function mergeNetworkRows(
  devtools: NetworkRow[],
  observed: NetworkRow[],
  captured: NetworkRow[],
  windowMs: number,
): NetworkRow[] {
  const rows = devtools.map(cloneRow);
  const boundedWindow = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : 0;
  associate(
    rows,
    observed.map(cloneRow),
    boundedWindow,
    (row) => row.source === 'devtools',
    (target, source) => {
      target.time ??= source.time;
      target.serverIPAddress ||= source.serverIPAddress;
      if (!target.request.headers.length && source.request.headers.length) {
        target.request.headers = source.request.headers;
        target.requestHeadersKnown = source.requestHeadersKnown;
      }
      if (!target.request.postData && source.request.postData) {
        target.request.postData = source.request.postData;
        target.requestBodyAvailability = source.requestBodyAvailability;
      }
      if (!target.response.status) {
        target.response.status = source.response.status;
      }
      if (!target.response.headers.length) {
        target.response.headers = source.response.headers;
      }
    },
  );
  associate(
    rows,
    captured.map(cloneRow),
    boundedWindow,
    (row) => row.source !== 'capture',
    (target, source) => {
      if (typeof target.cachedContent !== 'string' && typeof source.cachedContent === 'string') {
        target.cachedContent = source.cachedContent;
        target.cachedEncoding = source.cachedEncoding;
        target.responseBodyAvailability = source.responseBodyAvailability;
        target.responseBodySource = 'capture';
        target.bodyAssociation = 'unique';
      }
      if (target._resourceType === 'fetch/xhr') {
        target._resourceType = source._resourceType;
      }
    },
  );
  return rows.sort((left, right) => left.at - right.at).map((row, index) => ({ ...row, index: index + 1 }));
}
