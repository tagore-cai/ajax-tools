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

`AjaxRequest.meta` 是宿主透传字段；`request.mock` 是唯一的声明式 Mock 通路，四条传输链路共用。

工作区内直接以 TS 源码消费（`exports` 指向 `src/index.ts`）。独立发布前需要加 tsup/rollup 产出 ESM + d.ts；构建产物必须打进使用方的 bundle（MV3 禁止运行时加载远程代码）。
