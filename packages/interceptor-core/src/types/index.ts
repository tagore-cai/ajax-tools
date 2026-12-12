/**
 * Ajax 拦截器类型定义。
 *
 * 设计原则：**只有一条拦截链，且是同步的**。
 * XHR 的 open/send、EventSource/WebSocket 的构造都发生在同步上下文，无法 await，
 * 所以引擎统一调用同步链；异步版本历史上从未被执行（详见 core/ajaxInterceptor.ts）。
 */

/** mock 载荷类型：普通响应体 / SSE 帧文本 / WebSocket 帧文本 / 二进制 */
export type MockKind = 'text' | 'sse' | 'ws' | 'binary';

/**
 * Mock 响应：请求拦截器设置 request.mock 后，引擎**不再发起真实请求**，
 * 直接用这份数据作为响应。所有传输层（fetch / XHR / EventSource / WebSocket）
 * 都只认这一个字段，因此新增规则类型只需在请求拦截器里声明 mock，无需再给各引擎打补丁。
 */
export interface MockResponse {
  /** 数据格式，默认 text */
  kind: MockKind;
  /** HTTP 状态码，默认 200 */
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  /** 响应体：字符串（sse/ws 为协议帧文本），也支持 Blob/ArrayBuffer */
  data?: unknown;
  /** true=保持连接（SSE 长连接 / XHR 停在 LOADING）；默认 false=发完即结束 */
  keepOpen?: boolean;
  /** 延迟（ms）：普通 mock 为响应延迟，流 mock 为帧间隔。默认 0 */
  delay?: number;
  /** WebSocket 专用：客户端 send 后返回要回的帧文本（"> " 前缀表示回帧） */
  onSend?: (data: string) => string | undefined;
}

export interface AjaxRequest<T = any> {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: T;
  params?: Record<string, any>;
  originalRequest: XMLHttpRequest | Request | string | URL;
  /** 声明式 mock：由请求拦截器设置，引擎据此短路，不发真实请求（唯一的 mock 通路） */
  mock?: MockResponse;
  /** 宿主透传的上下文（例如扩展匹配到的规则对象），仅在运行期使用 */
  meta?: any;
}

export interface AjaxResponse<T = any> {
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  data: T;
  originalResponse: XMLHttpRequest | Response;
  /** 宿主透传的上下文（例如扩展匹配到的规则对象），仅在运行期使用 */
  meta?: any;
}

export interface RequestInterceptorFunction<T = any> {
  (request: AjaxRequest<T>): AjaxRequest<T> | void;
}

export interface ResponseInterceptorFunction<T = any> {
  (response: AjaxResponse<T>): AjaxResponse<T> | void;
}

export interface BaseInterceptor {
  id?: string;
  priority?: number;
}

export type Interceptor<T = any> = BaseInterceptor & {
  /** 请求阶段：可原地改写 `request`，也可返回新对象 */
  request?: RequestInterceptorFunction<T>;
  /** 响应阶段：可原地改写 `response`，也可返回新对象。按 priority 逆序执行 */
  response?: ResponseInterceptorFunction<T>;
  /** 条件：不满足则整个拦截器跳过 */
  condition?: (request: AjaxRequest<T>) => boolean;
  /** 请求发出前通知（不可改数据） */
  onBeforeRequest?: (request: AjaxRequest<T>) => void;
  /** 响应处理完通知（不可改数据） */
  onResponseProcessed?: (response: AjaxResponse<T>) => void;
  /** 错误处理 */
  error?: (error: unknown) => unknown;
};

/** 四个传输引擎共用的拦截链（由 AjaxInterceptor 注入，引擎不理解任何业务规则） */
export interface InterceptorChain {
  request(request: AjaxRequest): AjaxRequest;
  response(response: AjaxResponse): AjaxResponse;
  error?(error: unknown): void;
}

export interface AjaxInterceptorConfig<T = any> {
  enableXHR?: boolean;
  enableFetch?: boolean;
  /** 是否接管 EventSource（SSE） */
  enableEventSource?: boolean;
  /** 是否接管 WebSocket */
  enableWebSocket?: boolean;
  globalInterceptors?: Interceptor<T>[];
  /** 流捕获上报（SSE/WS 的真实连接与 mock 都会走这里） */
  onStreamEvent?: (event: StreamEvent) => void;
  /**
   * 流式 HTTP 响应（text/event-stream 等）：引擎不缓冲、原样返回给页面。
   * 宿主可在这里 clone 响应体逐帧解析 —— 否则这类请求在捕获面板里会彻底消失。
   */
  onStreamResponse?: (info: StreamResponseInfo) => void;
  /** mock 连接建立回调：宿主拿到控制句柄后可外部驱动假连接 */
  onMockConnection?: (connectionId: string, controller: MockConnectionController) => void;
}

/** 流式响应信息（引擎不缓冲，只把「它存在」这件事告诉宿主） */
export interface StreamResponseInfo {
  url: string;
  method: string;
  status: number;
  headers: Record<string, string>;
  isSse?: boolean;
  /** 原始 Response：宿主可 clone 后自行逐帧读取，不要消费原 body */
  response: Response;
}

/** SSE / WebSocket 事件上报结构（与扩展的 CaptureEvent 兼容） */
export interface StreamEvent {
  kind: 'sse' | 'ws' | 'ws-state';
  url: string;
  eventName?: string;
  sseState?: 'connecting' | 'open' | 'closed' | 'error';
  connectionId?: string;
  direction?: 'send' | 'recv' | 'open' | 'close' | 'error';
  body?: string;
  isBase64?: boolean;
  /** 该事件来自 mock 连接（不发真实网络），面板可据此提供“手动收发帧” */
  mock?: boolean;
}

/**
 * mock 连接的控制句柄：由引擎在 mock 连接建立时交给宿主，
 * 宿主可据此从外部（如 devtools 面板）驱动这条假连接。
 * 真实连接不提供此句柄 —— 外部驱动真实 socket 没有语义。
 */
export interface MockConnectionController {
  url: string;
  kind: 'ws' | 'sse';
  /** 模拟客户端发送：会走 mock.onSend 逻辑，可能触发回帧 */
  send(data: string): boolean;
  /** 模拟服务端推送：直接派发 message 事件给页面，不改变规则 */
  push(data: string): boolean;
  close(): void;
}
