/**
 * 公开 API 的类型契约。
 *
 * 不运行、只编译：`tsc -p packages/interceptor-core` 通过即说明
 * 泛型、MockData 与拦截器签名没有退化成 any / unknown。
 */
import { AjaxInterceptor, parseUrlParams } from '../src/index';
import type {
  AjaxInterceptorConfig,
  AjaxRequest,
  AjaxResponse,
  AjaxResponseMeta,
  Interceptor,
  MockData,
  MockResponse,
  StreamResponseInfo,
} from '../src/index';

interface HostMeta {
  transport: 'fetch' | 'xhr' | 'eventsource' | 'websocket';
  pageUrl?: string;
}

const request: AjaxRequest<{ id: number }, HostMeta> = {
  url: 'https://api.test/orders',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: { id: 7 },
  params: { id: '7' },
  originalRequest: 'https://api.test/orders',
  meta: { transport: 'fetch', pageUrl: 'https://app.test/' },
};

const response: AjaxResponse<string, { traceId: string }> = {
  url: 'https://api.test/orders',
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  data: '{"ok":true}',
  originalResponse: new Response('{"ok":true}'),
  meta: { traceId: 't-1', request, bodyReplaced: true },
};

// 内核固定字段在宿主 Meta 交集里可读
const trace: string = response.meta!.traceId;
const replaced: boolean | undefined = response.meta?.bodyReplaced;
const origin: AjaxRequest | undefined = response.meta?.request;
const metaShape: AjaxResponseMeta = { bodyReplaced: false };
const parsedParams: Record<string, unknown> = parseUrlParams('https://api.test/orders?tag=a&tag=b#/detail?step=2');

const mockData: MockData = new Blob(['x'], { type: 'text/plain' });
const mock: MockResponse = { kind: 'binary', data: mockData, status: 201, headers: { 'x-a': '1' } };

const interceptor: Interceptor<{ id: number }, HostMeta> = {
  id: 'audit',
  priority: 10,
  condition: (item) => item.meta?.transport === 'fetch',
  request: (item) => {
    if (item.body?.id === 7) item.headers['x-order'] = '7';
    return item;
  },
  response: (item) => {
    if (typeof item.data === 'string') item.data = item.data.trim();
    return item;
  },
};

const config: AjaxInterceptorConfig<{ id: number }, HostMeta> = {
  enableXHR: true,
  globalInterceptors: [interceptor],
  onStreamResponse: (info: StreamResponseInfo) => { void info.response.clone(); },
};
const engine = AjaxInterceptor.create(config as AjaxInterceptorConfig);
engine.addInterceptor(interceptor);

// @ts-expect-error body 必须符合声明的 Body 泛型
const wrongBody: AjaxRequest<{ id: number }> = { ...request, body: 'not-an-object' };
// @ts-expect-error meta 必须符合声明的 Meta 泛型
const wrongMeta: AjaxRequest<unknown, HostMeta> = { ...request, meta: { transport: 'smtp' } };
// @ts-expect-error MockData 不接受任意对象
const wrongMock: MockResponse = { kind: 'text', data: { ok: true } };
// @ts-expect-error MockKind 是固定集合
const wrongKind: MockResponse = { kind: 'json' };

void [trace, replaced, origin, metaShape, parsedParams, mock, wrongBody, wrongMeta, wrongMock, wrongKind];
