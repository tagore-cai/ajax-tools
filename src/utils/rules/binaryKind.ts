/** 二进制文件的简单分类：图片 / 视频 / 音频 / PDF / 压缩包 / 其他。 */
export type BinaryKind = 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'other';

const ARCHIVE_EXT = /^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst)$/i;

export function binaryKindOf(mime?: string, name?: string): BinaryKind {
  const m = String(mime ?? '').toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m.includes('pdf')) return 'pdf';
  if (
    m.includes('zip') ||
    m.includes('rar') ||
    m.includes('7z') ||
    m.includes('tar') ||
    m.includes('gzip') ||
    m.includes('compressed')
  ) {
    return 'archive';
  }
  const ext =
    String(name ?? '')
      .split('.')
      .pop() ?? '';
  if (ARCHIVE_EXT.test(ext)) return 'archive';
  if (/^(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(ext)) return 'image';
  if (/^(mp4|webm|mov|mkv|avi|m4v)$/i.test(ext)) return 'video';
  if (/^(mp3|wav|ogg|flac|aac|m4a)$/i.test(ext)) return 'audio';
  if (/^pdf$/i.test(ext)) return 'pdf';
  return 'other';
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '-';
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
  return (size / 1024 / 1024).toFixed(2) + ' MB';
}
