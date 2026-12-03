/**
 * 运行期能力登记表（background 侧）。
 *
 * webRequest 观察者装没装上，只有它自己知道；而面板握手时需要把这份能力报给 UI。
 * 单独放一个模块，避免 netObserver ↔ captureBus 互相 import 成环。
 */

let netObserverAvailable = false;

export function markNetObserver(available: boolean): void {
  netObserverAvailable = available;
}

export function isNetObserverAvailable(): boolean {
  return netObserverAvailable;
}
