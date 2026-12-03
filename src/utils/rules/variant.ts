/**
 * 响应变体：读取时补齐、写入时收敛。
 *
 * 设计取舍：不写一次性迁移脚本。
 * 老数据只有单响应的扁平字段（responseText / language / binaryKey / filters），
 * 如果在升级时批量改写 storage，一旦逻辑有偏差就是不可逆的数据损坏。
 * 改为「读时归一化」——normalizeRule() 把扁平字段包装成 responses[0]，
 * 调用方拿到的永远是变体数组；写回时只写 responses，扁平字段保留作兼容兜底。
 * 这样：老数据零迁移即可用，新数据是干净的结构，回滚也只是不读 responses。
 */
import type { DefaultInterfaceObject, ResponseVariant } from '../../types';

/** 生成变体 id（不依赖 crypto.randomUUID：注入脚本环境不一定有） */
export function newVariantId(): string {
  return 'v-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

/** 一个「默认变体」：无条件下命中，等价于改造前的单响应行为 */
export function defaultVariant(rule: Partial<DefaultInterfaceObject> = {}): ResponseVariant {
  return {
    id: newVariantId(),
    name: '',
    open: true,
    conditions: [],
    conditionMode: 'all',
    responseText: rule.responseText ?? '',
    language: rule.language ?? 'json',
    ...(rule.streamKind ? { streamKind: rule.streamKind } : {}),
    ...(rule.sseKeepOpen !== undefined ? { sseKeepOpen: rule.sseKeepOpen } : {}),
    ...(rule.binaryKey ? { binaryKey: rule.binaryKey } : {}),
    ...(rule.binaryMeta ? { binaryMeta: rule.binaryMeta } : {}),
  };
}

/**
 * 归一化：保证任何规则都有非空的 responses 数组。
 * 老数据（无 responses）→ 用扁平字段造一个默认变体，原 filters 成为它的条件。
 * 幂等：已经是新结构的规则原样返回。
 */
export function normalizeRule<T extends Partial<DefaultInterfaceObject>>(rule: T): T & { responses: ResponseVariant[] } {
  if (Array.isArray(rule.responses) && rule.responses.length) {
    return rule as T & { responses: ResponseVariant[] };
  }
  const first = defaultVariant(rule);
  // 老数据的规则级条件，语义上就是「这条响应什么时候生效」→ 落到变体条件
  if (rule.filters?.length) {
    first.conditions = rule.filters.map((row) => ({ ...row }));
    first.conditionMode = rule.filterMode === 'any' ? 'any' : 'all';
  }
  // 关键：把结果**写回原对象**。否则每次调用都生成新的变体 id，
  // 视图层拿到的 id 与写操作时的 id 对不上，事件里传的 id 就 find 不到。
  const attached = rule as T & { responses: ResponseVariant[] };
  attached.responses = [first];
  return attached;
}

/** 批量归一化一个分组列表（storage 读取 / 消息同步的唯一入口） */
export function normalizeRules<T extends Partial<DefaultInterfaceObject>>(rules: T[]): Array<T & { responses: ResponseVariant[] }> {
  return (rules ?? []).map((rule) => normalizeRule(rule));
}

/**
 * 收敛：把变体数组的「第一个」回写到扁平字段，供仍读扁平字段的旧代码路径使用。
 * 只写一次，避免两套字段长期不一致。
 */
export function flattenRule(rule: DefaultInterfaceObject): DefaultInterfaceObject {
  const first = rule.responses?.[0];
  if (!first) return rule;
  rule.responseText = first.responseText;
  rule.language = first.language;
  if (first.streamKind) rule.streamKind = first.streamKind;
  else delete rule.streamKind;
  if (first.sseKeepOpen !== undefined) rule.sseKeepOpen = first.sseKeepOpen;
  if (first.binaryKey) rule.binaryKey = first.binaryKey;
  else delete rule.binaryKey;
  if (first.binaryMeta) rule.binaryMeta = first.binaryMeta;
  else delete rule.binaryMeta;
  return rule;
}

/** 该变体是否可作为兜底（没有条件 = 永远命中） */
export function isFallbackVariant(variant: ResponseVariant): boolean {
  return !variant.conditions?.length;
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
