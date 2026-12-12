/**
 * SSE 捕获事件的「拼接结果」。
 *
 * 捕获链路给到面板的 SseEvent.body 已经是解析后的 data 内容（不含 `data:` 前缀），
 * 因此三种视图都只消费 body / eventName，不再做 SSE 分帧解析。
 *
 * 视图：
 * - raw：每帧 data 独占一行，按到达顺序排列（帧边界必须可见，否则 JSON 帧首尾相连读不出来）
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

export type SseConcatView = 'text' | 'raw' | 'frames' | 'final';

export interface SseConcatResult {
  /** 拼接后的正文 */
  text: string;
  /** 实际采用的视图（text / final 视图没有可提取增量时回退为 raw） */
  view: Exclude<SseConcatView, 'frames'>;
  /** text 视图下提取到正文的帧数 */
  extracted: number;
  /** text 视图下被跳过的控制帧数（delta / done / error / ping 等） */
  skipped: number;
  /** 是否识别为「累积快照流」（每帧是截至当前的完整正文，只取最后一帧） */
  cumulative: boolean;
  /** text 视图实际采用的正文路径，如 `result` / `choices[].delta.content`；未识别时为空 */
  path?: string;
  /**
   * 保留原始 JSON 结构的完整帧：把拼接后的正文写回正文路径后重新序列化。
   * 如 `{"result":"不当。原告的诉讼请\n求…"}` —— 换行/制表符以 `\n` `\t` 字面可见，
   * 空格原样保留，便于逐字符核对；纯文本流或结构不可写回时为空。
   */
  fullFrame?: string;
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

/** 正文叶子在原始 JSON 里的一个具体写入位置 */
interface LeafPart {
  /** 具体路径段：对象键为字符串，数组下标为数字 */
  segments: (string | number)[];
  /** 与输入节点一一对应的取值（该帧缺该字段时为 undefined） */
  values: (string | undefined)[];
}

/** 对齐递归得到的文本叶子候选 */
interface Leaf {
  /** 结构路径，如 `choices[].delta.content` */
  path: string;
  /** 与输入节点一一对应的取值（该帧缺该字段时为 undefined） */
  values: (string | undefined)[];
  score: number;
  /** 构成该叶子的具体写入位置；数组多下标合并时会有多个 */
  parts: LeafPart[];
}

const MAX_DEPTH = 8;

/** 控制事件名 */
const CONTROL_EVENT_NAMES =
  /^(message_start|message_stop|content_block_start|content_block_stop|ping|pong|heartbeat|done|close|closed|error|end|finish)$/i;
/** JSON 里 type 的控制后缀，兼容 `response.output_text.done` 这类带命名空间的写法 */
const CONTROL_JSON_TYPES =
  /(^|[._-])(start|stop|done|end|close|closed|finish|finished|complete|completed|ping|pong|heartbeat|error|failed|abort|aborted)$/i;

/** 值为这些词时是控制信号而不是正文 */
const CONTROL_VALUES =
  /^\[?done\]?$|^(end|stop|close|closed|finish|finished|complete|completed|ping|pong|heartbeat|null|undefined|none|ok|success|error|failed|abort|aborted|true|false)$/i;

/**
 * 元信息字段：路径任意一段命中即整条排除。
 * 覆盖 id / 状态 / 协议字段 / 计费字段 / 追踪字段等。
 */
const META_SEGMENT =
  /^(type|event|eventname|event_name|status|state|code|errcode|err_code|reason|error|err|level|action|cmd|command|stage|phase|signal|flag|method|url|uri|path|host|port|ip|mime|content_type|contenttype|encoding|charset|locale|lang|currency|unit|object|model|role|name|version|system_fingerprint|fingerprint|signature|digest|hash|nonce|usage|token_usage|prompt_tokens|completion_tokens|total_tokens|count|total|len|length|size|offset|cursor|next|prev|seq|sequence|index|created|created_at|createdat|updated|updated_at|timestamp|ts|time|date|uuid|guid|source|target|from|to|channel|topic|queue|subject|sender|receiver|author|user|username|app|app_id|client|client_id|device|platform|os|browser|trace|span|parent|request|logprobs|done|success|ok|metadata|extra|ext|extensions|context)$/i;
/** id 类后缀：snake_case `_id` 与 camelCase `Id` */
const META_ID_SUFFIX = /(^|_)id$/i;
const META_CAMEL_ID = /Id$/;

/** 常见正文字段名（路径最后一段），命中给更高优先级 */
const CONTENT_SEGMENT =
  /^(content|text|result|answer|output|output_text|reply|response|completion|generated_text|chunk|delta|token|word|sentence|full_text|fulltext|value|body|payload|data|message|msg|reasoning_content|thinking|thought|content_text)$/i;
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
  return pathSegments(path).some(
    (segment) => META_SEGMENT.test(segment) || META_ID_SUFFIX.test(segment) || META_CAMEL_ID.test(segment),
  );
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
    if (CJK.test(char)) {
      cjk += 1;
    } else if (/\s/.test(char)) {
      space += 1;
    } else if (CJK_PUNCT.test(char) || ASCII_PUNCT.test(char)) {
      punct += 1;
    } else if (/[a-zA-Z]/.test(char)) {
      letters += 1;
    }
  }

  const total = sample.length;
  const proseRatio = (cjk + space + punct) / total;
  // 标识符/随机串：连续 12+ 个字母数字下划线，中间无空格
  const runs = sample.match(/[A-Za-z0-9_-]{12,}/g) ?? [];
  const runRatio = runs.reduce((sum, run) => sum + run.length, 0) / total;

  let score = proseRatio * 1.6;
  if (cjk > 0) {
    score += 0.4;
  }
  if (space > 0) {
    score += 0.2;
  }
  if (punct > 0) {
    score += 0.15;
  }
  if (letters > 0 && space === 0 && cjk === 0) {
    score -= 0.25;
  }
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
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ...base, control: true, json: false };
  }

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
function scoreLeaf(
  path: string,
  values: (string | undefined)[],
  jsonFrames: number,
  parts: LeafPart[],
): Leaf | undefined {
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
  if (meaningful.length >= 2 && distinct.size === 1) {
    evidence *= 0.2;
  }

  // —— 字段名只做最后平局决胜：证据差 <0.001 时才起作用 ——
  const last = pathSegments(path).pop() ?? '';
  const nameBonus = KNOWN_CONTENT_PATHS.has(path) ? 1000 : CONTENT_SEGMENT.test(last) ? 600 : 0;
  const metaPenalty = isMetaPath(path) ? 1000 : 0;

  return { path, values, score: evidence * 1e6 + nameBonus - metaPenalty, parts };
}

/**
 * 结构对齐递归：nodes 是「各帧在同一路径上的取值」。
 * - 全部是字符串 → 叶子候选
 * - 全部是对象 → 逐字段递归，取最优叶子
 * - 全部是数组 → 按下标对齐后递归，取最优叶子
 * - 类型不一致 → 该路径无法对齐
 *
 * `trail` 记录具体路径段（对象键 / 数组下标），用于把拼接结果写回原始结构。
 */
function align(
  nodes: unknown[],
  path: string,
  depth: number,
  jsonFrames: number,
  trail: (string | number)[],
): Leaf | undefined {
  if (depth > MAX_DEPTH) return undefined;
  const present = nodes.filter((node) => node !== undefined && node !== null);
  if (!present.length) return undefined;

  if (present.every((node) => typeof node === 'string')) {
    const values = nodes.map((node) => (typeof node === 'string' ? node : undefined));
    return scoreLeaf(path, values, jsonFrames, [{ segments: trail, values }]);
  }

  let best: Leaf | undefined;
  const consider = (leaf: Leaf | undefined): void => {
    if (leaf && (!best || leaf.score > best.score)) {
      best = leaf;
    }
  };

  if (present.every(isRecord)) {
    const keys: string[] = [];
    for (const node of present) {
      for (const key of Object.keys(node)) {
        if (!keys.includes(key)) {
          keys.push(key);
        }
      }
    }
    for (const key of keys) {
      consider(
        align(
          nodes.map((node) => (isRecord(node) ? node[key] : undefined)),
          path ? `${path}.${key}` : key,
          depth + 1,
          jsonFrames,
          [...trail, key],
        ),
      );
    }
    return best;
  }

  if (present.every(Array.isArray)) {
    const maxLength = present.reduce((max, node) => Math.max(max, (node as unknown[]).length), 0);
    // 同一路径在多个下标都出现（如 n>1 的 choices）时逐帧合并，否则只取首个下标会丢正文
    const byPath = new Map<string, { values: (string | undefined)[]; parts: LeafPart[] }>();
    for (let index = 0; index < maxLength; index += 1) {
      const leaf = align(
        nodes.map((node) => (Array.isArray(node) ? node[index] : undefined)),
        path ? `${path}[]` : '[]',
        depth + 1,
        jsonFrames,
        [...trail, index],
      );
      if (!leaf) continue;
      const merged = byPath.get(leaf.path);
      if (!merged) {
        byPath.set(leaf.path, { values: [...leaf.values], parts: [...leaf.parts] });
        continue;
      }
      for (let i = 0; i < leaf.values.length; i += 1) {
        const value = leaf.values[i];
        if (value === undefined) continue;
        merged.values[i] = merged.values[i] === undefined ? value : merged.values[i] + value;
      }
      merged.parts.push(...leaf.parts);
    }
    for (const [leafPath, entry] of byPath) consider(scoreLeaf(leafPath, entry.values, jsonFrames, entry.parts));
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

/** 单个写入位置上的正文：过滤缺字段与控制词值后，累积流取最后一个非空，增量流直接连接 */
function joinPart(values: (string | undefined)[], cumulative: boolean): string {
  const usable = values.filter(
    (value): value is string => value !== undefined && !(value.trim() && CONTROL_VALUES.test(value.trim())),
  );
  if (cumulative) {
    for (let i = usable.length - 1; i >= 0; i -= 1) {
      if (usable[i]!.length > 0) return usable[i]!;
    }
    return '';
  }
  return usable.join('');
}

/** 沿具体路径段把值写进已解析的结构；任一段不存在或类型不符 → false */
function writeAt(root: unknown, segments: (string | number)[], value: string): boolean {
  if (!segments.length) return false;
  let node: unknown = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (!isRecord(node) && !Array.isArray(node)) return false;
    node = (node as Record<string | number, unknown>)[segments[i] as string | number];
  }
  const last = segments[segments.length - 1]!;
  if (isRecord(node)) {
    if (typeof last !== 'string' || !(last in node)) return false;
    node[last] = value;
    return true;
  }
  if (Array.isArray(node)) {
    if (typeof last !== 'number' || last < 0 || last >= node.length) return false;
    node[last] = value;
    return true;
  }
  return false;
}

/**
 * 以「最后一个贡献正文的帧」为骨架，把各写入位置的拼接正文写回去并重新序列化。
 * 得到的是保留原始 JSON 结构的完整帧：换行/制表符以 `\n` `\t` 字面可见，空格原样保留。
 * 骨架不是 JSON 或路径写不进去时返回 undefined。
 */
function buildFullFrame(skeleton: unknown, leaf: Leaf, cumulative: boolean): string | undefined {
  if (skeleton === undefined || skeleton === null) return undefined;
  let clone: unknown;
  try {
    clone = JSON.parse(JSON.stringify(skeleton));
  } catch {
    return undefined;
  }
  if (!leaf.parts.length) return undefined;
  for (const part of leaf.parts) {
    if (!writeAt(clone, part.segments, joinPart(part.values, cumulative))) return undefined;
  }
  try {
    return JSON.stringify(clone);
  } catch {
    return undefined;
  }
}

/**
 * 生成拼接结果。
 * - view='text'：结构对齐选出正文叶子后逐帧取值，跳过控制帧；提不出正文时回退为 raw
 * - view='raw'：原样连接 data
 * - view='frames'：还原规范 SSE，结果固定为 raw 视图标注（调用方据此不高亮增量）
 * - view='final'：与 text 同一套拼接管线，定位为「成品」——只要有事件就给出完整正文，
 *   供直接复制；调用方据此不展示任何提取/跳过提示
 */
export function concatSse(events: SseConcatEvent[], view: SseConcatView): SseConcatResult {
  if (view === 'frames') {
    const text = events
      .flatMap((event) => [
        `event: ${event.eventName}`,
        ...event.body.split('\n').map((line) => `data: ${line}`),
        '',
        '',
      ])
      .join('\n');
    return { text, view: 'raw', extracted: 0, skipped: 0, cumulative: false };
  }

  const rawText = events.map((event) => event.body).join('');
  if (view === 'raw') {
    // 「原始连接」视图每帧独占一行：JSON 帧直接 join('') 会首尾相连成一坨，
    // 完全看不出帧边界（`{"result":"甲"}{"result":"乙"}`）。
    // 注意与上面的 rawText 区分：那是 text/final 提不出正文时的回退，
    // 面向逐字吐字的纯文本流，插换行会破坏可读性，所以仍然紧贴连接。
    return {
      text: events.map((event) => event.body).join('\n'),
      view: 'raw',
      extracted: 0,
      skipped: 0,
      cumulative: false,
    };
  }

  // text 与 final 共用拼接管线，区别只在调用方如何呈现
  const wanted: 'text' | 'final' = view === 'final' ? 'final' : 'text';

  const scans = events.map(scanFrame);
  const jsonScans = scans.filter((scan) => scan.json && !scan.control);
  const leaf = jsonScans.length
    ? align(
        jsonScans.map((scan) => scan.value),
        '',
        0,
        jsonScans.length,
        [],
      )
    : undefined;

  let extracted = 0;
  let skipped = 0;
  const chunks: string[] = [];
  /** 与 chunks 一一对应的已解析 JSON，用作完整帧的骨架（非 JSON 帧为 undefined） */
  const skeletons: unknown[] = [];
  let cursor = 0;
  for (const scan of scans) {
    if (scan.control) {
      skipped += 1;
      continue;
    }
    if (!scan.json) {
      chunks.push(scan.body);
      skeletons.push(undefined);
      continue;
    } // 非 JSON 的纯文本增量
    const value = leaf?.values[cursor];
    const skeleton = scan.value;
    cursor += 1;
    if (value === undefined) {
      skipped += 1;
      continue;
    }
    if (value.trim() && CONTROL_VALUES.test(value.trim())) {
      skipped += 1;
      continue;
    }
    chunks.push(value);
    skeletons.push(skeleton);
    extracted += 1;
  }

  // 一帧正文都没提出来：退回原始连接，至少让用户看到内容而不是空白。
  if (!chunks.length) {
    return { text: rawText, view: 'raw', extracted: 0, skipped, cumulative: false };
  }

  const cumulative = isCumulative(chunks);
  // 回溯到最后一个「确实含正文」的帧：尾部空帧不贡献正文，
  // 累积流用它作为拼接结果，同时它也是完整帧的骨架。
  let lastIndex = chunks.length - 1;
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    if (chunks[i]!.length > 0) {
      lastIndex = i;
      break;
    }
  }
  const text = cumulative ? (chunks[lastIndex] ?? '') : chunks.join('');
  const fullFrame = leaf ? buildFullFrame(skeletons[lastIndex], leaf, cumulative) : undefined;
  return { text, view: extracted > 0 ? wanted : 'raw', extracted, skipped, cumulative, path: leaf?.path, fullFrame };
}
