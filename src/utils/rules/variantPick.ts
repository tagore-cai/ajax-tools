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
import type { ResponseVariant } from '../../types';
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
  // 兜底：最后一个「无条件且有内容」的行。空行是「还没配置」，不是「返回空」，
  // 所以它不参与匹配 —— 见 variant.ts 的 effectiveFallbackId 注释。
  for (let index = variants.length - 1; index >= 0; index -= 1) {
    const variant = variants[index];
    if (!variant || variant.open === false) continue;
    if (variant.conditions?.length) continue;
    if (hasVariantContent(variant)) return variant;
  }
  return undefined;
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
