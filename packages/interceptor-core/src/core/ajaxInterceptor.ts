/**
 * Ajax 拦截器主类：四个引擎 + 一条同步拦截链。
 *
 * 结构上刻意做平：所有引擎只做「构造 AjaxRequest → 跑链 → 按自己的协议物化响应」，
 * 业务语义（匹配规则、改 URL/headers/body、声明 mock）全部在拦截器里。
 * 因此新增一类拦截只需在拦截器里填 request.mock，不必再碰引擎。
 */

import type {
  AjaxInterceptorConfig,
  Interceptor,
  AjaxRequest,
  InterceptorChain,
  StreamEvent,
} from '../types';

import { FetchInterceptor } from '../interceptors/fetchInterceptor';
import { XhrInterceptor } from '../interceptors/xhrInterceptor';
import { EventSourceInterceptor, WebSocketInterceptor } from '../interceptors/streamInterceptor';
import { InterceptorManager } from './interceptorManager';
import type { InterceptorHandle } from './interceptorManager';

export class AjaxInterceptor {
  private xhrInterceptor: XhrInterceptor;
  private fetchInterceptor: FetchInterceptor;
  private eventSourceInterceptor: EventSourceInterceptor;
  private webSocketInterceptor: WebSocketInterceptor;
  private config: AjaxInterceptorConfig;
  private started = false;
  private interceptorManager: InterceptorManager;

  constructor(config: AjaxInterceptorConfig = {}) {
    this.config = {
      enableXHR: true,
      enableFetch: true,
      enableEventSource: true,
      enableWebSocket: true,
      ...config,
    };

    this.interceptorManager = new InterceptorManager();

    // 四个引擎拿同一条链：这是「改一处覆盖全部」的关键，
    // 引擎之间不再各自持有回调、也不需要 start() 时二次注入。
    const chain: InterceptorChain = {
      request: (request: AjaxRequest) => this.interceptorManager.runRequestInterceptors(request),
      response: (response) => this.interceptorManager.runResponseInterceptors(response),
      error: (error: unknown) => { this.interceptorManager.runErrorInterceptors(error); },
    };
    const onEvent = (event: StreamEvent): void => { this.config.onStreamEvent?.(event); };
    const streamDeps = { resolve: chain.request, onEvent, onMockConnection: config.onMockConnection };

    this.fetchInterceptor = new FetchInterceptor(chain, config.onStreamResponse);
    this.xhrInterceptor = new XhrInterceptor(chain, onEvent);
    this.eventSourceInterceptor = new EventSourceInterceptor(streamDeps);
    this.webSocketInterceptor = new WebSocketInterceptor(streamDeps);

    config.globalInterceptors?.forEach((interceptor) => this.addInterceptor(interceptor));
  }

  addInterceptor<Body = unknown, Meta = unknown>(interceptor: Omit<Interceptor<Body, Meta>, 'id'>): InterceptorHandle {
    return this.interceptorManager.addInterceptor(interceptor as Omit<Interceptor, 'id'>);
  }

  removeInterceptor(id: string): boolean {
    return this.interceptorManager.removeInterceptor(id);
  }

  getInterceptorManager(): InterceptorManager {
    return this.interceptorManager;
  }

  getInterceptors(): readonly Interceptor[] {
    return this.interceptorManager.getInterceptors();
  }

  start(): void {
    if (this.started) return;
    if (this.config.enableXHR) this.xhrInterceptor.start();
    if (this.config.enableFetch) this.fetchInterceptor.start();
    if (this.config.enableEventSource) this.eventSourceInterceptor.start();
    if (this.config.enableWebSocket) this.webSocketInterceptor.start();
    this.started = true;
  }

  stop(): void {
    if (this.config.enableXHR) this.xhrInterceptor.stop();
    if (this.config.enableFetch) this.fetchInterceptor.stop();
    if (this.config.enableEventSource) this.eventSourceInterceptor.stop();
    if (this.config.enableWebSocket) this.webSocketInterceptor.stop();
    this.started = false;
  }

  isStarted(): boolean {
    return this.started;
  }

  static create(config?: AjaxInterceptorConfig): AjaxInterceptor {
    return new AjaxInterceptor(config);
  }
}
