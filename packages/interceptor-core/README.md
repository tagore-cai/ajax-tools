# @ajax-tools/interceptor-core

框架无关的请求拦截内核：patch `fetch` / `XMLHttpRequest` / `EventSource` / `WebSocket`，用一条同步拦截链把请求交给宿主，并按声明式 `MockResponse` 物化响应（文本 / SSE / WS / 二进制，含 opaque 与 abort 语义）。

- 不依赖 WXT、Vue、chrome API，可在任何浏览器页面和 Node 测试里使用。
- 只负责「怎么拦截、怎么物化」，不包含 Ajax Interceptor Tools 的规则匹配、存储与捕获协议。
- SSE / WS 帧解析、请求体读取、编码工具一并导出。

```ts
import { AjaxInterceptor, type Interceptor } from '@ajax-tools/interceptor-core';

const engine = AjaxInterceptor.create({ onStreamEvent: (event) => { /* 上报给宿主 */ } });
const rules: Interceptor = {
  id: 'my-rules',
  priority: 0,
  request(request) {
    if (request.url.includes('/api/orders')) {
      request.mock = { kind: 'text', status: 200, data: '{"mock":true}', headers: { 'content-type': 'application/json' } };
    }
    return request;
  },
};
engine.addInterceptor(rules);
engine.start();
// engine.stop();
```

## 公开 API（稳定面）

```ts
interface AjaxRequest<Body = unknown, Meta = unknown> {
  url: string; method: string; headers: Record<string, string>;
  body?: Body; params?: Record<string, unknown>;
  originalRequest: XMLHttpRequest | Request | string | URL;
  mock?: MockResponse;
  meta?: Meta; // 宿主上下文，内核不解释
}

interface AjaxResponse<Data = unknown, Meta = unknown> {
  url: string; status: number; statusText: string;
  headers: Record<string, string>; data: Data;
  originalResponse: XMLHttpRequest | Response;
  meta?: Meta & AjaxResponseMeta<Meta>; // request / bodyReplaced 由内核读写
}

type MockData = string | Blob | ArrayBuffer | ArrayBufferView;
interface MockResponse {
  kind: 'text' | 'sse' | 'ws' | 'binary';
  status?: number; statusText?: string; headers?: Record<string, string>;
  data?: MockData; keepOpen?: boolean; delay?: number;
  onSend?: (data: string) => string | undefined;
}
```

- `request.mock` 是唯一的声明式 Mock 通路，四条传输链路共用。
- `Body` / `Meta` 由宿主决定；内核只透传，不按字段解释。响应阶段固定提供 `meta.request` 与 `meta.bodyReplaced`。
- `MockData` 只接受文本或二进制，不接受任意对象：对象会让各传输层对“怎么写进 Response / XHR”各自猜测。
- 类型契约在 `test/api.types.ts`，由 `tsc -p packages/interceptor-core` 编译校验；运行期导出由 `mock/verify-package-api.mjs` 校验。
- `AjaxInterceptor.addInterceptor` 支持带泛型的拦截器；`AjaxInterceptorConfig` 同样可指定 Body / Meta。

这里是语义化版本控制的稳定面：新增字段/函数可以，删除或改变含义需要 major。

工作区内直接以 TS 源码消费（`exports` 指向 `src/index.ts`）。独立发布前需要加 tsup/rollup 产出 ESM + d.ts；构建产物必须打进使用方的 bundle（MV3 禁止运行时加载远程代码）。
