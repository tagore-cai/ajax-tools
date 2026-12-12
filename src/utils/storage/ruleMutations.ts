import type { AjaxDataListObject } from '../../types';

export const RULE_PROTOCOL_VERSION = 1;

type PathToken = string | { field: 'id' | 'key'; value: string };
type StoredValue = { exists: false } | { exists: true; value: unknown };

export interface RulePatch {
  kind: 'value' | 'order';
  path: PathToken[];
  before: StoredValue;
  after: StoredValue;
}

export interface RuleSnapshot {
  list: AjaxDataListObject[];
  revision: number;
}

export interface RuleMutation {
  version: number;
  operationId: string;
  basedOnRevision: number;
  patches: RulePatch[];
  replacement?: AjaxDataListObject[];
  history?: {
    kind: 'captured-add' | 'captured-batch' | 'copy-rule' | 'copy-variant' | 'merge-responses';
    summary: string;
    resourceKeys?: string[];
    allowWithoutUndo?: boolean;
  };
  undo?: { id: string; partial?: boolean };
}

export interface RuleMutationHistory {
  recover(state: RuleStoreState): Promise<void>;
  prepare(mutation: RuleMutation, before: RuleStoreState, after: RuleStoreState): Promise<void>;
  complete(mutation: RuleMutation, state: RuleStoreState): Promise<void>;
  fail(mutation: RuleMutation): Promise<void>;
  undo(mutation: RuleMutation, state: RuleStoreState): Promise<AjaxDataListObject[] | undefined>;
}

export interface RuleStoreState extends RuleSnapshot {
  operations: Array<{ id: string; revision: number }>;
}

export type RuleMutationResult =
  | { status: 'committed'; snapshot: RuleSnapshot; operationId: string }
  | { status: 'conflict'; snapshot: RuleSnapshot; operationId: string }
  | { status: 'failed'; code: 'protocol' | 'invalid' | 'storage' | 'history-budget'; operationId: string };

export function cloneRules<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value;
}

function sameValue(left: unknown, right: unknown): boolean {
  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (!objectValue(value)) return value;
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) {
      // 空的条件 / 方案数组与“没有这个字段”等价：新增占位行前的空数组不该产生补丁
      if (['conditions', 'filters', 'filter', 'schemes'].includes(key) && Array.isArray(item) && item.length === 0) {
        continue;
      }
      if (key === 'id' && 'field' in value && 'op' in value && 'value' in value) continue;
      result[key] = canonicalize(item);
    }
    return result;
  };
  return JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));
}

function objectValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function arrayKey(values: unknown[], preferred?: 'id' | 'key'): 'id' | 'key' | undefined {
  if (!values.length) return preferred;
  for (const field of preferred ? [preferred] : (['id', 'key'] as const)) {
    if (values.every((value) => objectValue(value) && typeof value[field] === 'string' && value[field])) {
      const ids = values.map((value) => (value as Record<string, string>)[field]);
      if (new Set(ids).size === ids.length) return field;
    }
  }
  return undefined;
}

export function diffRules(before: AjaxDataListObject[], after: AjaxDataListObject[]): RulePatch[] {
  const patches: RulePatch[] = [];
  const visit = (left: unknown, right: unknown, path: PathToken[], preferred?: 'id' | 'key'): void => {
    if (sameValue(left, right)) return;
    if (Array.isArray(left) && Array.isArray(right)) {
      const field = preferred ?? arrayKey(left) ?? arrayKey(right);
      const leftField = arrayKey(left, field);
      const rightField = arrayKey(right, field);
      if (field && leftField === field && rightField === field) {
        const leftMap = new Map(left.map((value) => [(value as Record<string, string>)[field]!, value]));
        const rightMap = new Map(right.map((value) => [(value as Record<string, string>)[field]!, value]));
        for (const [id, value] of leftMap) {
          const target = [...path, { field, value: id }];
          if (!rightMap.has(id)) {
            patches.push({ kind: 'value', path: target, before: { exists: true, value }, after: { exists: false } });
          } else {
            visit(value, rightMap.get(id), target);
          }
        }
        for (const [id, value] of rightMap) {
          if (!leftMap.has(id)) {
            patches.push({
              kind: 'value',
              path: [...path, { field, value: id }],
              before: { exists: false },
              after: { exists: true, value },
            });
          }
        }
        const existingOrder = left
          .filter((value) => rightMap.has((value as Record<string, string>)[field]!))
          .map((value) => (value as Record<string, string>)[field]!);
        const nextOrder = right
          .filter((value) => leftMap.has((value as Record<string, string>)[field]!))
          .map((value) => (value as Record<string, string>)[field]!);
        const createdOrder = right
          .filter((value) => !leftMap.has((value as Record<string, string>)[field]!))
          .map((value) => (value as Record<string, string>)[field]!);
        const finalOrder = right.map((value) => (value as Record<string, string>)[field]!);
        if (!sameValue(existingOrder, nextOrder) || !sameValue([...existingOrder, ...createdOrder], finalOrder)) {
          patches.push({
            kind: 'order',
            path,
            before: { exists: true, value: left.map((value) => (value as Record<string, string>)[field]!) },
            after: { exists: true, value: { field, ids: finalOrder } },
          });
        }
        return;
      }
    }
    if (objectValue(left) && objectValue(right)) {
      for (const field of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (!(field in right)) {
          patches.push({
            kind: 'value',
            path: [...path, field],
            before: { exists: true, value: left[field] },
            after: { exists: false },
          });
        } else if (!(field in left)) {
          patches.push({
            kind: 'value',
            path: [...path, field],
            before: { exists: false },
            after: { exists: true, value: right[field] },
          });
        } else {
          visit(
            left[field],
            right[field],
            [...path, field],
            field === 'interfaceList'
              ? 'key'
              : field === 'responses' ||
                  field === 'schemes' ||
                  field === 'conditions' ||
                  field === 'filters' ||
                  field === 'filter'
                ? 'id'
                : undefined,
          );
        }
      }
      return;
    }
    patches.push({ kind: 'value', path, before: { exists: true, value: left }, after: { exists: true, value: right } });
  };
  visit(before, after, [], 'id');
  return cloneRules(patches);
}

function resolvePath(root: unknown, path: PathToken[]): unknown {
  let current = root;
  for (const token of path) {
    if (typeof token === 'string') {
      if (!objectValue(current)) throw new Error('invalid-path');
      current = current[token];
    } else {
      if (!Array.isArray(current)) throw new Error('invalid-path');
      current = current.find((value) => objectValue(value) && value[token.field] === token.value);
    }
  }
  return current;
}

export function applyRulePatches(
  current: AjaxDataListObject[],
  patches: RulePatch[],
): AjaxDataListObject[] | undefined {
  const next = cloneRules(current);
  try {
    for (const patch of patches) {
      if (patch.kind === 'order') {
        const values = resolvePath(next, patch.path);
        const originalValues = resolvePath(current, patch.path);
        if (!Array.isArray(values) || !Array.isArray(originalValues) || !patch.before.exists || !patch.after.exists) {
          return undefined;
        }
        const { field, ids } = patch.after.value as { field: 'id' | 'key'; ids: string[] };
        if (
          !sameValue(
            originalValues.map((value) => value[field]),
            patch.before.value,
          )
        ) {
          return undefined;
        }
        const positions = new Map(ids.map((id, index) => [id, index]));
        if (values.some((value) => !positions.has(value[field]))) return undefined;
        values.sort((left, right) => positions.get(left[field])! - positions.get(right[field])!);
        continue;
      }
      const token = patch.path.at(-1);
      if (token === undefined) return undefined;
      const parent = resolvePath(next, patch.path.slice(0, -1));
      let actual: StoredValue;
      let index = -1;
      if (typeof token === 'string') {
        if (!objectValue(parent) || ['__proto__', 'prototype', 'constructor'].includes(token)) return undefined;
        actual = Object.hasOwn(parent, token) ? { exists: true, value: parent[token] } : { exists: false };
      } else {
        if (!Array.isArray(parent)) return undefined;
        index = parent.findIndex((value) => objectValue(value) && value[token.field] === token.value);
        actual = index < 0 ? { exists: false } : { exists: true, value: parent[index] };
      }
      if (!sameValue(actual, patch.before)) return undefined;
      if (typeof token === 'string') {
        if (patch.after.exists) {
          (parent as Record<string, unknown>)[token] = cloneRules(patch.after.value);
        } else {
          delete (parent as Record<string, unknown>)[token];
        }
      } else if (Array.isArray(parent)) {
        if (patch.after.exists) {
          if (index < 0) {
            parent.push(cloneRules(patch.after.value));
          } else {
            parent[index] = cloneRules(patch.after.value);
          }
        } else {
          parent.splice(index, 1);
        }
      }
    }
    return next;
  } catch {
    return undefined;
  }
}

export function inverseRulePatches(patches: RulePatch[]): RulePatch[] {
  return cloneRules(patches)
    .reverse()
    .map((patch) => ({
      ...patch,
      before: patch.after,
      after: patch.before,
    }));
}

export function ruleHistoryPatches(before: AjaxDataListObject[], after: AjaxDataListObject[]): RulePatch[] {
  const stripView = (list: AjaxDataListObject[]): AjaxDataListObject[] =>
    list.map((group) => ({ ...group, collapsed: false, collapseActiveKeys: [] }));
  const start = stripView(before);
  const finish = stripView(after);
  const patches = diffRules(start, finish);
  const arrays = new Set(patches.filter((patch) => patch.kind === 'order').map((patch) => JSON.stringify(patch.path)));
  for (const patch of [...patches]) {
    const token = patch.path.at(-1);
    if (patch.kind !== 'value' || typeof token !== 'object' || patch.before.exists || !patch.after.exists) continue;
    const path = patch.path.slice(0, -1);
    const signature = JSON.stringify(path);
    if (arrays.has(signature)) continue;
    const previous = resolvePath(start, path);
    const next = resolvePath(finish, path);
    if (!Array.isArray(previous) || !Array.isArray(next)) continue;
    arrays.add(signature);
    patches.push({
      kind: 'order',
      path,
      before: { exists: true, value: previous.map((item) => item[token.field]) },
      after: { exists: true, value: { field: token.field, ids: next.map((item) => item[token.field]) } },
    });
  }
  return patches;
}

export function applyInverseRulePatches(
  current: AjaxDataListObject[],
  patches: RulePatch[],
): AjaxDataListObject[] | undefined {
  let next: AjaxDataListObject[] = cloneRules(current).map((group) => ({
    ...group,
    collapsed: false,
    collapseActiveKeys: [],
  }));
  const orders = patches.filter((patch) => patch.kind === 'order');
  try {
    for (const patch of orders) {
      const values = resolvePath(next, patch.path);
      if (!Array.isArray(values) || !patch.after.exists) return undefined;
      const { field, ids } = patch.after.value as { field: 'id' | 'key'; ids: string[] };
      const committed = new Set(ids);
      if (
        !sameValue(
          values.map((value) => value[field]).filter((id) => committed.has(id)),
          ids,
        )
      ) {
        return undefined;
      }
    }
  } catch {
    return undefined;
  }
  for (const patch of inverseRulePatches(patches).filter((entry) => entry.kind !== 'order')) {
    const updated = applyRulePatches(next, [patch]);
    if (!updated) return undefined;
    next = updated;
  }
  try {
    for (const patch of orders) {
      const values = resolvePath(next, patch.path);
      if (!Array.isArray(values) || !patch.before.exists || !patch.after.exists) return undefined;
      const { field } = patch.after.value as { field: 'id' | 'key'; ids: string[] };
      const originalOrder = patch.before.value as string[];
      const currentIds = values.map((value) => value[field]);
      if (originalOrder.some((id) => !currentIds.includes(id))) return undefined;
      const byId = new Map(values.map((value) => [value[field], value]));
      const restored = originalOrder.map((id) => byId.get(id));
      const originals = new Set(originalOrder);
      let originalIndex = 0;
      for (let index = 0; index < values.length; index += 1) {
        if (originals.has(values[index][field])) {
          values[index] = restored[originalIndex++];
        }
      }
    }
    for (const group of next) {
      const previous = current.find((entry) => entry.id === group.id);
      if (previous) {
        group.collapsed = previous.collapsed;
        group.collapseActiveKeys = previous.collapseActiveKeys.filter((key) =>
          group.interfaceList.some((rule) => rule.key === key),
        );
      }
    }
    return next;
  } catch {
    return undefined;
  }
}

export function conflictingRulePatchPaths(current: AjaxDataListObject[], patches: RulePatch[]): string[] {
  const paths: string[] = [];
  for (const patch of patches) {
    try {
      if (patch.kind === 'order') {
        const values = resolvePath(current, patch.path);
        const beforeValue = patch.before.exists ? patch.before.value : undefined;
        const afterValue = patch.after.exists ? patch.after.value : undefined;
        if (
          !Array.isArray(values) ||
          !patch.before.exists ||
          !patch.after.exists ||
          !sameValue(
            values.map((value) => value[(afterValue as { field: 'id' | 'key' }).field]),
            beforeValue,
          )
        ) {
          paths.push(JSON.stringify(patch.path));
        }
        continue;
      }
      const token = patch.path.at(-1);
      const parent = resolvePath(current, patch.path.slice(0, -1));
      if (typeof token === 'string' && objectValue(parent)) {
        const actual = Object.hasOwn(parent, token) ? { exists: true, value: parent[token] } : { exists: false };
        if (!sameValue(actual, patch.before)) {
          const before = patch.before.exists && objectValue(patch.before.value) ? patch.before.value : undefined;
          const value = actual.exists && objectValue(actual.value) ? actual.value : undefined;
          const changedFields =
            before && value
              ? [...new Set([...Object.keys(before), ...Object.keys(value)])]
                  .filter((field) => !sameValue(before[field], value[field]))
                  .map((field) =>
                    field === 'conditions' && Array.isArray(before[field]) && Array.isArray(value[field])
                      ? `conditions:${JSON.stringify(before[field])}→${JSON.stringify(value[field])}`
                      : field,
                  )
              : [];
          paths.push(JSON.stringify({ path: patch.path, changedFields }));
        }
      } else if (token && typeof token === 'object' && Array.isArray(parent)) {
        const value = parent.find((entry) => objectValue(entry) && entry[token.field] === token.value);
        const actual = value === undefined ? { exists: false } : { exists: true, value };
        if (!sameValue(actual, patch.before)) {
          const before = patch.before.exists && objectValue(patch.before.value) ? patch.before.value : undefined;
          const changedFields =
            before && objectValue(value)
              ? [...new Set([...Object.keys(before), ...Object.keys(value)])]
                  .filter((field) => !sameValue(before[field], value[field]))
                  .map((field) =>
                    field === 'conditions' && Array.isArray(before[field]) && Array.isArray(value[field])
                      ? `conditions:${JSON.stringify(before[field])}→${JSON.stringify(value[field])}`
                      : field,
                  )
              : [];
          paths.push(JSON.stringify({ path: patch.path, changedFields }));
        }
      } else {
        paths.push(JSON.stringify(patch.path));
      }
    } catch {
      paths.push(JSON.stringify(patch.path));
    }
  }
  return paths;
}

export function ensureRuleIdentities(
  list: AjaxDataListObject[],
  makeId: () => string = () => crypto.randomUUID(),
): AjaxDataListObject[] {
  const groups = cloneRules(list);
  const groupIds = new Set<string>();
  const ruleKeys = new Set<string>();
  const variantIds = new Set<string>();
  const filterIds = new Set<string>();
  const ensureFilters = (filters: Array<{ id: string }> | undefined): void => {
    for (const filter of filters ?? []) {
      if (!filter.id || filterIds.has(filter.id)) {
        filter.id = makeId();
      }
      filterIds.add(filter.id);
    }
  };
  for (const group of groups) {
    if (!group.id || groupIds.has(group.id)) {
      group.id = makeId();
    }
    groupIds.add(group.id);
    const expanded = new Set(group.collapseActiveKeys);
    group.collapseActiveKeys = [];
    ensureFilters(group.filter);
    for (const rule of group.interfaceList) {
      const wasExpanded = expanded.has(rule.key);
      if (!rule.key || ruleKeys.has(rule.key)) {
        rule.key = makeId();
      }
      ruleKeys.add(rule.key);
      if (wasExpanded) {
        group.collapseActiveKeys.push(rule.key);
      }
      for (const variant of rule.responses ?? []) {
        if (!variant.id || variantIds.has(variant.id)) {
          variant.id = makeId();
        }
        variantIds.add(variant.id);
        ensureFilters(variant.conditions);
      }
      // 请求改写方案与响应方案共用同一张 id 表：补丁路径靠 id 定位，任何两个方案都不能撞号
      for (const scheme of Array.isArray(rule.lanes?.request?.schemes) ? rule.lanes.request.schemes : []) {
        if (!scheme.id || variantIds.has(scheme.id)) {
          scheme.id = makeId();
        }
        variantIds.add(scheme.id);
        ensureFilters(scheme.conditions);
      }
      ensureFilters(rule.filters);
    }
  }
  return groups;
}

export function createRuleMutationQueue(
  read: () => Promise<RuleStoreState>,
  write: (state: RuleStoreState) => Promise<void>,
  history?: RuleMutationHistory,
) {
  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <Result>(run: () => Promise<Result>): Promise<Result> => {
    const result = queue.then(run);
    queue = result.catch(() => undefined);
    return result;
  };
  const load = async (): Promise<RuleStoreState> => {
    const state = await read();
    const list = ensureRuleIdentities(state.list);
    if (!sameValue(list, state.list)) {
      const migrated = { ...state, list, revision: state.revision + 1 };
      await write(migrated);
      await history?.recover(migrated);
      return migrated;
    }
    await history?.recover(state);
    return state;
  };
  return {
    read: () => serialize(load),
    mutate: (mutation: RuleMutation): Promise<RuleMutationResult> =>
      serialize(async () => {
        if (mutation.version !== RULE_PROTOCOL_VERSION) {
          return { status: 'failed', code: 'protocol', operationId: mutation.operationId };
        }
        if (!mutation.operationId || !Array.isArray(mutation.patches)) {
          return { status: 'failed', code: 'invalid', operationId: mutation.operationId };
        }
        try {
          const state = await load();
          if (state.operations.some((entry) => entry.id === mutation.operationId)) {
            await history?.complete(mutation, state);
            return { status: 'committed', snapshot: state, operationId: mutation.operationId };
          }
          const list = mutation.undo
            ? await history?.undo(mutation, state)
            : mutation.replacement !== undefined
              ? mutation.basedOnRevision === state.revision
                ? cloneRules(mutation.replacement)
                : undefined
              : applyRulePatches(state.list, mutation.patches);
          if (!list) return { status: 'conflict', snapshot: state, operationId: mutation.operationId };
          if (!mutation.patches.length && mutation.replacement === undefined && !mutation.undo) {
            return { status: 'committed', snapshot: state, operationId: mutation.operationId };
          }
          const revision = state.revision + 1;
          const committed = {
            list: ensureRuleIdentities(list),
            revision,
            operations: [...state.operations, { id: mutation.operationId, revision }].slice(-100),
          };
          await history?.prepare(mutation, state, committed);
          await write(committed);
          await history?.complete(mutation, committed).catch(() => undefined);
          return { status: 'committed', snapshot: committed, operationId: mutation.operationId };
        } catch (error) {
          if (mutation.history) {
            await history?.fail(mutation).catch(() => undefined);
          }
          return {
            status: 'failed',
            code: error instanceof Error && error.message === 'history-budget' ? 'history-budget' : 'storage',
            operationId: mutation.operationId,
          };
        }
      }),
  };
}
