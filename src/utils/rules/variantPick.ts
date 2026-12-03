/**
 * 变体选择：给定请求上下文，挑出该用哪个响应变体。
 *
 * 规则：
 * 1. 跳过 open=false 的变体；
 * 2. 按数组顺序取**第一个**条件满足的变体（防火墙式，先到先得）；
 * 3. 无条件变体永远命中，所以放在后面就是兜底；
 * 4. 一个都不命中 → 返回 undefined（调用方决定是放行还是用默认）。
 *
 * 为什么是「第一个满足」而不是「最后一个」：与规则列表本身的语义一致
 * （getMatchedInterface 也是 find 第一个），两处行为统一才不会让人猜。
 */
import type { ResponseVariant } from '../../types';
import { matchFilters, type FilterSubject } from './filter';

export function pickVariant(
  variants: ResponseVariant[] | undefined,
  subject: FilterSubject,
): ResponseVariant | undefined {
  if (!variants?.length) return undefined;
  for (const variant of variants) {
    if (variant.open === false) continue;
    if (!variant.conditions?.length) return variant;
    if (matchFilters(variant.conditions, subject, variant.conditionMode ?? 'all')) return variant;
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
