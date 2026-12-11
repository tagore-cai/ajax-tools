/**
 * 响应变体：读取时补齐、写入时收敛。
 *
 * 语义（2026-12 定稿，全仓唯一）：
 *   一条规则 =「什么时候管」（规则级 filters）+「返回什么」（一张响应表）
 *   响应表从上往下 = 优先级从高到低；**最后一项是兜底**（无条件、不可删、不可移）。
 *   规则级扁平字段（responseText / language / binaryKey ...）只是**老数据的读取入口**：
 *   没有 responses 时由 normalizeRule() 造出兜底变体，之后真相只有一个——变体数组。
 *
 * 为什么不再写 flattenRule：它把 responses[0] 镜像回扁平字段，而兜底现在钉在**最后**，
 * 镜像必然错位；两套字段各自被编辑就是「改 A 看到 B」的静默失效。所以宁可删掉同步，
 * 让扁平字段只读。
 */
import type { DefaultInterfaceObject, RequestVariant, ResponseStrategy, ResponseVariant } from '../../types';
import { VARIANT_FILTER_FIELDS } from './filter';

/** 生成变体 id（不依赖 crypto.randomUUID：注入脚本环境不一定有） */
export function newVariantId(): string {
  return 'v-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

/**
 * 老数据/新变体的策略推断：合法 JSON = 静态短路，否则 = 脚本基于真实。
 * 空响应体刻意返回 undefined —— 它表示「没有响应内容」，应放行真实请求，
 * 不能被当成静态短路（否则「只改状态码」这类规则会吞掉真实 body）。
 */
export function inferResponseStrategy(responseText: string | undefined): ResponseStrategy | undefined {
  const text = (responseText ?? '').trim();
  if (!text) return undefined;
  try {
    JSON.parse(text);
    return 'static';
  } catch {
    return 'script-real';
  }
}

/** 判断规则是否配了老的请求改写扁平字段（用于归一化成请求变体） */
export function hasLegacyRequestRewrite(rule: Partial<DefaultInterfaceObject>): boolean {
  return !!(rule.replacementUrl || rule.replacementMethod || rule.headers || rule.requestPayloadText);
}

/** 由老的规则级请求改写字段造一条请求变体（扁平字段保留只读，不删除） */
function defaultRequestVariant(rule: Partial<DefaultInterfaceObject>): RequestVariant {
  return {
    id: newVariantId(),
    name: '',
    open: true,
    conditions: [],
    conditionMode: 'all',
    replacementUrl: rule.replacementUrl ?? '',
    replacementMethod: rule.replacementMethod ?? '',
    headers: rule.headers ?? '',
    requestPayloadText: rule.requestPayloadText ?? '',
  };
}

/** 一个「无条件变体」：命中规则后直接返回，即响应表的兜底行 */
export function defaultVariant(rule: Partial<DefaultInterfaceObject> = {}): ResponseVariant {
  const declared = rule.strategy as ResponseStrategy | undefined;
  const inferred: ResponseStrategy | undefined = declared ?? inferResponseStrategy(rule.responseText);
  return {
    id: newVariantId(),
    name: '',
    open: true,
    conditions: [],
    conditionMode: 'all',
    responseText: rule.responseText ?? '',
    ...(rule.bodyMode ? { bodyMode: rule.bodyMode } : {}),
    language: rule.language ?? 'json',
    ...(rule.streamKind ? { streamKind: rule.streamKind } : {}),
    ...(rule.sseKeepOpen !== undefined ? { sseKeepOpen: rule.sseKeepOpen } : {}),
    ...(rule.binaryKey ? { binaryKey: rule.binaryKey } : {}),
    ...(rule.binaryMeta ? { binaryMeta: rule.binaryMeta } : {}),
    ...(inferred ? { strategy: inferred } : {}),
  };
}

/**
 * 这段文本是「响应头」还是「请求头覆写」？
 *
 * 老版本的 rule.headers 被请求阶段和响应阶段同时读（见 docs/headers-semantics.md），
 * 但两边要求的格式互斥：请求头是 JSON（引擎按 JSON.parse 取值），响应头是 `k: v` 多行。
 * 所以「能按行解析出 k: v 且不是 JSON」= 用户当初写的是响应头，读时搬到兜底变体上。
 * 反过来 JSON 形式的一定是请求头意图，原样留在 rule.headers。
 */
function looksLikeHeaderLines(text: string): boolean {
  const src = text.trim();
  if (!src) return false;
  try {
    JSON.parse(src);
    return false;
  } catch {
    /* 不是 JSON，继续按 k: v 判断 */
  }
  return src.split(/\r?\n/).some((line) => /^\s*[^:\s]+:\s*\S/.test(line));
}

/**
 * 变体条件清洗：去掉字段白名单外的行。
 * 典型存量问题：status 条件被配在变体上——变体在**请求阶段**求值，那时拿不到状态码，
 * 于是 eq 恒不命中（该变体永远死）、neq 恒命中（该变体永远抢）。留着比删掉更糟。
 */
/**
 * 返回**同一个数组引用**当且仅当没有任何行被剔除。
 *
 * 不能无条件 `filter()`：`normalizeRule` 会在 computed（RuleItem 的 variants）里被调用，
 * 而 computed 里给响应式属性赋新数组 = 触发失效 = 重新计算 = 再赋新数组 —— 主线程死循环，
 * 表现为侧栏页面永远加载不完（DOMContentLoaded 都不触发）。
 */
function sanitizeConditions(rows: ResponseVariant['conditions']): ResponseVariant['conditions'] {
  const kept = (rows ?? []).filter((row) => VARIANT_FILTER_FIELDS.includes(row.field));
  return kept.length === (rows?.length ?? 0) ? (rows as ResponseVariant['conditions']) : kept;
}

/**
 * 归一化：保证任何规则都有非空的 responses 数组，并把已配置的兜底放到最后。
 *
 * 幂等：已经规范的数据原样返回（顺序不变时不重建数组，避免无谓的响应式触发）。
 * 关键：结果**写回原对象**，否则每次调用生成新变体 id，视图层与写操作对不上。
 */
export function normalizeRule<T extends Partial<DefaultInterfaceObject>>(rule: T): T & { responses: ResponseVariant[] } {
  const attached = rule as T & { responses: ResponseVariant[] };

  // ── 双通道：请求侧归一化（在 response 分支之前，两个分支都要经过） ──
  // 通道开关缺省推断：老数据无字段时，有请求改写扁平字段 → 请求通道开，否则关。
  if (attached.requestModifyOn === undefined) attached.requestModifyOn = hasLegacyRequestRewrite(rule);
  if (attached.responseModifyOn === undefined) attached.responseModifyOn = true;
  if (!Array.isArray(attached.requestVariants)) {
    attached.requestVariants = hasLegacyRequestRewrite(rule)
      ? [defaultRequestVariant(rule)]
      : [];
  }
  for (const variant of attached.requestVariants) {
    if (!Array.isArray(variant.conditions)) variant.conditions = [];
    const kept = sanitizeConditions(variant.conditions);
    if (kept !== variant.conditions) variant.conditions = kept;
  }

  if (!Array.isArray(attached.responses) || !attached.responses.length) {
    const fallback = defaultVariant(rule);
    // 兜底永远无条件：规则级 filters 的职责是「什么时候管」，不搬到变体上
    fallback.conditions = [];
    fallback.conditionMode = 'all';
    // 老数据的规则级状态码 → 兜底变体自己的状态码（下游只读变体）
    if (rule.replacementStatusCode) fallback.statusCode = rule.replacementStatusCode;
    // 老数据里被误标成「响应头」的 rule.headers → 兜底变体的 responseHeaders
    if (rule.headers && looksLikeHeaderLines(rule.headers)) fallback.responseHeaders = rule.headers;
    attached.responses = [fallback];
    return attached;
  }

  const rows = attached.responses;
  for (const variant of rows) {
    if (!Array.isArray(variant.conditions)) variant.conditions = [];
    const kept = sanitizeConditions(variant.conditions);
    // 只在真的剔除了行时才写：见 sanitizeConditions 的注释
    if (kept !== variant.conditions) variant.conditions = kept;
    // 策略缺省：按响应体内容推断（JSON→static，脚本→script-real，空→不写）
    if (!variant.strategy) {
      const strategy = inferResponseStrategy(variant.responseText);
      if (strategy) variant.strategy = strategy;
    }
  }

  // 只把已配置的兜底放到最后；空白占位行保持原位，避免逐条配置时下方行突然跳到上面。
  // 条件变体的优先级由 pickVariant 按数组顺序扫描，无条件空行不需要被整体分组。
  let fallbackIndex = -1;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const variant = rows[index];
    if (variant && !variant.conditions.length && hasVariantContent(variant)) {
      fallbackIndex = index;
      break;
    }
  }
  if (fallbackIndex >= 0 && fallbackIndex !== rows.length - 1) {
    const fallback = rows[fallbackIndex];
    if (fallback) attached.responses = [...rows.filter((_, index) => index !== fallbackIndex), fallback];
  }
  return attached;
}

/** 批量归一化一个分组列表（storage 读取 / 消息同步的唯一入口） */
export function normalizeRules<T extends Partial<DefaultInterfaceObject>>(rules: T[]): Array<T & { responses: ResponseVariant[] }> {
  return (rules ?? []).map((rule) => normalizeRule(rule));
}

/** 该变体是否无条件（没有条件 = 永远命中，必须排在最后） */
export function isFallbackVariant(variant: ResponseVariant): boolean {
  return !variant.conditions?.length;
}

/**
 * 变体有没有「可生效的内容」。三选一即可：响应体、二进制文件、状态码覆写。
 *
 * 状态码必须算进来：存在「响应体留空、只把 404 伪造成 200」这种规则，
 * 而 `response()` 阶段的全局非 200 改写与 `replacementStatusCode` 都要求先命中一条规则。
 * 只认响应体的话这类规则会被判成「还没配置」，整条规则直接不生效。
 */
export function hasVariantContent(variant: ResponseVariant): boolean {
  return !!(variant.bodyMode === 'replace' || variant.responseText?.length || variant.binaryKey || variant.statusCode?.trim() || variant.responseHeaders?.trim());
}

/**
 * 有效兜底 = **最后一个「无条件且有内容」**的变体 id，没有则空串。
 *
 * 为什么优先「有内容」：老 UI 的「添加变体」push 的是无条件空行，存量里普遍存在
 * [有内容的行, 空行]。若兜底只看「无条件」，空行会抢走兜底位、有内容的行变哑 ——
 * 用户只是加了个分支，原来配好的 mock 就不生效了。
 *
 * 但内容不是**必需条件**（否则「只改请求 URL / 方法 / 头 / 体」「只把 404 伪造成 200」
 * 这类响应体留空的规则会被判成未配置、整条不生效）。所以是两轮判定，与 variantPick 同源。
 */
export function effectiveFallbackId(variants: ResponseVariant[] | undefined): string {
  let lastUnconditional = '';
  for (let index = (variants?.length ?? 0) - 1; index >= 0; index -= 1) {
    const variant = variants![index];
    if (variant.open === false) continue;
    if (variant.conditions?.length) continue;
    // 与 variantPick 的两轮判定保持同源：先找「有内容」的，退而求其次取最后一个无条件的
    if (hasVariantContent(variant)) return variant.id;
    if (!lastUnconditional) lastUnconditional = variant.id;
  }
  return lastUnconditional;
}

/** 规则里所有变体引用的 binaryKey（删除 IDB 记录前判断是否还有别处引用） */
export function binaryKeysOf(rule: Partial<DefaultInterfaceObject>): string[] {
  const keys = new Set<string>();
  for (const variant of rule.responses ?? []) {
    if (variant.binaryKey) keys.add(variant.binaryKey);
  }
  if (rule.binaryKey) keys.add(rule.binaryKey);
  return [...keys];
}
