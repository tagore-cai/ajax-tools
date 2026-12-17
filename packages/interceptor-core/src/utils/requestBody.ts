export async function readRequestBody(request: Request, timeoutMs = 250, maxBytes = 4 * 1024 * 1024): Promise<string | undefined> {
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    const cloned = request.clone().body?.getReader();
    if (!cloned) return undefined;
    reader = cloned as ReadableStreamDefaultReader<Uint8Array>;
  } catch {
    // body 已使用/锁定或环境不支持 clone：按读取失败处理，不把异常抛给调用方
    return undefined;
  }
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    void reader.cancel().catch(() => {});
  };
  const timer = setTimeout(cancel, timeoutMs);
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (cancelled) return undefined;
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) { cancel(); return undefined; }
      text += decoder.decode(value, { stream: true });
    }
  } catch { return undefined; } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}
