/**
 * Ajax 拦截器库 - 入口文件
 *
 * 对外只暴露两类东西：
 *   1) 引擎装配（AjaxInterceptor）与拦截器类型（Interceptor）
 *   2) 协议/编码工具（SSE、WS、base64、URL 参数）
 * 没有第二套 mock 机制、没有异步链，也没有只在类型里存在的「能力」。
 */

export { AjaxInterceptor } from './core/ajaxInterceptor';
export { XhrInterceptor } from './interceptors/xhrInterceptor';
export { FetchInterceptor } from './interceptors/fetchInterceptor';
export { EventSourceInterceptor, WebSocketInterceptor } from './interceptors/streamInterceptor';
export { InterceptorManager } from './core/interceptorManager';
export type { InterceptorHandle } from './core/interceptorManager';
export type { StreamInterceptorDeps } from './interceptors/streamInterceptor';

export { parseUrlParams, formatHeaders } from './utils';
export { parseSseEvents, parseWsFrames, looksLikeStreamText, toText, isBinaryBody } from './utils/stream';
export type { SseEvent, WsFrame } from './utils/stream';
export { bytesToBase64, base64ToBlob, encodeBody, encodeBodyAsync } from './utils/encoding';
export { readRequestBody } from './utils/requestBody';
export { createSseParser } from './utils/sseParser';
export { headerValue, isEventStreamMime, acceptsEventStream, isSseNetworkRequest } from './utils/classify';
export { NO_BODY_STATUS_CODES, isNoBodyResponse, mockContentType, buildMockHeaders } from './utils/mock';

export type {
  AjaxRequest,
  AjaxResponse,
  Interceptor,
  InterceptorChain,
  RequestInterceptorFunction,
  ResponseInterceptorFunction,
  AjaxInterceptorConfig,
  MockResponse,
  MockData,
  MockKind,
  AjaxResponseMeta,
  StreamResponseInfo,
  StreamEvent,
  MockConnectionController,
  BaseInterceptor,
} from './types';
