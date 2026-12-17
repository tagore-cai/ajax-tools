# `@ajax-tools/interceptor-core`

Ajax Interceptor Tools 的框架无关拦截内核。它统一接管 `fetch`、`XMLHttpRequest`、`EventSource` 和 `WebSocket`，运行一条同步拦截链，并根据 `request.mock` 物化文本、SSE、WebSocket 或二进制响应。

规则匹配、配置存储、捕获面板协议和扩展 UI 由宿主实现。本包提供拦截能力、Mock 物化、流协议处理和跨传输层通用的编解码工具。

## 工作区接入

当前包是仓库内的私有 workspace 包。`package.json` 中的 `exports` 和 `types` 都直接指向 `src/index.ts`，由仓库内的 TypeScript、Vite 或 WXT 编译流程消费。

```json
{
  "dependencies": {
    "@ajax-tools/interceptor-core": "workspace:*"
  }
}
```

在工作区根目录执行 `pnpm install` 后即可直接导入。独立发布前需要补充 ESM 与 `.d.ts` 构建产物，并把 `exports` 改为对应的 `dist` 入口。

实际拦截运行在浏览器页面主世界，依赖 `window.fetch`、`XMLHttpRequest`、`EventSource`、`WebSocket`、`Response`、`document.baseURI` 等 DOM API。Node 环境可以直接导入纯工具函数、声明类型，也可以在禁用四条传输链路后创建和启停实例。真正启动全局拦截时需要浏览器环境或完整的 DOM shim。

URL 与 query 的共享实现来自 [`@ajax-tools/common-utils`](../common-utils/README.md)，完整规则见 [`docs/url-query-semantics.md`](../../docs/url-query-semantics.md)。

## 快速开始

下面的拦截器会为匹配的 GET 请求直接返回 JSON Mock，不走网络。

```ts
import {
  AjaxInterceptor,
  type Interceptor,
  type MockResponse,
} from '@ajax-tools/interceptor-core';

const rules: Interceptor = {
  priority: 0,
  condition: (request) => request.method === 'GET',
  request(request) {
    const url = new URL(request.url);
    if (!url.pathname.endsWith('/api/orders')) return request;

    const mock: MockResponse = {
      kind: 'text',
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      data: JSON.stringify({ items: [], mock: true }),
    };

    request.mock = mock;
    return request;
  },
};

const engine = AjaxInterceptor.create();
const handle = engine.addInterceptor(rules);

engine.start();

// 动态卸载单条拦截器，返回 boolean
handle.remove();

// 恢复 window.fetch、XMLHttpRequest 等原始实现
engine.stop();
```

`AjaxInterceptor.create()` 只创建实例，不会修改全局对象。调用 `start()` 后才开始拦截。同一个页面建议只维护一个引擎实例，避免多层 patch 相互包裹。

`addInterceptor()` 的参数类型省略了 `id`。直接传入对象字面量时可以省略该字段，并从返回值读取 `handle.id`。需要固定 `id` 时，可以先声明一个 `Interceptor` 变量再传入，也可以通过 `globalInterceptors` 在创建时注册。

## 生命周期与拦截链

### 引擎配置

`AjaxInterceptorConfig` 支持以下选项。

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enableXHR` | `true` | 接管 `XMLHttpRequest` |
| `enableFetch` | `true` | 接管 `window.fetch` |
| `enableEventSource` | `true` | 接管 `EventSource` |
| `enableWebSocket` | `true` | 接管 `WebSocket` |
| `globalInterceptors` | 空 | 创建时注册的拦截器 |
| `onStreamEvent` | 无 | 上报 SSE、WebSocket 事件和状态 |
| `onStreamResponse` | 无 | 上报真实 Fetch 流式响应 |
| `onMockConnection` | 无 | 交出 Mock SSE、WebSocket 的连接控制器 |

### 引擎方法

| 方法 | 行为 |
| --- | --- |
| `AjaxInterceptor.create(config?)` | 创建实例 |
| `addInterceptor(interceptor)` | 注册拦截器，返回 `{ id, remove() }` |
| `removeInterceptor(id)` | 按 id 移除，返回是否移除成功 |
| `start()` | 启动已启用的传输层，重复调用保持幂等 |
| `stop()` | 还原全局实现，重复调用保持幂等 |
| `isStarted()` | 查询启动状态 |
| `getInterceptors()` | 返回当前拦截器列表的副本 |
| `getInterceptorManager()` | 取得底层管理器 |

`stop()` 会还原被接管的方法和构造器，拦截器注册表仍然保留。已建立的连接和进行中的请求由调用方负责关闭或完成。再次调用 `start()` 会复用已注册的拦截器。

### 拦截器对象

```ts
import type {
  AjaxRequest,
  AjaxResponse,
} from '@ajax-tools/interceptor-core';

interface Interceptor<Body = unknown, Meta = unknown> {
  id?: string;
  priority?: number;
  condition?: (request: AjaxRequest<Body, Meta>) => boolean;
  request?: (request: AjaxRequest<Body, Meta>) => AjaxRequest<Body, Meta> | void;
  response?: (response: AjaxResponse<unknown, Meta>) => AjaxResponse<unknown, Meta> | void;
  onBeforeRequest?: (request: AjaxRequest<Body, Meta>) => void;
  onResponseProcessed?: (response: AjaxResponse<unknown, Meta>) => void;
  error?: (error: unknown) => unknown;
}
```

执行规则如下。

- 请求阶段按 `priority` 升序执行，`priority` 相同时保持加入顺序。
- 响应阶段按 `priority` 倒序执行，数值更大的拦截器先处理响应。
- `condition` 在请求阶段和响应阶段都会重新求值。响应阶段传入的仍然是请求对象，取自 `response.meta.request`，缺失时用响应 URL 合成一个 GET 请求。
- `request` 与 `response` 可以原地修改对象，也可以返回新对象。返回的新对象与当前对象做浅合并。
- 拦截链全部同步执行，回调声明为 `async` 时，Promise 不会被等待。
- `onBeforeRequest` 在各自拦截器的请求处理步骤之后执行，未配置 `request` 时也会执行。`onResponseProcessed` 在各自拦截器的响应处理步骤之后执行。通知回调抛出的异常会被忽略。
- `request` 与 `response` 回调抛出的异常会被捕获并输出到控制台，后续拦截器继续执行，这些异常不会进入 `error` 回调。
- `condition` 会在异常保护之外求值，应保持同步并为异常情况返回可靠布尔值。
- `error` 当前用于 Fetch 网络请求异常和 XHR 响应处理异常的附加通知。它不会接管 EventSource、WebSocket 或拦截器回调中的异常，也不会阻止原始网络错误继续传递给页面。

## 请求与响应

### `AjaxRequest`

| 字段 | 说明 |
| --- | --- |
| `url` | Fetch、XHR 和 EventSource 会解析为绝对 URL，WebSocket 保留构造时传入的地址 |
| `method` | 大写请求方法 |
| `headers` | 归一化后的请求头对象 |
| `body` | 宿主请求体，类型由 `Body` 泛型约束 |
| `params` | Fetch 和 XHR 自动解析的 query 对象 |
| `originalRequest` | 原始 `Request`、`XMLHttpRequest`、字符串或 `URL` |
| `mock` | 声明式 Mock 的唯一入口 |
| `meta` | 宿主上下文，内核会写入 `transport` |

Fetch 传入 `new Request(...)` 时，内核会克隆请求并用 `readRequestBody()` 读取文本正文。默认超时为 `250ms`，最大读取 `4 MiB`。读取失败时 `meta.bodyUnavailable` 为 `true`，正文为 `undefined`，避免阻塞或大文件占用。

请求体删除使用 `null` 表示。`undefined` 在内核中表示保持原请求体。若拦截器把最终方法改为 `GET` 或 `HEAD`，通常也应把 `request.body` 设为 `null` 并清理 `content-type`、`content-length`。

`params` 在 EventSource 和 WebSocket 请求中不会自动生成。宿主可以调用 `parseUrlParams(request.url)` 生成。`url` 在拦截器中被改写后，`params` 不会自动重新计算。

### `AjaxResponse`

`AjaxResponse` 描述真实、非流式的 Fetch 与 XHR 响应。默认 `data` 是文本，Fetch 会按响应的 `charset` 解码。XHR 的 `responseType` 为 `blob` 或 `arraybuffer` 时，初始 `data` 为空串，响应未修改时会保留原生二进制响应。

响应阶段固定提供两个字段。

- `response.meta.request` 指向触发该响应的处理请求，请求侧宿主上下文位于 `response.meta.request.meta`。
- `response.meta.bodyReplaced` 用于声明响应体已替换。即使正文恰好与原文相同，设置 `bodyReplaced: true` 也会触发响应重建。

拦截器返回新的 `data`、`status`、`statusText` 或 `headers` 后，内核会重建 Fetch 响应或更新 XHR 的可读属性。重建 Fetch 响应时会保留原响应的 `url`、`type`、`redirected` 等只读属性。

```ts
import { AjaxInterceptor, type Interceptor } from '@ajax-tools/interceptor-core';

const transform: Interceptor = {
  priority: 10,
  condition: (request) => request.url.endsWith('/api/profile'),
  response(response) {
    if (response.status !== 200 || typeof response.data !== 'string') {
      return response;
    }

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(response.data) as Record<string, unknown>;
    } catch {
      return response;
    }

    response.data = JSON.stringify({ ...data, normalized: true });
    response.headers['content-type'] = 'application/json; charset=utf-8';
    response.meta = { ...response.meta, bodyReplaced: true };
    return response;
  },
};

const engine = AjaxInterceptor.create();
engine.addInterceptor(transform);
engine.start();
```

响应拦截链的覆盖范围如下。

- 真实、非流式的 Fetch 与 XHR 响应会进入响应链。
- Fetch 的 `opaque`、`opaqueredirect`、`status === 0`、SSE、NDJSON 和 `application/stream+json` 响应不进入响应链。
- Fetch Mock 在响应物化前短路，不进入响应链。
- XHR Mock 会在合成 `DONE` 时进入响应链，响应头取自 Mock 合成头，`response.meta.request?.mock` 可用于识别这类响应。若不希望二次处理，可在响应拦截器中提前返回。
- EventSource 与 WebSocket 不运行响应链。

`HEAD`、`204`、`205`、`304` 的合成响应不会携带响应体。

## 声明式 Mock

### 字段语义

请求拦截器设置 `request.mock` 后，对应传输层会直接物化响应，不发送真实网络请求。Fetch Mock 在物化前短路，XHR Mock 会在合成 `DONE` 时经过响应链，EventSource 与 WebSocket 只运行请求链。

| 字段 | 说明 |
| --- | --- |
| `kind` | `'text'`、`'sse'`、`'ws'` 或 `'binary'` |
| `status` | HTTP 状态码，默认 `200` |
| `statusText` | 状态文本，默认 `'OK'` |
| `headers` | 响应头 |
| `data` | 字符串、`Blob`、`ArrayBuffer` 或 `ArrayBufferView` |
| `delay` | HTTP Mock 的整体延迟或流 Mock 的帧间隔，单位毫秒 |
| `keepOpen` | 保持响应流或连接打开 |
| `onSend` | WebSocket Mock 收到客户端发送内容时的回帧函数 |

`MockResponse.data` 不接受普通对象。JSON 响应需要先调用 `JSON.stringify()`。不同传输层对 `kind` 的数据格式要求不同，应根据目标链路传入匹配的值。

### 文本与二进制

```ts
import { AjaxInterceptor, type Interceptor } from '@ajax-tools/interceptor-core';

const mock: Interceptor = {
  request(request) {
    if (request.url.includes('/api/export')) {
      request.mock = {
        kind: 'binary',
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="sample.bin"',
        },
        data: new Uint8Array([0, 1, 2, 3]),
        delay: 100,
      };
    }
    return request;
  },
};

const engine = AjaxInterceptor.create();
engine.addInterceptor(mock);
engine.start();
```

Fetch 的 `no-cors` 跨域 Mock 会返回 opaque 语义，`type` 为 `'opaque'`，`status` 为 `0`，页面无法读取响应头或正文。预中止的 AbortSignal 以及读取正文期间的 abort 会抛出 `AbortError`。当 abort 发生在 `delay` 期间，当前实现会等待该延迟结束后再抛出 `AbortError`。

XHR Mock 会合成 `loadstart`、`HEADERS_RECEIVED`、`LOADING`、`progress`、`DONE`、`load`、`loadend` 生命周期。支持 `text`、`json`、`blob` 和 `arraybuffer` 四种 `responseType`。当 `responseType === 'arraybuffer'` 时，Mock 数据宜使用 `ArrayBuffer` 或类型化数组，`Blob` 无法在同步路径中转换为 `ArrayBuffer`（得到空 `ArrayBuffer`）。二进制 Mock 显式设置 `content-type`；未设置时 Blob 使用自身 `type`，其它二进制默认 `application/octet-stream`。

### SSE 与 WebSocket Mock

EventSource Mock 使用标准 SSE 文本。`keepOpen` 为 `true` 时，帧发送完后连接保持 `OPEN` 状态。默认会在最后一帧后关闭。

WebSocket Mock 的初始 `data` 每行一帧。`<` 前缀和不带前缀的行作为服务端下行帧，`>` 行只用于 `onSend` 返回回帧。`onSend` 返回值也按行解析，回帧需要 `>` 前缀。

```ts
import {
  AjaxInterceptor,
  type Interceptor,
  type MockConnectionController,
} from '@ajax-tools/interceptor-core';

const connections = new Map<string, MockConnectionController>();

const streamMock: Interceptor<unknown, { transport?: string }> = {
  request(request) {
    if (request.meta?.transport === 'eventsource' && request.url.includes('/api/events')) {
      request.mock = {
        kind: 'sse',
        keepOpen: true,
        delay: 200,
        headers: { 'content-type': 'text/event-stream' },
        data: 'event: tick\ndata: {"seq":1}\n\ndata: {"seq":2}\n\n',
      };
    }

    if (request.meta?.transport === 'websocket' && request.url.includes('/ws/chat')) {
      request.mock = {
        kind: 'ws',
        data: '<welcome\n<ready\n',
        onSend(payload) {
          return payload === 'ping' ? '>pong' : undefined;
        },
      };
    }

    return request;
  },
};

const engine = AjaxInterceptor.create({
  enableFetch: false,
  enableXHR: false,
  onMockConnection(connectionId, controller) {
    connections.set(connectionId, controller);
  },
});

engine.addInterceptor(streamMock);
engine.start();
```

`onMockConnection` 只对 Mock EventSource 和 Mock WebSocket 调用。回调发生时连接仍处于 `CONNECTING`，宿主应保存控制器，在页面收到 `open` 事件后再调用 `send()` 或 `push()`；连接未处于 `OPEN` 或已关闭时，`push()` 返回 `false`。

| 控制器方法 | 行为 |
| --- | --- |
| `send(data)` | WebSocket 会走 `onSend` 并可能产生回帧，SSE 始终返回 `false` |
| `push(data)` | 直接向页面派发服务端帧，SSE 同时接受完整 SSE 文本和裸 payload |
| `close()` | 关闭 Mock 连接并清理该连接的定时器 |

SSE Mock 对 `delay` 的处理是按帧间隔调度，关闭时间顺延到最后一帧之后。WebSocket Mock 的初始下行帧使用 `delay`，`onSend` 回帧在下一次事件循环派发。WebSocket Mock 不读取 `keepOpen`，连接建立后保持 `OPEN` 直到页面或控制器调用 `close()`。

当 `kind` 为 `sse` 且由 Fetch 或 XHR 承载时，`delay` 仍按 HTTP Mock 处理，在响应物化前等待一次。逐帧间隔调度只用于 EventSource Mock。

## 流式响应与事件

真实 Fetch 响应满足以下任一条件时不会缓冲正文，而是原样返回给页面。

- `Content-Type` 为 `text/event-stream`。
- 响应缺少 MIME，且请求头声明接受 `text/event-stream`。
- `Content-Type` 包含 `application/x-ndjson`。
- `Content-Type` 包含 `application/stream+json`。

这类响应会通过 `onStreamResponse(info)` 通知宿主。`info.isSse` 只标识 SSE，NDJSON 和 `stream+json` 可通过 `info.headers` 判断。宿主需要读取 `info.response.clone()`，保留 `info.response` 供页面消费。

```ts
import {
  AjaxInterceptor,
  createSseParser,
  type StreamResponseInfo,
} from '@ajax-tools/interceptor-core';

function observeSse(info: StreamResponseInfo): void {
  const body = info.response.body;
  if (!info.isSse || !body) return;

  const reader = info.response.clone().body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  const parser = createSseParser((event) => {
    console.log(event.event, event.data);
  });

  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.push(decoder.decode());
    } finally {
      reader.releaseLock();
    }
  })();
}

const engine = AjaxInterceptor.create({ onStreamResponse: observeSse });
engine.start();
```

`createSseParser()` 是增量解析器，会缓存半行数据，在遇到空行时触发事件。当前没有 EOF flush 接口，末尾事件也需要以空行结束。一次性的 `parseSseEvents()` 可以处理末尾没有空行的事件。

`onStreamEvent` 覆盖真实和 Mock 的 EventSource、WebSocket，以及真实 XHR SSE。Fetch、XHR 命中 `request.mock` 后直接物化响应，不会再触发 `onStreamResponse` 或 `onStreamEvent`。宿主如果需要把这些 Mock 记入捕获列表，可以在请求拦截器中读取 `request.mock` 并自行上报。

`onStreamEvent` 的回调异常没有额外保护，宿主应保证回调快速返回并自行捕获内部异常。

## 四条传输链路的行为差异

| 能力 | Fetch | XHR | EventSource | WebSocket |
| --- | --- | --- | --- | --- |
| 请求拦截链 | 是 | `send` 阶段一次（含完整请求头与正文） | 构造时一次 | 构造时一次 |
| 响应拦截链 | 真实非流式响应 | 真实非流式响应与合成 Mock 的 `DONE` | 无 | 无 |
| `request.mock` | 支持 | 支持 | 按 SSE 帧物化 | 按 WS 帧物化 |
| `params` | 自动生成 | 自动生成 | 调用方生成 | 调用方生成 |
| `onStreamEvent` | 不用于真实响应或 Mock | 真实 SSE 会触发 | 真实与 Mock 均触发 | 真实与 Mock 均触发 |
| `onStreamResponse` | 真实流式响应 | 无 | 无 | 无 |
| `onMockConnection` | 无 | 无 | Mock 连接 | Mock 连接 |

XHR 在 `send` 阶段调用请求拦截链：此时页面通过 `setRequestHeader` 设置的请求头与 `send` 的正文都已齐全，拦截器据完整请求求值并决定是否命中 Mock。

## URL 与 query

`parseUrlParams(url)` 委托共享包 `queryOf(url)`，结果遵循统一语义。

```ts
import { parseUrlParams } from '@ajax-tools/interceptor-core';

const params = parseUrlParams(
  'https://app.test/orders?env=web&tag=outer#/detail?env=route&tag=a&tag=b',
);

params.env; // 'route'
params.tag; // ['a', 'b']
```

规则包括以下内容。

- 标准 query 与 `#/route?...` 的 hash route query 都会解析。
- 顶层同名键由 hash route query 覆盖。
- 普通片段 `#section?foo=1` 不参与 query 解析。
- 重复键、`tag[]`、`ids[0]` 和 `filter[user][id]` 会解析成数组或嵌套对象。
- 返回值是 null-prototype 对象，调用方自有代码应使用 `Object.hasOwn(value, key)`。
- URL 分层与读写边界见 [`docs/url-query-semantics.md`](../../docs/url-query-semantics.md)。

结构化 query 使用 `qs@6.17.2`，限制为深度 `8`、单个数组 `200` 项、参数总数 `2000`。超过限制或解析异常时会降级为 `URLSearchParams` 浅层解析，重复键仍合并为数组。需要保留原始顺序、重复项和编码的消费方可以使用共享包导出的 `searchEntriesOf()`。

## 工具 API

工具函数可以独立导入，适合宿主、测试和自定义传输层复用。

| 分类 | 导出 | 用途 |
| --- | --- | --- |
| URL 与请求头 | `parseUrlParams`、`formatHeaders`、`headerValue` | query 结构化读取、头部归一化与大小写不敏感取值 |
| 流协议 | `parseSseEvents`、`parseWsFrames`、`looksLikeStreamText`、`createSseParser` | 解析 SSE 帧、WS 帧、识别流文本、增量解析 SSE（与批量解析共用行状态机） |
| SSE 判定 | `isEventStreamMime`、`acceptsEventStream`、`isSseNetworkRequest` | 判断响应 MIME、Accept 请求头及 XHR 请求是否为 SSE |
| 正文与编码 | `toText`、`isBinaryBody`、`readRequestBody`、`bytesToBase64`、`base64ToBlob`、`encodeBody`、`encodeBodyAsync` | 文本转换、二进制识别、Request 正文读取和跨 world 编码（含 Blob 异步编码） |
| Mock 共享规则 | `isNoBodyResponse`、`mockContentType`、`buildMockHeaders`、`NO_BODY_STATUS_CODES` | Fetch/XHR 共用的无正文判定与默认 content-type |

使用这些工具时需要留意以下边界。

- `readRequestBody(request, timeoutMs?, maxBytes?)` 默认超时为 `250ms`，最大读取 `4 MiB`，返回文本字符串。超时、超限或读取异常时返回 `undefined`。
- `toText(Blob)` 无法同步读取 Blob 内容，返回空串；先用 `await blob.arrayBuffer()` 或其他异步方法读取字节。
- `encodeBody(Blob)` 同步版本返回 `{ body: '', isBase64: false }`；需要读取 Blob 时使用 `encodeBodyAsync(data)`，它会异步 `arrayBuffer()` 后转为 base64，其它类型与 `encodeBody` 结果一致。
- `isNoBodyResponse(method, status)`、`mockContentType(mock)`、`buildMockHeaders(mock)` 是 Fetch/XHR 共用的 Mock 语义，避免不同传输层默认 content-type 或 HEAD/204/205/304 行为漂移。
- `parseWsFrames()` 将 `<` 行标记为 `recv`，将 `>` 行标记为 `send`，无前缀行按 `recv` 处理；只移除前缀后的一个空格，保留 payload 其余空白。
- `parseSseEvents()` 忽略注释、`id`、`retry` 和未知字段，兼容裸行作为 `data`，保留 payload 空白（只移除冒号后的一个空格），不处理浏览器自动重连状态；`createSseParser()` 使用相同的字段/空白/裸行语义。

## 公开导出

主入口导出以下稳定成员。

- 引擎与低层装配：`AjaxInterceptor`、`FetchInterceptor`、`XhrInterceptor`、`EventSourceInterceptor`、`WebSocketInterceptor`、`InterceptorManager`
- 工具函数：`parseUrlParams`、`formatHeaders`、`parseSseEvents`、`parseWsFrames`、`looksLikeStreamText`、`toText`、`isBinaryBody`、`bytesToBase64`、`base64ToBlob`、`encodeBody`、`encodeBodyAsync`、`readRequestBody`、`createSseParser`、`headerValue`、`isEventStreamMime`、`acceptsEventStream`、`isSseNetworkRequest`、`NO_BODY_STATUS_CODES`、`isNoBodyResponse`、`mockContentType`、`buildMockHeaders`
- 核心类型：`AjaxRequest`、`AjaxResponse`、`Interceptor`、`InterceptorChain`、`AjaxInterceptorConfig`、`MockResponse`、`MockData`、`MockKind`、`AjaxResponseMeta`、`StreamResponseInfo`、`StreamEvent`、`MockConnectionController`
- 辅助类型：`InterceptorHandle`、`StreamInterceptorDeps`、`SseEvent`、`WsFrame`、`RequestInterceptorFunction`、`ResponseInterceptorFunction`、`BaseInterceptor`

常规集成使用 `AjaxInterceptor` 即可。低层类主要供测试和自定义装配使用，自行组合时需要提供 `InterceptorChain` 及对应回调。

这里按语义化版本维护公开契约。新增字段或导出保持向后兼容，删除字段或改变既有语义需要提升主版本。
