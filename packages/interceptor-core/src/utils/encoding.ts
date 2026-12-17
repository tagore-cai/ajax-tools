/**
 * 二进制 <-> base64 编解码（跨 world 传输专用）。
 *
 * 二进制 Blob 从 IDB 经 background → content → MAIN world 传递时类型会丢失，
 * 只能走 base64 字符串。以前这个转换在四个地方各写了一遍（background、
 * content 的捕获上报、pageScript 的解码、流引擎的帧上报），这里收敛为一份。
 */

/** ArrayBuffer / TypedArray → base64（分块，避免超长参数栈溢出） */
export function bytesToBase64(data: ArrayBuffer | ArrayBufferView): string {
  const bytes = data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** base64 → Uint8Array（仅供本文件的 Blob 重建使用） */
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** base64 → Blob（mime 缺省 application/octet-stream） */
export function base64ToBlob(base64: string, mime?: string): Blob {
  const bytes = base64ToBytes(base64);
  // 显式拷贝到独立 ArrayBuffer：Blob 不接受 SharedArrayBuffer 支撑的视图
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new Blob([buffer], { type: mime || 'application/octet-stream' });
}

/**
 * 任意载荷 → 可跨 world 传输的 { body, isBase64 }。
 * 文本直出；ArrayBuffer / TypedArray 转 base64；其余按 JSON 序列化。
 * 捕获上报与流引擎帧上报共用这一份。
 */
export function encodeBody(data: unknown): { body: string; isBase64: boolean } {
  if (data == null) return { body: '', isBase64: false };
  if (typeof data === 'string') return { body: data, isBase64: false };
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return { body: bytesToBase64(data), isBase64: true };
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    // Blob 同步无法读取，交给调用方走异步路径；这里退化为空 body 而不是错误字符串
    return { body: '', isBase64: false };
  }
  try { return { body: JSON.stringify(data), isBase64: false }; } catch { return { body: String(data), isBase64: false }; }
}

/**
 * 任意载荷的异步版本：Blob 通过 arrayBuffer() 读取后转为 base64；
 * 其它类型与 encodeBody 同步结果一致。捕获上报、Mock 流发送等场景共用这一份。
 */
export async function encodeBodyAsync(data: unknown): Promise<{ body: string; isBase64: boolean }> {
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    try {
      return { body: bytesToBase64(await data.arrayBuffer()), isBase64: true };
    } catch {
      return { body: '', isBase64: false };
    }
  }
  return encodeBody(data);
}
