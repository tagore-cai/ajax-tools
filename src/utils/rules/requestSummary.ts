/**
 * 侧栏行头的文字摘要：把方案里的动作压成几行可读的文字。
 *
 * 这里只产出「结构化的一行」（类别 + 操作 + 目标 + 值），文案由界面按语言拼；
 * 试算、规则行、捕获创建的目标列表共用，避免三处各摘一套、说法不一致。
 */
import type { DefaultInterfaceObject, HeaderOperation, QueryOperation, RequestActions } from '../../types';
import { hasScriptActions } from '@ajax-tools/rule-engine';

export type SchemeLineKind = 'url' | 'method' | 'query' | 'header' | 'body' | 'script';

export interface SchemeLine {
  kind: SchemeLineKind;
  op?: 'set' | 'remove';
  /** 参数名 / header 名 / body 的变化说明；url 类是目标地址；method 类是目标方法 */
  target?: string;
  value?: string;
}

/** 认证类请求头：摘要与试算里默认遮蔽它们的值 */
export const SENSITIVE_HEADER =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token|x-csrf-token|x-xsrf-token|secret|token|session)$/i;

export function isSensitiveHeader(name: string | undefined): boolean {
  return !!name && SENSITIVE_HEADER.test(name.trim());
}

/** 请求头的展示值：认证类遮蔽，其余原样 */
export function displayHeaderValue(name: string | undefined, value: string | undefined): string {
  return isSensitiveHeader(name) ? '••••••••' : String(value ?? '');
}

const nonEmpty = (value: string | undefined): boolean => !!value && !!value.trim();

/** 请求方案的动作摘要行（结构化模式逐项列出；脚本模式只给一行） */
export function requestSchemeLines(actions: RequestActions | undefined): SchemeLine[] {
  if (!actions) return [];
  if (hasScriptActions(actions)) {
    const script = actions.script!;
    const parts = [
      script.url && 'URL',
      script.method && 'Method',
      nonEmpty(script.headers) && 'Header',
      nonEmpty(script.body) && 'Body',
    ].filter(Boolean);
    return [{ kind: 'script', target: parts.join(' / ') }];
  }
  const lines: SchemeLine[] = [];
  if (nonEmpty(actions.url)) {
    lines.push({ kind: 'url', target: actions.url!.trim() });
  }
  if (nonEmpty(actions.method)) {
    lines.push({ kind: 'method', target: actions.method!.trim().toUpperCase() });
  }
  for (const row of actions.query ?? []) {
    if (row.name?.trim()) {
      lines.push({ kind: 'query', op: row.op, target: row.name.trim(), value: row.value ?? '' });
    }
  }
  for (const row of actions.headers ?? []) {
    if (row.name?.trim()) {
      lines.push({
        kind: 'header',
        op: row.op,
        target: row.name.trim(),
        value: row.op === 'set' ? displayHeaderValue(row.name, row.value) : '',
      });
    }
  }
  const body = actions.body;
  if (body?.mode === 'replace' || body?.mode === 'raw') {
    lines.push({ kind: 'body', op: 'set', target: body.mode === 'raw' ? 'raw' : 'json' });
  } else if (body?.mode === 'fields') {
    for (const row of body.fields ?? []) {
      if (row.path?.trim()) {
        lines.push({
          kind: 'body',
          op: row.op,
          target: row.path.trim(),
          value: row.op === 'set' ? (row.value ?? '') : '',
        });
      }
    }
  }
  return lines;
}

/** 操作行是否一行完整填写（名称 + 值；移除操作不需要值） */
interface NameRow {
  op: 'set' | 'remove';
  name?: string;
  value?: string;
}
interface FieldRow {
  op: 'set' | 'remove';
  path?: string;
  value?: string;
}

export function operationRowComplete(row: NameRow | FieldRow): boolean {
  const op = row.op;
  const key = 'path' in row ? (row as FieldRow).path : (row as NameRow).name;
  const hasKey = !!key && !!key.trim();
  if (op === 'remove') return hasKey;
  return hasKey && !!row.value?.trim();
}

/** 规则里请求改写方案的总数（含停用项） */
export function requestSchemeCountOf(rule: Partial<DefaultInterfaceObject> | undefined | null): number {
  return Array.isArray(rule?.lanes?.request.schemes) ? rule!.lanes.request.schemes.length : 0;
}

export type { QueryOperation, HeaderOperation };
