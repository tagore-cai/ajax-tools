/**
 * SSE 捕获事件的「拼接结果」。
 *
 * 捕获链路给到面板的 SseEvent.body 已经是解析后的 data 内容（不含 `data:` 前缀），
 * 因此三种视图都只消费 body / eventName，不再做 SSE 分帧解析。
 *
 * 视图：
 * - raw：按事件顺序把 data 原样连接（纯文本流，如逐字吐字的自定义协议）
 * - text：逐帧「结构对齐递归」——同深度同字段比较，是对象就继续递归，
 *   落到文本叶子后再判断是「同前缀（累积快照）」还是「增量」，据此拼接
 * - frames：还原成规范 SSE 文本（event:/data:/空行），与「加为规则」的 body 一致
 *
 * text 视图不预设字段名（各家协议字段千奇百怪），而是靠结构对齐：
 *   1. 把所有 JSON 帧在根节点上并排，逐层比较同一字段；
 *   2. 同一字段在所有帧都是对象 → 递归进去；都是数组 → 按下标对齐后递归；
 *   3. 同一字段在所有帧都是字符串 → 到达叶子，评估它是否像正文；
 *   4. 多个叶子候选时按「已知正文路径 > 正文类字段名 > 值是否变化 > 出现帧数 > 总长」打分取最优；
 *   5. 用选中的叶子逐帧取值：值逐帧以前一帧为前缀且变长 → 累积流只取最后一帧，否则按增量连接。
 * 这样 OpenAI / Anthropic / Gemini / 自建 result、answer、data.xxx 都能拼对，
 * 且不会出现「这帧取 result、那帧取 message」的混拼。
 *
 * 纯函数、无副作用，便于在 Node 里回归测试。
 */

export interface SseConcatEvent {
  eventName: string;
  body: string;
}

export type SseConcatView = 'text' | 'raw' | 'frames';

export interface SseConcatResult {
  /** 拼接后的正文 */
  text: string;
  /** 实际采用的视图（text 视图没有可提取增量时回退为 raw） */
  view: Exclude<SseConcatView, 'frames'>;
  /** text 视图下提取到正文的帧数 */
  extracted: number;
  /** text 视图下被跳过的控制帧数（delta / done / error / ping 等） */
  skipped: number;
  /** 是否识别为「累积快照流」（每帧是截至当前的完整正文，只取最后一帧） */
  cumulative: boolean;
  /** text 视图实际采用的正文路径，如 `result` / `choices[].delta.content`；未识别时为空 */
  path?: string;
}

/** 单帧扫描结果 */
interface FrameScan {
  eventName: string;
  body: string;
  /** 事件名 / 空 body / [DONE] / 控制 type / JSON 解析失败 → 控制帧 */
  control: boolean;
  /** body 是否为 JSON（解析成功） */
  json: boolean;
  /** JSON 解析后的值 */
  value?: unknown;
}

/** 对齐递归得到的文本叶子候选 */
interface Leaf {
  /** 结构路径，如 `choices[].delta.content` */
  path: string;
  /** 与输入节点一一对应的取值（该帧缺该字段时为 undefined） */
  values: (string | undefined)[];
  score: number;
}

const MAX_DEPTH = 8;

/** 控制事件名 */
const CONTROL_EVENT_NAMES = /^(message_start|message_stop|content_block_start|content_block_stop|ping|pong|heartbeat|done|close|closed|error|end|finish)$/i;
/** JSON 里 type 的控制后缀，兼容 `response.output_text.done` 这类带命名空间的写法 */
const CONTROL_JSON_TYPES = /(^|[._-])(start|stop|done|end|close|closed|finish|finished|complete|completed|ping|pong|heartbeat|error|failed|abort|aborted)$/i;

/** 值为这些词时是控制信号而不是正文 */
const CONTROL_VALUES = /^\[?done\]?$|^(end|stop|close|closed|finish|finished|complete|completed|ping|pong|heartbeat|null|undefined|none|ok|success|error|failed|abort|aborted|true|false)$/i;

/**
 * 元信息字段：路径任意一段命中即整条排除。
 * 覆盖 id / 状态 / 协议字段 / 计费字段 / 追踪字段等。
 */
const META_SEGMENT = /^(type|event|eventname|event_name|status|state|code|errcode|err_code|reason|error|err|level|action|cmd|command|stage|phase|signal|flag|method|url|uri|path|host|port|ip|mime|content_type|contenttype|encoding|charset|locale|lang|currency|unit|object|model|role|name|version|system_fingerprint|fingerprint|signature|digest|hash|nonce|usage|token_usage|prompt_tokens|completion_tokens|total_tokens|count|total|len|length|size|offset|cursor|next|prev|seq|sequence|index|created|created_at|createdat|updated|updated_at|timestamp|ts|time|date|uuid|guid|source|target|from|to|channel|topic|queue|subject|sender|receiver|author|user|username|app|app_id|client|client_id|device|platform|os|browser|trace|span|parent|request|logprobs|done|success|ok|metadata|extra|ext|extensions|context)$/i;
/** id 类后缀：snake_case `_id` 与 camelCase `Id` */
const META_ID_SUFFIX = /(^|_)id$/i;
const META_CAMEL_ID = /Id$/;

/** 常见正文字段名（路径最后一段），命中给更高优先级 */
const CONTENT_SEGMENT = /^(content|text|result|answer|output|output_text|reply|response|completion|generated_text|chunk|delta|token|word|sentence|full_text|fulltext|value|body|payload|data|message|msg|reasoning_content|thinking|thought|content_text)$/i;
/** 已知协议的完整正文路径，最高优先级 */
const KNOWN_CONTENT_PATHS = new Set([
  'choices[].delta.content',
  'choices[].message.content',
  'choices[].text',
  'delta.text',
  'delta.content',
  'delta',
  'candidates[].content.parts[].text',
]);

function looksLikeJson(value: string): boolean {
  const trimmed = value.trim();
  return (trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pathSegments(path: string): string[] {
  return path.split(/[.[\]]+/).filter(Boolean);
}

/** 路径任一段是元信息 → 整条路径排除 */
function isMetaPath(path: string): boolean {
  return pathSegments(path).some((segment) => (
    META_SEGMENT.test(segment) || META_ID_SUFFIX.test(segment) || META_CAMEL_ID.test(segment)
  ));
}

/** 值本身不像正文：空 / 控制词 / 数字 / UUID / hex / 日期 / URL / data URI */
function isJunkValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (CONTROL_VALUES.test(trimmed)) return true;
  if (/^\d+([.,]\d+)?$/.test(trimmed)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) return true;
  if (/^[0-9a-f]{8,}$/i.test(trimmed)) return true;
  if (/^\d{4}-\d{2}-\d{2}([T\s]|$)/.test(trimmed)) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^data:[a-z]+\//i.test(trimmed)) return true;
  return false;
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const CJK_PUNCT = /[，。、；：？！…—·「」『』《》（）【】]/;
const ASCII_PUNCT = /[.,;:?!'"()-]/;

/**
 * 「读起来像不像人话」，0~1。与字段名完全无关，只看字符构成：
 * - 中日韩文字、空白、标点加分（正文几乎必然带这些）
 * - 连续长串无分隔的标识符/随机串扣分（id、token、base64 的典型特征）
 * - 纯 ASCII 字母且无空格的长串略扣（更像枚举名/标识符而非句子）
 */
function textLikeness(values: string[]): number {
  const sample = values.join('').slice(0, 4000);
  if (!sample) return 0;
  // 样本太短时字符构成没有统计意义，返回中性值，交给其他证据判断
  if (sample.length < 8) return 0.5;

  let cjk = 0;
  let space = 0;
  let punct = 0;
  let letters = 0;
  for (const char of sample) {
    if (CJK.test(char)) cjk += 1;
    else if (/\s/.test(char)) space += 1;
    else if (CJK_PUNCT.test(char) || ASCII_PUNCT.test(char)) punct += 1;
    else if (/[a-zA-Z]/.test(char)) letters += 1;
  }

  const total = sample.length;
  const proseRatio = (cjk + space + punct) / total;
  // 标识符/随机串：连续 12+ 个字母数字下划线，中间无空格
  const runs = sample.match(/[A-Za-z0-9_-]{12,}/g) ?? [];
  const runRatio = runs.reduce((sum, run) => sum + run.length, 0) / total;

  let score = proseRatio * 1.6;
  if (cjk > 0) score += 0.4;
  if (space > 0) score += 0.2;
  if (punct > 0) score += 0.15;
  if (letters > 0 && space === 0 && cjk === 0) score -= 0.25;
  score -= runRatio * 0.9;
  return Math.max(0, Math.min(1, score));
}

function scanFrame(event: SseConcatEvent): FrameScan {
  const body = event.body;
  const trimmed = body.trim();
  const base = { eventName: event.eventName, body };
  if (!trimmed || trimmed === '[DONE]' || CONTROL_EVENT_NAMES.test(event.eventName.trim())) {
    return { ...base, control: true, json: false };
  }
  if (!looksLikeJson(body)) return { ...base, control: false, json: false };

  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return { ...base, control: true, json: false }; }

  // type 为控制类型（message_stop / response.output_text.done …）→ 整帧控制
  if (isRecord(parsed) && typeof parsed.type === 'string' && CONTROL_JSON_TYPES.test(parsed.type)) {
    return { ...base, control: true, json: true, value: parsed };
  }
  // 根节点带 error 字段 → 错误帧，不参与正文拼接
  if (isRecord(parsed) && parsed.error !== undefined && parsed.error !== null) {
    return { ...base, control: true, json: true, value: parsed };
  }
  return { ...base, control: false, json: true, value: parsed };
}

/** 评估一个文本叶子：全是垃圾值 → 不是正文候选；否则按证据打分 */
function scoreLeaf(path: string, values: (string | undefined)[], jsonFrames: number): Leaf | undefined {
  const meaningful = values.filter((value): value is string => value !== undefined && !isJunkValue(value));
  if (!meaningful.length) return undefined;

  const distinct = new Set(meaningful.map((value) => value.trim()));
  const total = meaningful.reduce((sum, value) => sum + value.length, 0);

  // —— 证据（与字段名无关）——
  const like = textLikeness(meaningful); // 值读起来像不像人话
  const variation = Math.min(1, distinct.size / meaningful.length); // 值是否逐帧在变
  const coverage = meaningful.length / jsonFrames; // 多少帧带这个字段
  const lengthScore = Math.min(1, Math.log10(total + 1) / 4); // 文本总量
  let evidence = like * 0.3 + variation * 0.35 + coverage * 0.2 + lengthScore * 0.15;

  // 流式正文必然逐帧变化（增量）或逐帧变长（累积），两者都意味着 distinct > 1。
  // 多帧取值完全相同 → 这是配置/元信息字段，结构性否决（不是启发式猜测）。
  if (meaningful.length >= 2 && distinct.size === 1) evidence *= 0.2;

  // —— 字段名只做最后平局决胜：证据差 <0.001 时才起作用 ——
  const last = pathSegments(path).pop() ?? '';
  const nameBonus = KNOWN_CONTENT_PATHS.has(path) ? 1000 : CONTENT_SEGMENT.test(last) ? 600 : 0;
  const metaPenalty = isMetaPath(path) ? 1000 : 0;

  return { path, values, score: evidence * 1e6 + nameBonus - metaPenalty };
}

/**
 * 结构对齐递归：nodes 是「各帧在同一路径上的取值」。
 * - 全部是字符串 → 叶子候选
 * - 全部是对象 → 逐字段递归，取最优叶子
 * - 全部是数组 → 按下标对齐后递归，取最优叶子
 * - 类型不一致 → 该路径无法对齐
 */
function align(nodes: unknown[], path: string, depth: number, jsonFrames: number): Leaf | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const present = nodes.filter((node) => node !== undefined && node !== null);
  if (!present.length) return undefined;

  if (present.every((node) => typeof node === 'string')) {
    return scoreLeaf(path, nodes.map((node) => (typeof node === 'string' ? node : undefined)), jsonFrames);
  }

  let best: Leaf | undefined;
  const consider = (leaf: Leaf | undefined): void => {
    if (leaf && (!best || leaf.score > best.score)) best = leaf;
  };

  if (present.every(isRecord)) {
    const keys: string[] = [];
    for (const node of present) {
      for (const key of Object.keys(node)) if (!keys.includes(key)) keys.push(key);
    }
    for (const key of keys) {
      consider(align(nodes.map((node) => (isRecord(node) ? node[key] : undefined)), path ? `${path}.${key}` : key, depth + 1, jsonFrames));
    }
    return best;
  }

  if (present.every(Array.isArray)) {
    const maxLength = present.reduce((max, node) => Math.max(max, (node as unknown[]).length), 0);
    // 同一路径在多个下标都出现（如 n>1 的 choices）时逐帧合并，否则只取首个下标会丢正文
    const byPath = new Map<string, (string | undefined)[]>();
    for (let index = 0; index < maxLength; index += 1) {
      const leaf = align(nodes.map((node) => (Array.isArray(node) ? node[index] : undefined)), path ? `${path}[]` : '[]', depth + 1, jsonFrames);
      if (!leaf) continue;
      const merged = byPath.get(leaf.path);
      if (!merged) { byPath.set(leaf.path, [...leaf.values]); continue; }
      for (let i = 0; i < leaf.values.length; i += 1) {
        const value = leaf.values[i];
        if (value === undefined) continue;
        merged[i] = merged[i] === undefined ? value : merged[i] + value;
      }
    }
    for (const [leafPath, values] of byPath) consider(scoreLeaf(leafPath, values, jsonFrames));
    return best;
  }

  return undefined;
}

/**
 * 识别「累积快照流」：每帧内容是截至当前的完整正文（"你" → "你好" → "你好呀"），
 * 而不是增量片段（"你" → "好" → "呀"）。前者若按增量连接会重复输出，只取最后一帧。
 *
 * 判据：至少 2 帧、每个非空帧都是前一个非空帧的前缀且严格变长。
 * 空帧（如首帧 content:""）跳过，不打断累积关系。
 */
function isCumulative(chunks: string[]): boolean {
  const values = chunks.filter((chunk) => chunk.length > 0);
  if (values.length < 2) return false;
  for (let i = 1; i < values.length; i += 1) {
    const prev = values[i - 1]!;
    const curr = values[i]!;
    if (curr.length <= prev.length || !curr.startsWith(prev)) return false;
  }
  return true;
}

/**
 * 生成拼接结果。
 * - view='text'：结构对齐选出正文叶子后逐帧取值，跳过控制帧；提不出正文时回退为 raw
 * - view='raw'：原样连接 data
 * - view='frames'：还原规范 SSE，结果固定为 raw 视图标注（调用方据此不高亮增量）
 */
export function concatSse(events: SseConcatEvent[], view: SseConcatView): SseConcatResult {
  if (view === 'frames') {
    const text = events
      .flatMap((event) => [`event: ${event.eventName}`, ...event.body.split('\n').map((line) => `data: ${line}`), '', ''])
      .join('\n');
    return { text, view: 'raw', extracted: 0, skipped: 0, cumulative: false };
  }

  const rawText = events.map((event) => event.body).join('');
  if (view === 'raw') {
    return { text: rawText, view: 'raw', extracted: 0, skipped: 0, cumulative: false };
  }

  const scans = events.map(scanFrame);
  const jsonScans = scans.filter((scan) => scan.json && !scan.control);
  const leaf = jsonScans.length ? align(jsonScans.map((scan) => scan.value), '', 0, jsonScans.length) : undefined;

  let extracted = 0;
  let skipped = 0;
  const chunks: string[] = [];
  let cursor = 0;
  for (const scan of scans) {
    if (scan.control) { skipped += 1; continue; }
    if (!scan.json) { chunks.push(scan.body); continue; } // 非 JSON 的纯文本增量
    const value = leaf?.values[cursor];
    cursor += 1;
    if (value === undefined) { skipped += 1; continue; }
    if (value.trim() && CONTROL_VALUES.test(value.trim())) { skipped += 1; continue; }
    chunks.push(value);
    extracted += 1;
  }

  // 一帧正文都没提出来：退回原始连接，至少让用户看到内容而不是空白。
  if (!chunks.length) {
    return { text: rawText, view: 'raw', extracted: 0, skipped, cumulative: false };
  }

  const cumulative = isCumulative(chunks);
  const nonEmpty = chunks.filter((chunk) => chunk.length > 0);
  const text = cumulative ? (nonEmpty[nonEmpty.length - 1] ?? '') : chunks.join('');
  return { text, view: extracted > 0 ? 'text' : 'raw', extracted, skipped, cumulative, path: leaf?.path };
}
