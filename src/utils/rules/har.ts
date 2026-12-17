import type { AjaxDataListObject, DefaultInterfaceObject } from '../../types';
import { defaultInterface } from '@ajax-tools/rule-engine';
import { defaultVariant } from '@ajax-tools/rule-engine';

/**
 * HAR（HTTP Archive）解析：把 Chrome DevTools「Save all as HAR with content」导出的文件
 * 转成拦截规则。
 *
 * 映射关系：
 *   entry.request.url              → 规则的匹配路径（默认去掉 query，避免参数一变就匹配不到）
 *   entry.response.content.text    → 规则响应体（encoding=base64 时先解码）
 *   entry.response.content.mimeType→ 响应方案 language（json / sse / html / ...）
 *   entry.response.status          → 响应方案 statusCode（回放时保持原状态码）
 *
 * HAR 里是抓到的真实响应，一律生成静态 Mock 方案。
 */

export type HarSkipReason = 'noBody' | 'binary' | 'redirect' | 'duplicate' | 'unsupported';

export interface HarEntryPreview {
  /** 稳定 id（HAR 内的序号），给表格勾选用 */
  id: string;
  method: string;
  status: number;
  url: string;
  /** 用于规则匹配的路径（通常是 pathname） */
  path: string;
  mimeType: string;
  language: string;
  /** 已解码的响应体字节数（字符数） */
  size: number;
  responseText: string;
  skipReason?: HarSkipReason;
}

export interface HarParseResult {
  /** 全部条目（含被跳过的，表格里显示为不可选） */
  entries: HarEntryPreview[];
  total: number;
  importable: number;
}

interface HarContent {
  text?: string;
  encoding?: string;
  mimeType?: string;
  size?: number;
}

interface HarEntry {
  request?: { method?: string; url?: string };
  response?: { status?: number; content?: HarContent };
}

/** 明显不是「可编辑文本」的类型：既没法在编辑器里改，也不该塞进存储 */
const BINARY_MIME = /^(image|audio|video|font)\/|octet-stream|application\/(zip|pdf|x-protobuf|wasm)/i;

/** mime → 响应方案的 language 字段（必须与编辑器下拉里的类型一致） */
export function languageOfMime(mime: string): string {
  const m = mime.toLowerCase();
  if (!m) return 'json';
  if (m.includes('json')) return 'json';
  if (m.includes('event-stream')) return 'sse';
  // 抓到的 .js 文件是要原样回放的静态文本，不是“转换真实响应的 JavaScript 脚本”
  if (m.includes('javascript') || m.includes('ecmascript')) return 'text/plain';
  if (m.includes('html')) return 'html';
  if (m.includes('xml')) return 'xml';
  if (m.includes('css')) return 'css';
  if (m.includes('markdown')) return 'markdown';
  return 'text/plain';
}

/** HAR 的 base64 文本按 UTF-8 解码（直接 atob 会破坏中文） */
function base64ToText(b64: string): string {
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * 网关前缀（/api、/prod-api、/dev-api ...）：HAR 常从带网关前缀的部署环境导出，
 * 本地 dev 代理或直连服务时请求路径通常没有这一层。规则是 `url.includes(request)`，
 * 去掉前缀后仍能命中带前缀的 URL，两边环境都能匹配。
 */
const GATEWAY_PREFIX = /^\/(?:[^/]+-)?api(?=\/)/i;

/**
 * 匹配串默认取 pathname：规则是 `url.includes(request)`，带 query 会因参数变化漏匹配。
 * 根路径不能直接返回 '/'（会命中所有 URL），用 host + '/' 并忽略 query / hash。
 */
export function matchPathOf(url: string): string {
  try {
    const u = new URL(url);
    const pathname = u.pathname.replace(GATEWAY_PREFIX, '');
    if (!pathname || pathname === '/') return `${u.host}/`;
    return pathname;
  } catch {
    return url.replace(/[?#].*$/, '') || url;
  }
}

/**
 * 批量调整导入路径的前缀：先删除（按路径段匹配），再添加；两步可组合成替换前缀。
 * 非路径形式（如根路径回退的 `host/`）保持原样。
 */
export function applyPathPrefix(path: string, removePrefix = '', addPrefix = ''): string {
  if (!path.startsWith('/')) return path;
  let next = path;
  let remove = removePrefix.trim();
  if (remove) {
    if (!remove.startsWith('/')) {
      remove = `/${remove}`;
    }
    remove = remove.replace(/\/+$/, '');
    if (remove && next === remove) {
      next = '/';
    } else if (remove && next.startsWith(`${remove}/`)) {
      next = next.slice(remove.length);
    }
  }
  let add = addPrefix.trim();
  if (add) {
    if (!add.startsWith('/')) {
      add = `/${add}`;
    }
    add = add.replace(/\/+$/, '');
    if (add) {
      next = next === '/' ? `${add}/` : `${add}${next}`;
    }
  }
  return next;
}

export function parseHar(input: unknown): HarParseResult {
  const log = (input as { log?: { entries?: HarEntry[] } })?.log;
  const raw = Array.isArray(log?.entries) ? log!.entries! : null;
  if (!raw) throw new Error('HAR 缺少 log.entries');

  const seen = new Set<string>();
  const entries: HarEntryPreview[] = raw.map((entry, index) => {
    const method = String(entry.request?.method ?? 'GET').toUpperCase();
    const url = String(entry.request?.url ?? '');
    const status = Number(entry.response?.status ?? 0);
    const content = entry.response?.content ?? {};
    const mimeType = String(content.mimeType ?? '');
    const path = matchPathOf(url);

    const item: HarEntryPreview = {
      id: `har-${index}`,
      method,
      status,
      url,
      path,
      mimeType,
      language: languageOfMime(mimeType),
      size: 0,
      responseText: '',
    };

    let text = content.text ?? '';
    if (content.encoding === 'base64' && text) {
      try {
        text = base64ToText(text);
      } catch {
        item.skipReason = 'unsupported';
        return item;
      }
    }
    item.responseText = text;
    item.size = text.length;

    if (!url) {
      item.skipReason = 'unsupported';
    } else if (method === 'OPTIONS' || method === 'CONNECT') {
      item.skipReason = 'unsupported';
    } else if (!text) {
      item.skipReason = 'noBody';
    } else if (BINARY_MIME.test(mimeType)) {
      item.skipReason = 'binary';
    } else if (status >= 300 && status < 400) {
      item.skipReason = 'redirect';
    } else {
      const sig = `${method} ${path}`;
      if (seen.has(sig)) {
        item.skipReason = 'duplicate';
      } else {
        seen.add(sig);
      }
    }
    return item;
  });

  return {
    entries,
    total: entries.length,
    importable: entries.filter((e) => !e.skipReason).length,
  };
}

/** 把勾选的条目转成规则（不含分组，调用方决定塞进哪个组） */
export function harEntriesToRules(entries: HarEntryPreview[]): DefaultInterfaceObject[] {
  return entries.map((entry, index) => {
    const base = defaultInterface();
    return {
      ...base,
      key: `har-${Date.now()}-${index}`,
      open: true,
      matchType: 'normal',
      matchMethod: '',
      request: entry.path,
      requestDes: `${entry.method} ${entry.path}`.slice(0, 120),
      responses: [
        defaultVariant({
          responseText: entry.responseText,
          language: entry.language,
          executionMode: 'mock',
          // 回放：状态码照抄 HAR（200 也显式写上）
          statusCode: entry.status > 0 ? String(entry.status) : '',
        }),
      ],
    };
  });
}

/** 把勾选的条目转成一个新规则分组 */
export function harEntriesToGroups(entries: HarEntryPreview[], groupName: string): AjaxDataListObject[] {
  const list = harEntriesToRules(entries);
  if (!list.length) return [];
  return [
    {
      summaryText: groupName,
      collapseActiveKeys: list.map((v) => v.key),
      headerClass: 'ajax-tools-color-blue',
      interfaceList: list,
    },
  ];
}
