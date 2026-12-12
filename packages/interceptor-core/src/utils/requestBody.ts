export async function readRequestBody(request: Request, timeoutMs = 250, maxBytes = 4 * 1024 * 1024): Promise<string | undefined> {
  const reader = request.clone().body?.getReader();
  if (!reader) return undefined;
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
