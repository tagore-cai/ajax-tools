/**
 * 拦截器管理器：一条同步链，别处没有第二份。
 *
 * 为什么只有同步版本：XHR 的 open/send 与 EventSource/WebSocket 的构造都在同步上下文里，
 * 无法 await。历史上这里还维护过一套 async 链（runRequestInterceptors/runResponseInterceptors），
 * 但四个引擎一律优先用同步通道，async 链从未被执行 —— 连同 `delay`、per-interceptor `error`
 * 一起属于「写了但没生效」的代码，已删除。
 */

import type { AjaxRequest, AjaxResponse, Interceptor } from '../types';

// 拦截器句柄，用于移除拦截器
export interface InterceptorHandle {
  id: string;
  remove: () => boolean;
}

export class InterceptorManager {
  private interceptors: Interceptor[] = [];

  addInterceptor<Body = unknown, Meta = unknown>(interceptor: Omit<Interceptor<Body, Meta>, 'id'> & Partial<Pick<Interceptor, 'id'>>): InterceptorHandle {
    const id = interceptor.id || `interceptor_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    this.interceptors.push({ ...interceptor, id, priority: interceptor.priority ?? 0 } as Interceptor);
    this.sortInterceptors();
    return { id, remove: () => this.removeInterceptor(id) };
  }

  removeInterceptor(id: string): boolean {
    const before = this.interceptors.length;
    this.interceptors = this.interceptors.filter((interceptor) => interceptor.id !== id);
    return before !== this.interceptors.length;
  }

  /** 请求阶段：按 priority 升序 */
  private sortInterceptors(): void {
    this.interceptors.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
  }

  getInterceptors(): readonly Interceptor[] {
    return [...this.interceptors];
  }

  /**
   * 请求拦截链。拦截器可原地改写 request，也可返回新对象（浅合并）。
   * mock 由拦截器写 `request.mock` 声明，引擎据此短路，不存在第二条 mock 通路。
   */
  runRequestInterceptors(request: AjaxRequest): AjaxRequest {
    let processed = { ...request };
    for (const interceptor of this.interceptors) {
      if (interceptor.condition && !interceptor.condition(processed)) continue;
      if (interceptor.request) {
        try {
          const result = interceptor.request(processed);
          if (result) processed = { ...processed, ...result };
        } catch (error) {
          console.error(`[ajaxInterceptor] 请求拦截器 ${interceptor.id} 出错:`, error);
        }
      }
      if (interceptor.onBeforeRequest) {
        try { interceptor.onBeforeRequest(processed); } catch { /* 通知失败不影响请求 */ }
      }
    }
    return processed;
  }

  /** 响应拦截链：按 priority 逆序（后加的先处理，与请求相反） */
  runResponseInterceptors(response: AjaxResponse): AjaxResponse {
    let processed = { ...response };
    const requestOf = (current: AjaxResponse): AjaxRequest =>
      (current.meta?.request as AjaxRequest | undefined) ?? {
        url: current.url,
        method: 'GET',
        headers: {},
        originalRequest: current.originalResponse as AjaxRequest['originalRequest'],
      };
    for (let i = this.interceptors.length - 1; i >= 0; i--) {
      const interceptor = this.interceptors[i];
      if (!interceptor) continue;
      if (interceptor.condition && !interceptor.condition(requestOf(processed))) continue;
      if (interceptor.response) {
        try {
          const result = interceptor.response(processed);
          if (result) processed = { ...processed, ...result };
        } catch (error) {
          console.error(`[ajaxInterceptor] 响应拦截器 ${interceptor.id} 出错:`, error);
        }
      }
      if (interceptor.onResponseProcessed) {
        try { interceptor.onResponseProcessed(processed); } catch { /* 通知失败不影响响应 */ }
      }
    }
    return processed;
  }

  /** 错误链：逆序，处理过的错误不再原样抛出 */
  runErrorInterceptors(error: unknown): unknown {
    let result = error;
    for (let i = this.interceptors.length - 1; i >= 0; i--) {
      const interceptor = this.interceptors[i];
      if (!interceptor?.error) continue;
      try {
        const next = interceptor.error(result);
        if (next !== undefined) result = next;
      } catch (err) {
        console.error(`[ajaxInterceptor] 错误拦截器 ${interceptor.id} 出错:`, err);
      }
    }
    return result;
  }
}
