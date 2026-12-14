import type { DefaultInterfaceObject } from '../../types';
import type { CapturedExchangeSnapshot } from '../capture/capturedExchange';
import { defaultInterface } from '@ajax-tools/rule-engine';
import { capturedMatchFields } from './capturedIdentity';
import { capturedLanguageOf } from './textKind';
import { detectTextKind } from './textKind';

export type CapturedDraftIssue =
  | 'body-unavailable'
  | 'body-truncated'
  | 'unsupported-encoding'
  | 'invalid-capture'
  | 'unsupported-http-stream'
  | 'informational-status';

export class CapturedDraftError extends Error {
  readonly issue: CapturedDraftIssue;

  constructor(issue: CapturedDraftIssue) {
    super(issue);
    this.issue = issue;
  }
}

export function capturedRuleDraft(snapshot: CapturedExchangeSnapshot, key: string): DefaultInterfaceObject {
  const response = snapshot.response;
  if (response.status !== undefined && response.status < 200) throw new CapturedDraftError('informational-status');
  const protocolNoBody = snapshot.request.method === 'HEAD' || [204, 205, 304].includes(response.status ?? 0);
  /*
   * 正文读不到 / 截断 / 编码不支持，不再阻止建规则。
   * 这类请求（典型是 500 错误页、跨域响应）恰恰是最需要拦截的：原始正文根本不重要，
   * 用户要的是先按 URL + method 建好规则，再手动填入期望的响应内容。
   * 因此统一降级为「空内容的静态 Mock」，bodyMode=replace 表示明确返回空正文，用户随后在编辑器里填写。
   */
  const bodyMissing =
    !protocolNoBody &&
    (response.availability === 'truncated' ||
      response.availability === 'unavailable' ||
      response.issue === 'unsupported-encoding' ||
      typeof response.text !== 'string');
  const bodyText = protocolNoBody || bodyMissing ? '' : response.text!;
  const isBase64 = !protocolNoBody && !bodyMissing && response.isBase64;
  const kind = detectTextKind(bodyText, response.mime);
  const family = snapshot.request.family;
  const language =
    family === 'ws' ? 'websocket' : family === 'sse' ? 'sse' : isBase64 ? 'binary' : capturedLanguageOf(kind);
  if (family === 'http' && (language === 'sse' || language === 'websocket')) {
    throw new CapturedDraftError('unsupported-http-stream');
  }
  const responseHeaders = response.mime && !/[\r\n]/.test(response.mime) ? 'content-type: ' + response.mime : '';
  const statusCode = response.status === undefined ? '' : String(response.status);
  return {
    ...defaultInterface(),
    ...capturedMatchFields(snapshot.request),
    key,
    alias: `${snapshot.request.method ?? family.toUpperCase()} ${snapshot.request.pathname}`.slice(0, 160),
    requestDes: snapshot.request.pathname,
    sourceUrl: snapshot.request.url,
    // 规则级的响应字段不再使用：响应内容只存在于响应方案的数组里
    responses: [
      {
        id: crypto.randomUUID(),
        name: '',
        open: true,
        conditions: [],
        conditionMode: 'all',
        responseText: isBase64 ? '' : bodyText,
        bodyMode: 'replace',
        language,
        // 由内容形态写明执行方式：捕获到的响应一律是静态 Mock
        executionMode: 'mock',
        streamKind: family === 'http' ? undefined : family,
        statusCode,
        responseHeaders,
      },
    ],
  };
}
