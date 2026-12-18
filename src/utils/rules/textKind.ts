/**
 * 响应体文本类型（文本大类）：json / javascript / sse / websocket / text / html / xml / css / markdown / binary。
 *
 * - 类型判定优先看规则声明（language / streamKind / binaryKey），与引擎行为一致；
 * - 捕获 / 导入时用 detectTextKind 从 mime + 内容猜一次，避免全部落成 JSON；
 * - 格式化按类型分派：JSON 美化、SSE/WS 规范帧；text/js 不做隐式改写。
 */
import type { DefaultInterfaceObject } from '../../types';
import { prettyJsonIfValid } from './jsonText';
import { ruleKindOf } from '@ajax-tools/rule-engine';

export type TextKind =
  'json' | 'javascript' | 'sse' | 'websocket' | 'text' | 'html' | 'xml' | 'css' | 'markdown' | 'binary';

export interface StreamFrame {
  label: string;
  body: string;
  direction?: 'send' | 'recv';
}

const LANGUAGE_KIND: Record<string, TextKind> = {
  json: 'json',
  javascript: 'javascript',
  js: 'javascript',
  sse: 'sse',
  websocket: 'websocket',
  ws: 'websocket',
  'text/plain': 'text',
  text: 'text',
  plain: 'text',
  html: 'html',
  xml: 'xml',
  css: 'css',
  markdown: 'markdown',
  binary: 'binary',
};

/** 规则当前声明的响应体类型（与引擎判定同源：binaryKey > streamKind > language） */
export function textKindOf(rule: Partial<DefaultInterfaceObject> | null | undefined): TextKind {
  if (!rule) return 'text';
  const kind = ruleKindOf(rule);
  if (kind === 'binary') return 'binary';
  if (kind === 'sse') return 'sse';
  if (kind === 'ws') return 'websocket';
  return LANGUAGE_KIND[String(rule.language ?? '').toLowerCase()] ?? 'text';
}

/** 类型 → 存储的 language 值（切换类型时写回） */
export function languageOfTextKind(kind: TextKind): string {
  switch (kind) {
    case 'json':
      return 'json';
    case 'javascript':
      return 'javascript';
    case 'sse':
      return 'sse';
    case 'websocket':
      return 'websocket';
    case 'html':
      return 'html';
    case 'xml':
      return 'xml';
    case 'css':
      return 'css';
    case 'markdown':
      return 'markdown';
    case 'binary':
      return 'binary';
    default:
      return 'text/plain';
  }
}

/**
 * 捕获 / 导入时，检测出的类型 → 响应方案的 language。
 * 检测成 javascript 的一律存成纯文本：抓到的脚本是原样回放的静态内容，
 * 而编辑器里的「JavaScript」表示“转换真实响应的脚本”，两者不是一回事。
 */
export function capturedLanguageOf(kind: TextKind): string {
  return kind === 'javascript' ? 'text/plain' : languageOfTextKind(kind);
}

/** 类型 → streamKind（只有 sse/ws 需要写） */
export function streamKindOfTextKind(kind: TextKind): 'sse' | 'ws' | undefined {
  if (kind === 'sse') return 'sse';
  if (kind === 'websocket') return 'ws';
  return undefined;
}

/**
 * 切换响应类型时写入的默认 content-type。
 * 返回 '' 表示该类型没有 HTTP content-type（websocket，需移除旧值）；
 * 返回 undefined 表示不自动改响应头（javascript 转换脚本的输出类型由用户决定）。
 */
export function defaultContentTypeOfTextKind(kind: TextKind): string | undefined {
  switch (kind) {
    case 'json':
      return 'application/json';
    case 'sse':
      return 'text/event-stream';
    case 'text':
      return 'text/plain';
    case 'html':
      return 'text/html';
    case 'xml':
      return 'application/xml';
    case 'css':
      return 'text/css';
    case 'markdown':
      return 'text/markdown';
    case 'binary':
      return 'application/octet-stream';
    case 'websocket':
      return '';
    default:
      return undefined;
  }
}

/**
 * 更新响应头多行文本里的 content-type（大小写不敏感，保留其它响应头与原有换行格式）。
 * value 为 '' 时删除该行；未找到 content-type 行时追加到末尾。
 */
export function withContentTypeHeader(headersText: string, value: string): string {
  const text = String(headersText ?? '');
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => {
    const colon = line.indexOf(':');
    return colon > 0 && line.slice(0, colon).trim().toLowerCase() === 'content-type';
  });
  if (value === '') {
    if (index === -1) return text;
    lines.splice(index, 1);
    return lines.join('\n');
  }
  if (index >= 0) {
    const name = lines[index].slice(0, lines[index].indexOf(':')).trim();
    lines[index] = `${name}: ${value}`;
    return lines.join('\n');
  }
  if (!text.trim()) return `content-type: ${value}`;
  return `${text.replace(/\s*$/, '')}\ncontent-type: ${value}`;
}

/** 从 mime + 文本内容猜测类型（捕获 / HAR 导入用） */
export function detectTextKind(text: string | undefined, mime?: string): TextKind {
  const m = String(mime ?? '').toLowerCase();
  if (m.includes('event-stream')) return 'sse';
  if (m.includes('json')) return 'json';
  if (m.includes('javascript') || m.includes('ecmascript')) return 'javascript';
  if (m.includes('html')) return 'html';
  if (m.includes('xml')) return 'xml';
  if (m.includes('css')) return 'css';
  if (m.includes('markdown')) return 'markdown';
  if (/^(image|audio|video|font)\//.test(m) || m.includes('octet-stream') || m.includes('zip') || m.includes('pdf')) {
    return 'binary';
  }

  const raw = String(text ?? '');
  const src = raw.trim();
  if (!src) return 'text';
  if ((src.startsWith('{') && src.endsWith('}')) || (src.startsWith('[') && src.endsWith(']'))) {
    try {
      JSON.parse(src);
      return 'json';
    } catch {
      /* 继续猜 */
    }
  }
  // 注意用 raw 判定：trim 会吃掉帧之间的空行，SSE 就永远猜不出来
  if (/^(event|id|retry|data):/m.test(raw) && /\n\s*\n/.test(raw)) return 'sse';
  if (raw.split(/\r?\n/).some((line) => /^\s*[<>]\s/.test(line))) return 'websocket';
  if (/\b(function|return|const|let|var|Mock\.)\b/.test(src)) return 'javascript';
  return 'text';
}

function tryPrettyJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 4);
  } catch {
    return null;
  }
}

function tryCompactJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.stringify(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

/** SSE 规范帧：事件之间空行分隔；data 为 JSON 时按 data: 前缀拆成多行（仍是合法 SSE） */
export function formatSse(text: string): string {
  const blocks = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  if (!blocks.length) return text;
  const rebuilt = blocks.map((block) => {
    const lines = block.split('\n').map((line) => line.trimEnd());
    const eventLine = lines.find((line) => /^event:/.test(line));
    const dataLines = lines.filter((line) => /^data:/.test(line));
    const others = lines.filter((line) => line.trim() && !/^(event|data):/.test(line));
    const data = dataLines.map((line) => line.replace(/^data:\s?/, '')).join('\n');
    const pretty = tryPrettyJson(data);
    const out: string[] = [];
    if (eventLine) {
      out.push(eventLine.replace(/^event:\s?/, 'event: ').trimEnd());
    }
    out.push(...others);
    if (dataLines.length) {
      for (const line of (pretty ?? data).split('\n')) out.push('data: ' + line);
    }
    return out.join('\n');
  });
  return rebuilt.join('\n\n') + '\n';
}

/** WebSocket 规范帧：一行一帧，保留 < / > 方向；JSON 帧压缩成单行 */
export function formatWebSocket(text: string): string {
  const lines = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return text;
  return (
    lines
      .map((line) => {
        const match = /^([<>])\s*(.*)$/.exec(line);
        const direction = match ? match[1] : '<';
        const body = match ? match[2] : line;
        return direction + ' ' + (tryCompactJson(body) ?? body);
      })
      .join('\n') + '\n'
  );
}

/** 按类型格式化；不支持的文本类型原样返回（UI 不展示按钮） */
export function formatTextByKind(text: string, kind: TextKind): string {
  switch (kind) {
    case 'json':
      return prettyJsonIfValid(text);
    case 'sse':
      return formatSse(text);
    case 'websocket':
      return formatWebSocket(text);
    default:
      return text;
  }
}

export function isFormattableKind(kind: TextKind): boolean {
  return kind === 'json' || kind === 'sse' || kind === 'websocket';
}

/** 解析流文本为帧（只用于预览；引擎侧有更完整的协议实现） */
export function parseStreamFrames(text: string, kind: 'sse' | 'websocket'): StreamFrame[] {
  const src = String(text ?? '').replace(/\r\n/g, '\n');
  if (kind === 'sse') {
    return src
      .split(/\n{2,}/)
      .map((block) => {
        const lines = block.split('\n');
        const event =
          lines
            .find((line) => /^event:/.test(line))
            ?.replace(/^event:\s?/, '')
            .trim() || 'message';
        const data = lines
          .filter((line) => /^data:/.test(line))
          .map((line) => line.replace(/^data:\s?/, ''))
          .join('\n');
        return data || lines.some((line) => line.trim()) ? { label: event, body: data } : null;
      })
      .filter((frame): frame is StreamFrame => frame !== null);
  }
  return src
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^([<>])\s*(.*)$/.exec(line);
      const direction: 'send' | 'recv' = match?.[1] === '>' ? 'send' : 'recv';
      return { label: direction, body: match ? match[2] : line, direction };
    });
}
