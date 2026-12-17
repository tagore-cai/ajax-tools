/**
 * 响应方案（数组名沿用历史的 responses）：读取时保证结构、写入时收敛。
 *
 * 语义（v1.1 定稿，全仓唯一）：
 *   一条规则 =「什么时候管」（匹配范围）+「请求改写」「响应处理」两个分区。
 *   响应处理区是一张**从上往下 = 优先级从高到低**的方案表，按顺序取第一个
 *   启用、已配置、条件满足的方案。没有兜底：无条件方案就是“匹配全部请求”，
 *   由用户显式添加；全空的新行只是占位，不参与匹配。
 *
 * 旧版会在这里为每条规则自动生成兜底变体、并把无条件变体挪到末尾。新模型里
 * 顺序就是优先级，重排会悄悄改变用户配置的语义，所以这两件事都删掉了。
 */
import type { DefaultInterfaceObject, ResponseVariant } from './types';
import { isResponseSchemeConfigured } from './lanes';

/** 生成方案 id（不依赖 crypto.randomUUID：注入脚本环境不一定有） */
export function newVariantId(): string {
  return 'v-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

/** 新建一个空的响应方案：静态 Mock、无条件、未配置（填入内容前不参与匹配） */
export function defaultVariant(patch: Partial<ResponseVariant> = {}): ResponseVariant {
  return {
    id: newVariantId(),
    name: '',
    open: true,
    conditions: [],
    conditionMode: 'all',
    executionMode: 'mock',
    responseText: '',
    language: 'json',
    ...patch,
  };
}

/**
 * 归一化：保证规则上有 responses 数组，并补齐请求/响应方案的 conditions 数组。不生成任何方案。
 *
 * 结果**写回原对象**且保持引用：normalizeRule 会在 computed 里被调用，
 * 无条件换新数组会触发失效 → 重新计算 → 再换新数组的主线程死循环。
 * 旧结构的规则（没有 lanes）不在这里处理，读取入口已按“没有规则”过滤。
 */
export function normalizeRule<T extends Partial<DefaultInterfaceObject>>(
  rule: T,
): T & { responses: ResponseVariant[] } {
  const attached = rule as T & { responses: ResponseVariant[] };
  if (!Array.isArray(attached.responses)) {
    attached.responses = [];
  }
  for (const variant of attached.responses) {
    if (variant && !Array.isArray(variant.conditions)) {
      variant.conditions = [];
    }
  }
  const schemes = attached.lanes?.request?.schemes;
  if (Array.isArray(schemes)) {
    for (const scheme of schemes) {
      if (scheme && !Array.isArray(scheme.conditions)) {
        scheme.conditions = [];
      }
    }
  }
  return attached;
}

/** 批量归一化一个分组列表 */
export function normalizeRules<T extends Partial<DefaultInterfaceObject>>(
  rules: T[],
): Array<T & { responses: ResponseVariant[] }> {
  return (rules ?? []).map((rule) => normalizeRule(rule));
}

/** 响应方案是否有会生效的内容（与引擎同源，见 lanes.ts） */
export function hasVariantContent(variant: Partial<ResponseVariant> | undefined | null): boolean {
  return isResponseSchemeConfigured(variant);
}

/** 规则里所有方案引用的 binaryKey（删除 IDB 记录前判断是否还有别处引用） */
export function binaryKeysOf(rule: Partial<DefaultInterfaceObject>): string[] {
  const keys = new Set<string>();
  for (const variant of rule.responses ?? []) {
    if (variant.binaryKey) {
      keys.add(variant.binaryKey);
    }
  }
  if (rule.binaryKey) {
    keys.add(rule.binaryKey);
  }
  return [...keys];
}
