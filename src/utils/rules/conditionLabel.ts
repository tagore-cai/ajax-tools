/**
 * 条件行的短标签：query.id 等于 999 → `query.id eq 999`。
 * 侧栏的响应方案、请求改写方案、捕获创建的目标列表共用，避免三处各写一份。
 */
import type { RuleFilter } from '../../types';
import { t, type MessageKey } from '../i18n';

const FIELD_LABEL: Record<string, MessageKey> = {
  url: 'filterFieldUrl',
  method: 'filterFieldMethod',
  protocol: 'filterFieldProtocol',
  header: 'filterFieldHeader',
  query: 'filterFieldQuery',
  body: 'filterFieldBody',
  status: 'filterFieldStatus',
  host: 'filterFieldHost',
  path: 'filterFieldPath',
  hash: 'filterFieldHash',
};
const OP_LABEL: Record<string, MessageKey> = {
  eq: 'filterOpEq',
  neq: 'filterOpNeq',
  contains: 'filterOpContains',
  ncontains: 'filterOpNcontains',
  gt: 'filterOpGt',
  lt: 'filterOpLt',
  regex: 'filterOpRegex',
  starts: 'filterOpStarts',
  ends: 'filterOpEnds',
  exists: 'filterOpExists',
  nexists: 'filterOpNexists',
};

/** 供界面按语言拼的「字段 · 关系」标签（条件名不含值） */
export function conditionHead(row: RuleFilter): string {
  const field = FIELD_LABEL[row.field] ? t(FIELD_LABEL[row.field]!) : row.field;
  return row.key ? `${field}.${row.key}` : field;
}

export function conditionLabel(row: RuleFilter): string {
  const head = conditionHead(row);
  const op = OP_LABEL[row.op] ? t(OP_LABEL[row.op]!) : row.op;
  if (row.op === 'exists' || row.op === 'nexists') return `${head} ${op}`;
  // 新建行的占位条件值为空：显示破折号而不是留白，否则胶囊看起来像渲染坏了
  return `${head} ${op} ${row.value || '—'}`;
}
