/**
 * 极简 ZIP 读写（零依赖）。
 *
 * 只做备份需要的两件事：把若干文件打成一个 zip、把一个 zip 读回文件表。
 * 压缩优先用浏览器内置的 deflate-raw（CompressionStream），不可用时退化为 store（不压缩），
 * 两种情况读取端都支持 —— 所以老备份、手改过的 zip 都能读。
 *
 * 不支持的：加密、分卷、ZIP64（备份不可能超过 4GB，超出即报错而不是静默截断）。
 */

export interface ZipFileInput {
  name: string;
  data: Uint8Array;
  /** zip 内时间戳，默认当前时间 */
  date?: Date;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** DOS 时间/日期（zip 只支持 2 秒精度） */
function dosDateTime(date: Date): { time: number; date: number } {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const d = (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, date: d };
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function createZip(files: ZipFileInput[]): Promise<Blob> {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(file.data);
    const deflated = await deflateRaw(file.data);
    // 压缩后反而更大（小文件常见）就存原文
    const useDeflate = deflated !== null && deflated.length < file.data.length;
    const body = useDeflate ? deflated! : file.data;
    const method = useDeflate ? 8 : 0;
    const { time, date } = dosDateTime(file.date ?? new Date());

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);           // version needed
    lv.setUint16(6, 0x0800, true);       // flags: UTF-8 文件名
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, file.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    chunks.push(local, body);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);           // version made by
    cv.setUint16(6, 20, true);           // version needed
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, file.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);           // extra len
    cv.setUint16(32, 0, true);           // comment len
    cv.setUint16(34, 0, true);           // disk start
    cv.setUint16(36, 0, true);           // internal attrs
    cv.setUint32(38, 0, true);           // external attrs
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += local.length + body.length;
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...chunks, ...central, eocd] as BlobPart[], { type: 'application/zip' });
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** 读 zip：只解析中央目录 + 局部头，足够覆盖自己导出的备份 */
export async function readZip(blob: Blob): Promise<ZipEntry[]> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(buf.buffer);
  if (buf.length < 22) throw new Error('不是有效的 zip 文件');
  const requireRange = (offset: number, size: number, label: string): void => {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > buf.length) {
      throw new Error(`zip ${label}越界`);
    }
  };

  // EOCD 在文件末尾，注释最长 65535，从后往前找
  let eocd = -1;
  const limit = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= limit; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件');
  requireRange(eocd, 22, '目录尾');
  const count = view.getUint16(eocd + 10, true);
  let ptr = view.getUint32(eocd + 16, true);
  const centralSize = view.getUint32(eocd + 12, true);
  requireRange(ptr, centralSize, '中央目录');
  const centralEnd = ptr + centralSize;

  const out: ZipEntry[] = [];
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    requireRange(ptr, 46, '中央目录项');
    if (view.getUint32(ptr, true) !== 0x02014b50) throw new Error('zip 中央目录损坏');
    const method = view.getUint16(ptr + 10, true);
    const expectedCrc = view.getUint32(ptr + 16, true);
    const compSize = view.getUint32(ptr + 20, true);
    const uncompSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localOffset = view.getUint32(ptr + 42, true);
    requireRange(ptr + 46, nameLen, '文件名');
    const name = decoder.decode(buf.subarray(ptr + 46, ptr + 46 + nameLen));
    if (!name || names.has(name)) throw new Error(`zip 文件名为空或重复：${name}`);
    names.add(name);

    // 局部头里的文件名/扩展区长度可能与中央目录不同，必须重新读
    requireRange(localOffset, 30, '局部头');
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error(`zip 局部头损坏：${name}`);
    const localMethod = view.getUint16(localOffset + 8, true);
    if (localMethod !== method) throw new Error(`zip 压缩方式不一致：${name}`);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    requireRange(dataStart, compSize, name);
    const raw = buf.slice(dataStart, dataStart + compSize);

    if (method !== 0 && method !== 8) throw new Error(`zip 压缩方式不受支持：${name}`);
    const data = method === 8 ? await inflateRaw(raw) : raw;
    if (data.length !== uncompSize) throw new Error(`zip 文件长度不一致：${name}`);
    if (crc32(data) !== expectedCrc) throw new Error(`zip 校验失败：${name}`);
    out.push({ name, data });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  if (ptr > centralEnd) throw new Error('zip 中央目录越界');
  return out;
}
