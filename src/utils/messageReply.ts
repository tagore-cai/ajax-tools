/**
 * runtime.onMessage 响应兼容层。
 *
 * 背景：Chrome 101（及更早的 MV3）service worker 里，onMessage listener 用
 * `return Promise` 的方式异步响应是不可靠的——实测消息端口会在响应到达前关闭，
 * 发送方收到 "The message port closed before a response was received."。
 * 用 `sendResponse()` 回调 + `return true` 则正常。
 *
 * 对照实验（Chrome 101.0.4950.0）：
 *   - `return Promise.resolve(x)`        → port closed
 *   - `return async () => x`             → port closed
 *   - `sendResponse(x); return true`     → OK
 *
 * 新版本 Chrome 两种都支持，所以这个适配对高版本无副作用。
 *
 * 用法：把原来的 listener（可能返回 Promise / 值 / undefined）交给 withReply：
 *   browser.runtime.onMessage.addListener(withReply((message, sender) => {
 *     if (msg.type !== 'x') return undefined;   // 不处理，交给别的 listener
 *     return doAsync();                          // 返回值/Promise 都会作为响应
 *   }));
 *
 * 约定：handler 返回 undefined 表示"不处理此消息"，此时不调用 sendResponse，
 * 让其它 listener 有机会处理（与原生返回 undefined 行为一致）。
 */
/** onMessage sender 的最小结构（不依赖具体浏览器类型的导出名）。 */
export interface ReplySender {
  id?: string;
  url?: string;
  frameId?: number;
  tab?: { id?: number };
}

export type MessageHandler = (
  message: unknown,
  sender: ReplySender,
) => unknown | Promise<unknown>;

export function withReply(handler: MessageHandler) {
  return (message: unknown, sender: ReplySender, sendResponse: (response?: unknown) => void): boolean | void => {
    let result: unknown;
    try {
      result = handler(message, sender);
    } catch (error) {
      // 同步抛错也要给出响应，避免端口关闭
      sendResponse({ error: error instanceof Error ? error.message : String(error) });
      return true;
    }
    if (result === undefined) return undefined; // 不处理，交给其它 listener
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      Promise.resolve(result)
        .then((value) => sendResponse(value ?? null))
        .catch((error) => sendResponse({ error: error instanceof Error ? error.message : String(error) }));
      return true; // 保持端口打开，等异步 sendResponse
    }
    // 同步值也走回调，行为统一
    sendResponse(result);
    return undefined;
  };
}
