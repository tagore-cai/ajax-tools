import type { AjaxDataListObject, BinaryMetaInfo, DefaultInterfaceObject } from '../../types';
import type { NetworkRecord } from './types';
import { defaultInterface } from '../../utils/rules/constants';
import { detectTextKind } from '../../utils/rules/textKind';
import { prettyJsonIfValid } from '../../utils/rules/jsonText';
import { getState, setState } from '../../utils/storage';
import { putEntry, persistBody } from '../../utils/storage/responseCache';
import { base64ToBlob } from '../../lib/ajaxInterceptor/utils/encoding';
import { t } from '../../utils/i18n';
import type { GroupTarget } from '../ui/GroupPicker.vue';

/**
 * 「把一条捕获记录变成规则」的全部纯逻辑。
 *
 * 从 App.vue 抽出来的原因：这段有 200 行、被单条添加与批量添加两处复用，
 * 且全是可独立验证的转换（URL → path、mime → 二进制判定、body → language），
 * 混在组件里既难读也无法单测。副作用（写 IDB / 写 storage）集中在函数末尾。
 */

/** URL → pathname（规则匹配用；查询参数单独保留在完整路径里展示） */
export function pathOfUrl(url: string): string {
  try { return new URL(url).pathname; } catch { return url.split('?')[0] ?? url; }
}

export function isBinaryMimeOf(mime: string): boolean {
  return /^(image|audio|video|font)\//i.test(mime)
    || /octet-stream|zip|pdf|x-protobuf|wasm/i.test(mime);
}

/** 捕获到的文本 → 规则 language（与 textKind 的判定保持一致） */
export function languageOfCaptured(body: string, mime: string): string {
  const kind = detectTextKind(body, mime);
  if (kind === 'text') return 'text/plain';
  if (kind === 'binary') return 'binary';
  return kind;
}

export function binaryMetaOf(name: string, blob: Blob, mime: string): BinaryMetaInfo {
  return { name, size: blob.size, mime: mime || blob.type || 'application/octet-stream' };
}

/** 待添加的规则内容 + 目标分组选择 */
export interface PendingRule {
  /** 匹配路径（pathname） */
  request: string;
  /** 捕获时的完整 URL（展示完整路径用） */
  sourceUrl?: string;
  alias?: string;
  responseText: string;
  hostname: string;
  isBase64: boolean;
  mime: string;
  streamKind?: 'ws' | 'sse';
}

type BodyFinder = (url: string) => { body: string; isBase64: boolean; mime: string } | undefined;

/** 从一条记录里取出造规则需要的全部信息（完整 URL / path / body / mime），单条与批量共用 */
export function rulePartsOf(record: NetworkRecord, findHttpBody: BodyFinder) {
  const fullUrl = record.request.url;
  const path = pathOfUrl(fullUrl);
  let hostname = '';
  try { hostname = new URL(fullUrl).hostname; } catch { /* noop */ }
  let isBase64 = false;
  let mime = '';
  let body = '';
  if (typeof record.cachedContent === 'string') {
    body = record.cachedContent;
  } else {
    const captured = findHttpBody(fullUrl);
    if (captured) { body = captured.body; isBase64 = captured.isBase64; mime = captured.mime; }
  }
  return { path, fullUrl, method: (record.request.method || 'GET').toUpperCase(), hostname, body, isBase64, mime };
}

/** 单条记录 → 规则：二进制响应落 IDB，文本按类型识别 */
export async function ruleFromRecord(record: NetworkRecord, index: number, findHttpBody: BodyFinder): Promise<DefaultInterfaceObject> {
  const parts = rulePartsOf(record, findHttpBody);
  const key = `batch-${Date.now()}-${index}`;
  const alias = `${parts.method} ${parts.path}`.slice(0, 160);
  if (parts.isBase64 && isBinaryMimeOf(parts.mime)) {
    const blob = base64ToBlob(parts.body, parts.mime || 'application/octet-stream');
    await putEntry<'blob'>({
      key, type: 'blob', blob,
      hostname: parts.hostname, ruleKey: key,
      mime: parts.mime || blob.type || 'application/octet-stream',
      url: parts.fullUrl,
    });
    return {
      ...defaultInterface(),
      key,
      request: parts.path,
      alias,
      sourceUrl: parts.fullUrl,
      requestDes: alias,
      language: 'binary',
      binaryKey: key,
      binaryMeta: binaryMetaOf('capture-' + index + '.bin', blob, parts.mime),
    };
  }
  return {
    ...defaultInterface(),
    key,
    request: parts.path,
    alias,
    sourceUrl: parts.fullUrl,
    requestDes: alias,
    // 与单条添加一致：合法 JSON 美化后再存
    responseText: prettyJsonIfValid(parts.body),
    language: languageOfCaptured(parts.body, parts.mime),
  };
}

/** 批量添加：选中行 → 规则，追加到指定分组或新建分组 */
export async function commitBatchAdd(rows: NetworkRecord[], target: GroupTarget, findHttpBody: BodyFinder): Promise<void> {
  if (!rows.length) return;
  const rules = await Promise.all(rows.map((record, index) => ruleFromRecord(record, index, findHttpBody)));
  const state = await getState(['ajaxDataList']);
  const list: AjaxDataListObject[] = state.ajaxDataList ?? [];
  if (target.target >= 0 && list[target.target]) {
    list[target.target].collapsed = false;
    list[target.target].interfaceList = [...(list[target.target].interfaceList ?? []), ...rules];
    list[target.target].collapseActiveKeys = [...list[target.target].collapseActiveKeys, ...rules.map((v) => v.key)];
  } else {
    list.push({
      summaryText: target.name.trim() || t('batchAdd'),
      collapsed: false,
      collapseActiveKeys: rules.map((v) => v.key),
      headerClass: 'ajax-tools-color-blue',
      interfaceList: rules,
    });
  }
  await setState({ ajaxDataList: list });
}

/**
 * 真正写入规则：新建分组（如需要）→ 展开 → 落库。
 * 返回写入后的列表，调用方负责「打开侧栏 / 提示」这类 UI 副作用。
 */
export async function commitAddRule(payload: PendingRule, groupIndex: number, newGroupName?: string): Promise<AjaxDataListObject[]> {
  const state = await getState(['ajaxDataList']);
  const list: AjaxDataListObject[] = state.ajaxDataList ?? [];
  let gi = groupIndex;
  if (gi < 0 || !list[gi]) {
    list.push({
      summaryText: newGroupName?.trim() || t('newGroupName'),
      collapseActiveKeys: [],
      headerClass: 'ajax-tools-color-volcano',
      interfaceList: [],
    });
    gi = list.length - 1;
  }
  const key = String(Date.now());
  // 从网络面板添加的规则要能立刻看到：目标分组若折叠着，先展开
  list[gi].collapsed = false;
  list[gi].collapseActiveKeys.push(key);
  // 二进制响应：直接落 IDB，规则只存 key + 元信息（不在文本里塞 base64）
  let binaryKey: string | undefined;
  let binaryMeta: BinaryMetaInfo | undefined;
  let storedResponse = prettyJsonIfValid(payload.responseText);
  if (!payload.streamKind && payload.isBase64 && isBinaryMimeOf(payload.mime)) {
    try {
      const blob = base64ToBlob(payload.responseText, payload.mime || 'application/octet-stream');
      binaryKey = 'bin-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
      await putEntry<'blob'>({
        key: binaryKey, type: 'blob', blob,
        hostname: payload.hostname, ruleKey: key,
        mime: payload.mime || blob.type || 'application/octet-stream',
        url: payload.sourceUrl || payload.request,
      });
      binaryMeta = binaryMetaOf('capture-' + key + '.bin', blob, payload.mime);
      storedResponse = '';
    } catch { /* IDB 不可用：降级为文本规则 */ }
  }
  // language 与 streamKind 同步写：两者都参与规则类型判定，只写一个会让存储里留下自相矛盾的数据
  const language = payload.streamKind === 'ws'
    ? 'websocket'
    : payload.streamKind === 'sse'
      ? 'sse'
      : binaryKey
        ? 'binary'
        : languageOfCaptured(payload.responseText, payload.mime);
  list[gi].interfaceList.push({
    ...defaultInterface(),
    key,
    request: payload.request,
    alias: payload.alias,
    sourceUrl: payload.sourceUrl,
    responseText: storedResponse,
    streamKind: payload.streamKind,
    language,
    binaryKey,
    binaryMeta,
  });
  // 注册即持久化：把响应体写入 IDB，刷新侧栏后仍可用
  if (storedResponse && payload.hostname) {
    try {
      await persistBody({
        key: `${payload.hostname}::${key}`,
        hostname: payload.hostname,
        ruleKey: key,
        body: storedResponse,
        isBase64: payload.isBase64,
        mime: payload.mime,
        url: payload.request,
      });
    } catch { /* IDB 不可用时静默降级，规则本身仍保存在 storage */ }
  }
  await setState({ ajaxDataList: list });
  return list;
}
