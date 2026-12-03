/**
 * JSON 文本美化。
 *
 * 捕获到的响应体基本都是压缩过的一行，直接塞进编辑器（侧栏内联框 / 弹窗 Monaco）只有一行，
 * 所以「入库」和「打开编辑器」两处都要过一遍这里。
 *
 * 只在**确实是 JSON** 时格式化：SSE（`event: ...` / `data: ...`）、WebSocket 帧（`> {...}`）、
 * 纯文本、JS 函数体、Mock.js 模板都必须原样返回，否则会把规则内容改坏。
 */
const PRETTY_INDENT = 4;
/**
 * 超过这个长度就不再美化：几十万字符的响应体格式化后存储翻倍、Monaco 渲染也吃力，
 * 这种体量更适合在编辑器里手动点「≡ 格式化」按需处理。
 */
const MAX_PRETTY_LENGTH = 200_000;

export function prettyJsonIfValid(text: unknown): string {
  if (typeof text !== 'string') return '';
  if (text.length < 2 || text.length > MAX_PRETTY_LENGTH) return text;
  const trimmed = text.trim();
  // 快速排除：JSON 根节点只可能是对象或数组，省掉 SSE / 文本的大量无谓 parse
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, PRETTY_INDENT);
  } catch {
    return text;
  }
}
