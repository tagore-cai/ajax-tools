/**
 * Mock 响应的跨传输层共享规则：默认 content-type、无正文响应判定。
 *
 * Fetch / XHR 等拦截器都只调用这一份，避免同一份 MockResponse 在不同传输层
 * 得到不同的默认头或不同的 HEAD/204/205/304 语义。
 */
import { hasHeader } from '@ajax-tools/common-utils';
import type { MockResponse } from '../types';
import { isBinaryBody } from './stream';

/** 按规范不允许携带响应体的状态码 */
export const NO_BODY_STATUS_CODES = [204, 205, 304] as const;

/** 请求方法或状态码决定响应体是否为空（HEAD 与 204/205/304） */
export function isNoBodyResponse(method: string | undefined | null, status: number): boolean {
  return String(method ?? '').toUpperCase() === 'HEAD' || (NO_BODY_STATUS_CODES as readonly number[]).includes(status);
}

/** 未显式指定响应头时的默认 content-type */
export function mockContentType(mock: Pick<MockResponse, 'kind' | 'data'>): string {
  if (mock.kind === 'sse') return 'text/event-stream; charset=utf-8';
  if (isBinaryBody(mock.data)) {
    return typeof Blob !== 'undefined' && mock.data instanceof Blob && mock.data.type
      ? mock.data.type
      : 'application/octet-stream';
  }
  return 'text/plain; charset=utf-8';
}

/** 合并 Mock 声明的响应头；缺少 content-type 时按 kind/data 补默认值 */
export function buildMockHeaders(mock: MockResponse): Record<string, string> {
  const headers = { ...(mock.headers ?? {}) };
  if (!hasHeader(headers, 'content-type')) {
    headers['content-type'] = mockContentType(mock);
  }
  return headers;
}