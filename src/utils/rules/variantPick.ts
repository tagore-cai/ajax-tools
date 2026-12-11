/**
 * 变体选择：给定请求上下文，挑出该用哪个响应。
 *
 * 语义（响应表从上往下 = 优先级从高到低）：
 * 1. 先扫**条件变体**，按数组顺序取第一个条件满足的（命中即停，后面的不再执行）；
 * 2. 全都不满足，才用**兜底**——数组里最后一个「无条件且有内容」的、且开启的变体；
 * 3. 连兜底都没有（或被关掉）→ 返回 undefined，调用方放行真实请求。
 *
 * 为什么兜底要单独扫、而不是在循环里「遇到无条件就返回」：
 * 早期实现是后者，而「添加变体」把新变体推到数组末尾，兜底恰好排在第一位 →
 * 第一个无条件变体永远命中，**所有条件变体永久不可达**（变体分流功能实际是死的）。
 * 把兜底从顺序里摘出来，数据顺序怎么排都不会让条件变体失效。
 */
import type { RequestVariant, ResponseVariant } from '../../types';
import { matchFilters, type FilterSubject } from './filter';
import { hasVariantContent } from './variant';

export function pickVariant(
  variants: ResponseVariant[] | undefined,
  subject: FilterSubject,
): ResponseVariant | undefined {
  if (!variants?.length) return undefined;
  for (const variant of variants) {
    if (variant.open === false) continue;
    if (!variant.conditions?.length) continue;
    if (matchFilters(variant.conditions, subject, variant.conditionMode ?? 'all')) return variant;
  }
  // 兜底分两轮：
  // 1. 优先最后一个「无条件且有内容」的行 —— 老 UI 的「添加变体」push 无条件空行，
  //    存量里普遍是 [有内容的行, 空行]，按这个顺序取才不会被空行抢位；
  // 2. 全都没有内容时，退回最后一个无条件行（不管内容）。
  //    这一层不能省：存在「只改请求（URL / 方法 / 头 / 体）、响应体留空」的规则，
  //    以及「只把 404 伪造成 200、响应体留空」的规则 —— 它们必须先命中规则，
  //    request() / response() 才有机会执行；判成「未配置」会让整条规则静默失效。
  let lastUnconditional: ResponseVariant | undefined;
  for (let index = variants.length - 1; index >= 0; index -= 1) {
    const variant = variants[index];
    if (!variant || variant.open === false) continue;
    if (variant.conditions?.length) continue;
    if (hasVariantContent(variant)) return variant;
    if (!lastUnconditional) lastUnconditional = variant;
  }
  return lastUnconditional;
}

/**
 * 请求变体选择：与响应变体同源的条件求值，但兜底更简单。
 * 请求变体没有「内容」概念（任何一条开启的无条件变体都是合法兜底），
 * 所以兜底只取最后一个开启的无条件行，不挑「有内容」的。
 * 条件变体按数组顺序取第一个命中的。
 */
export function pickRequestVariant(
  variants: RequestVariant[] | undefined,
  subject: FilterSubject,
): RequestVariant | undefined {
  if (!variants?.length) return undefined;
  for (const variant of variants) {
    if (variant.open === false) continue;
    if (!variant.conditions?.length) continue;
    if (matchFilters(variant.conditions, subject, variant.conditionMode ?? 'all')) return variant;
  }
  let lastUnconditional: RequestVariant | undefined;
  for (let index = variants.length - 1; index >= 0; index -= 1) {
    const variant = variants[index];
    if (!variant || variant.open === false) continue;
    if (variant.conditions?.length) continue;
    if (!lastUnconditional) lastUnconditional = variant;
  }
  return lastUnconditional;
}

/** 该规则的变体里是否有条件变体（用于列表提示「这是分流规则」） */
export function hasConditionalVariants(variants: ResponseVariant[] | undefined): boolean {
  return (variants ?? []).some((variant) => (variant.conditions?.length ?? 0) > 0);
}

/** 条件文本摘要：给行头/变体头显示「query.id 等于 999」这类短标签 */
export function conditionSummary(variant: ResponseVariant, label: (row: { field: string; op: string; value: string; key?: string }) => string): string {
  if (!variant.conditions?.length) return '';
  return variant.conditions.map((row) => label(row)).join(' · ');
}
