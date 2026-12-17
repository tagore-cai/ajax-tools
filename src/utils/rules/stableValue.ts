/**
 * 规则/方案对比用的稳定序列化：对象 key 排序，保证同一配置不受 key 顺序影响。
 * `omitConditionIds` 用于忽略条件行 id，只比较条件语义。
 */
export function stableValue(value: unknown, options: { omitConditionIds?: boolean } = {}): string {
  if (Array.isArray(value)) return '[' + value.map((item) => stableValue(item, options)).join(',') + ']';
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const filtered = options.omitConditionIds
      ? entries.filter(([key]) => !(key === 'id' && 'field' in (value as object) && 'op' in (value as object)))
      : entries;
    return (
      '{' +
      filtered
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => JSON.stringify(key) + ':' + stableValue(item, options))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'null';
}
