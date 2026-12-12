#!/usr/bin/env node
/**
 * ajax-tools mock 服务（零依赖，Node >= 18）
 *
 * 职责：
 *   1. 静态托管测试页（mock/public）
 *   2. 提供各类被测接口：JSON / 文本 / 状态码 / 请求方法 / 编码 / 压缩 / 流式 / 异常 / 跨域 / WebSocket
 *   3. 记录收到的请求（/__log），用于断言「声明式 mock 命中后没有再打真实网络」
 *
 * 启动：node mock/server.mjs            （默认 http://localhost:5178）
 *      PORT=6000 node mock/server.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 5178);
const HOST = process.env.HOST || '127.0.0.1';

/* ------------------------------------------------------------------ 请求日志 */

const MAX_LOG = 500;
/** @type {Array<Record<string, unknown>>} */
const requestLog = [];

function logRequest(req, url, bodyLength) {
  requestLog.push({
    at: new Date().toISOString(),
    method: req.method,
    path: url.pathname,
    query: url.search,
    origin: req.headers.origin ?? '',
    length: bodyLength,
    // 便于快速核对「规则是否真的改写了请求」
    contentType: req.headers['content-type'] ?? '',
    customHeader: req.headers['x-mock-header'] ?? '',
  });
  if (requestLog.length > MAX_LOG) {
    requestLog.shift();
  }
}

/* ------------------------------------------------------------------ 响应工具 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '', 'utf8');
  res.writeHead(status, {
    'content-length': String(buf.length),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(buf);
}

function json(res, data, status = 200, headers = {}) {
  send(res, status, JSON.stringify(data), { 'content-type': 'application/json; charset=utf-8', ...headers });
}

function text(res, body, type = 'text/plain; charset=utf-8', status = 200, headers = {}) {
  send(res, status, body, { 'content-type': type, ...headers });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ 请求回显 */

/** 表单（含重复 key）解析：a=1&a=2 → { a: ['1','2'] } */
function parseForm(raw) {
  const out = {};
  for (const [key, value] of new URLSearchParams(raw)) {
    if (key in out) {
      out[key] = [].concat(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

async function buildEcho(req, url) {
  const buf = await readBody(req);
  const contentType = String(req.headers['content-type'] ?? '');
  let body;
  let bodyKind = 'empty';

  if (buf.length) {
    if (contentType.includes('application/json')) {
      bodyKind = 'json';
      try {
        body = JSON.parse(buf.toString('utf8'));
      } catch {
        body = buf.toString('utf8');
        bodyKind = 'json-invalid';
      }
    } else if (contentType.includes('application/x-www-form-urlencoded')) {
      bodyKind = 'form';
      body = parseForm(buf.toString('utf8'));
    } else if (contentType.includes('multipart/form-data')) {
      bodyKind = 'multipart';
      const raw = buf.toString('utf8');
      body = {
        // 只统计分段名，足够验证「FormData 是否被完整送出 / 改写」
        fields: [...raw.matchAll(/name="([^"]+)"/g)].map((m) => m[1]),
        bytes: buf.length,
      };
    } else if (/^text\//.test(contentType)) {
      bodyKind = 'text';
      body = buf.toString('utf8');
    } else {
      bodyKind = 'binary';
      body = { base64: buf.toString('base64'), bytes: buf.length };
    }
  }

  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    headers[key] = Array.isArray(value) ? value : String(value ?? '');
  }

  return {
    method: req.method,
    path: url.pathname,
    search: url.search,
    // 保留原始 query 顺序与重复 key，方便验证 URL 改写
    queryPairs: [...url.searchParams.entries()],
    headers,
    bodyKind,
    body,
    bodyBytes: buf.length,
    receivedAt: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ WebSocket */

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function wsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function handleUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  requestLog.push({
    at: new Date().toISOString(),
    method: 'WS',
    path: req.url ?? '',
    query: '',
    origin: req.headers.origin ?? '',
    length: 0,
  });

  let buffer = Buffer.concat(head ? [head] : []);
  let closed = false;

  const write = (opcode, payload) => {
    if (closed) return;
    try {
      socket.write(wsFrame(opcode, payload));
    } catch {
      closed = true;
    }
  };

  const push = (msg) => write(0x1, msg);

  // 握手后立刻推一条，验证「服务端主动推送」路径
  setTimeout(() => push('[server] connected'), 30);
  // 周期性推送，验证长连接在页面上持续收到消息
  const timer = setInterval(() => push(`[server] tick ${Date.now()}`), 1500);

  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    try {
      socket.end(wsFrame(0x8, ''));
    } catch {
      /* ignore */
    }
  };
  socket.on('close', () => {
    closed = true;
    clearInterval(timer);
  });
  socket.on('error', () => {
    closed = true;
    clearInterval(timer);
  });

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let len = buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buffer.length < 4) return;
        len = buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buffer.length < 10) return;
        len = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + len) return;

      let payload = buffer.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
      }
      buffer = buffer.subarray(offset + maskLen + len);

      if (opcode === 0x8) {
        close();
        return;
      }
      if (opcode === 0x9) {
        write(0xa, payload);
        continue;
      } // ping → pong
      if (opcode === 0x1 || opcode === 0x2) {
        const msg = payload.toString('utf8');
        if (msg === 'bye') {
          close();
          return;
        }
        write(opcode, `[echo] ${msg}`);
      }
    }
  });
}

/* ------------------------------------------------------------------ SSE 变体 */

/**
 * 各变体只改「协议外壳」，帧内容一致：
 * content-type 写法、状态码、事件名 —— 这些都是 U-Network 分组判定的输入。
 */
const SSE_VARIANTS = {
  'with-charset': { status: 200, contentType: 'text/event-stream; charset=utf-8', count: 5 },
  plain: { status: 200, contentType: 'text/event-stream', count: 5 },
  upper: { status: 200, contentType: 'TEXT/EVENT-STREAM', count: 3 },
  'no-mime': { status: 200, count: 3 },
  error: { status: 500, contentType: 'text/event-stream', count: 2 },
  post: { status: 200, contentType: 'text/event-stream', count: 3 },
  named: { status: 200, contentType: 'text/event-stream; charset=utf-8', count: 3, named: true },
};

function streamSse(req, res, url, variant) {
  const config = SSE_VARIANTS[variant] ?? SSE_VARIANTS['with-charset'];
  const keep = url.searchParams.get('keep') === '1';
  res.writeHead(config.status, {
    ...(config.contentType ? { 'content-type': config.contentType } : {}),
    'cache-control': 'no-cache, no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  let id = 0;
  const sendEvent = () => {
    id += 1;
    if (config.named) {
      // 自定义事件名 + 一条「只有注释」的 keepalive 帧：最容易在分组/过滤里被丢掉
      if (id === 1) {
        res.write(': keepalive\n\n');
      }
      const name = id === 2 ? 'tick' : 'message';
      res.write(`id: ${id}\nevent: ${name}\ndata: ${JSON.stringify({ id, variant, text: `第 ${id} 条` })}\n\n`);
      return;
    }
    res.write(
      `id: ${id}\nevent: message\ndata: ${JSON.stringify({ id, variant, text: `第 ${id} 条消息`, at: Date.now() })}\n\n`,
    );
  };

  sendEvent();
  const timer = setInterval(() => {
    sendEvent();
    if (!keep && id >= config.count) {
      clearInterval(timer);
      res.write('event: done\ndata: [DONE]\n\n');
      res.end();
    }
  }, 300);
  res.on('close', () => clearInterval(timer));
  return undefined;
}

/* ------------------------------------------------------------------ 路由 */

async function handle(req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${HOST}:${PORT}`}`);
  const pathname = url.pathname;
  const method = (req.method ?? 'GET').toUpperCase();

  // ---------- 内省：日志 / 健康检查（测试脚本用，不属于被测接口） ----------
  if (pathname === '/__ping') {
    logRequest(req, url, 0);
    return json(res, { ok: true, port: PORT, at: Date.now() });
  }
  if (pathname === '/__log') {
    return json(res, { count: requestLog.length, entries: requestLog });
  }
  if (pathname === '/__log/clear') {
    requestLog.length = 0;
    return json(res, { ok: true });
  }
  // 浏览器总会请求 favicon：给个空响应，避免测试页控制台出现无意义的 404
  if (pathname === '/favicon.ico') {
    res.writeHead(204).end();
    return undefined;
  }

  // ---------- 接口 ----------
  if (pathname.startsWith('/api/')) {
    if (method !== 'HEAD') {
      // HEAD 不打日志体（无 body），其余在这里统一记一条，异常接口内部会再补 detail
      logRequest(req, url, Number(req.headers['content-length'] ?? 0));
    } else {
      logRequest(req, url, 0);
    }
  }

  // —— 基础 JSON ——
  if (pathname === '/api/json/simple') {
    return json(res, { code: 0, msg: 'ok', data: { id: 1, name: 'real-server', tags: ['a', 'b'] } });
  }
  if (pathname === '/api/json/sse-shaped') {
    return json(res, { payload: 'event: message\ndata: this is JSON text, not an SSE frame\n\n' });
  }
  if (pathname === '/api/json/array') {
    return json(
      res,
      Array.from({ length: 3 }, (_, i) => ({ id: i + 1, title: `real item ${i + 1}` })),
    );
  }
  if (pathname === '/api/json/nested') {
    return json(res, {
      level1: { level2: { level3: { level4: { level5: { level6: { value: 'deep', list: [1, 2, 3] } } } } } },
      arr: [
        [1, 2],
        [3, 4],
      ],
    });
  }
  if (pathname === '/api/json/big') {
    const count = Number(url.searchParams.get('count') || 2000);
    const list = Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      name: `user-${i + 1}`,
      email: `user${i + 1}@example.com`,
      desc: 'x'.repeat(120),
      nested: { score: i % 100, tags: ['t1', 't2'] },
    }));
    return json(res, { total: count, list });
  }
  if (pathname === '/api/json/empty') return json(res, {});
  if (pathname === '/api/json/null') return json(res, null);
  if (pathname === '/api/json/unicode') {
    return json(res, {
      cn: '中文测试',
      emoji: '🎉🚀',
      quotes: 'a"b\'c',
      backslash: 'C:\\path\\to',
      lineSeparator: 'a\u2028b',
      tab: 'a\tb',
      html: '<b>not bold</b>',
    });
  }
  if (pathname === '/api/json/invalid') {
    // content-type 声明 JSON，但内容是坏 JSON —— 验证页面 JSON.parse 兜底
    return text(res, '{"code": 0, "data": [1,2,', 'application/json; charset=utf-8');
  }
  if (pathname === '/api/json/bom') {
    // UTF-8 BOM + JSON：JSON.parse 会因 BOM 抛错，是常见真实坑
    return send(
      res,
      200,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"bom":true,"msg":"带BOM的JSON"}', 'utf8')]),
      {
        'content-type': 'application/json; charset=utf-8',
      },
    );
  }

  // —— 文本类 ——
  if (pathname === '/api/text/plain') return text(res, '纯文本响应 plain text 中文', 'text/plain; charset=utf-8');
  if (pathname === '/api/text/html') {
    return text(res, '<div class="card"><h1>HTML 片段</h1><p>来自 mock 服务</p></div>', 'text/html; charset=utf-8');
  }
  if (pathname === '/api/xml') {
    return text(
      res,
      '<?xml version="1.0" encoding="UTF-8"?><root><item id="1">中文</item><item id="2">second</item></root>',
      'application/xml; charset=utf-8',
    );
  }
  if (pathname === '/api/csv') return text(res, 'id,name,score\n1,张三,90\n2,李四,85\n', 'text/csv; charset=utf-8');
  if (pathname === '/api/js') {
    return text(
      res,
      'window.__MOCK_JS__ = { from: "server", value: 42 };\nconsole.log("mock js loaded");',
      'application/javascript; charset=utf-8',
    );
  }
  if (pathname === '/api/empty-body') return send(res, 200, '', { 'content-type': 'text/plain; charset=utf-8' });
  if (pathname === '/api/charset/gbk') {
    // GBK 编码的「中文测试」：fetch 若硬用 UTF-8 解码会乱码，XHR 会按 charset 正确解码
    return send(res, 200, Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]), {
      'content-type': 'text/plain; charset=gbk',
    });
  }

  // —— 状态码 ——
  const statusMatch = pathname.match(/^\/api\/status\/(\d{3})$/);
  if (statusMatch) {
    const code = Number(statusMatch[1]);
    if ([204, 205, 304].includes(code)) {
      res.writeHead(code, { 'cache-control': 'no-store' });
      return res.end();
    }
    return json(res, { code, msg: `server returned ${code}` }, code);
  }
  if (pathname === '/api/redirect') {
    res.writeHead(302, { location: '/api/json/simple', 'cache-control': 'no-store' });
    return res.end();
  }

  // —— 延迟 / 挂起 / 断连 ——
  if (pathname === '/api/slow') {
    await sleep(Number(url.searchParams.get('ms') || 1500));
    return json(res, { slow: true, ms: Number(url.searchParams.get('ms') || 1500) });
  }
  if (pathname === '/api/hang') {
    // 永不响应：验证 timeout / abort 生命周期（60s 后兜底断开，避免连接泄漏）
    const timer = setTimeout(() => {
      try {
        req.socket.destroy();
      } catch {
        /* ignore */
      }
    }, 60_000);
    res.on('close', () => clearTimeout(timer));
    return undefined;
  }
  if (pathname === '/api/reset') {
    // 直接断连：fetch 抛 TypeError，XHR 触发 error 事件
    req.socket.destroy();
    return undefined;
  }

  // —— 请求方法 / body 回显 ——
  if (pathname.startsWith('/api/echo')) {
    const echo = await buildEcho(req, url);
    return json(res, echo);
  }

  // —— 查询参数 ——
  if (pathname === '/api/query') {
    return json(res, {
      raw: url.search,
      pairs: [...url.searchParams.entries()],
      keyword: url.searchParams.get('keyword'),
      tags: url.searchParams.getAll('tag'),
      empty: url.searchParams.get('empty'),
      plus: url.searchParams.get('sp'),
    });
  }
  if (pathname.startsWith('/api/path/')) {
    return json(res, { path: decodeURIComponent(pathname), rawPath: pathname });
  }

  // —— 响应头 ——
  if (pathname === '/api/headers/custom') {
    return json(res, { ok: true, note: '带自定义响应头' }, 200, {
      'x-custom-a': 'alpha',
      // 注意：Node 的 writeHead 只接受合法的 header 字符，这里必须是 ASCII
      'x-custom-b': 'beta',
      'x-request-id': crypto.randomUUID(),
    });
  }
  if (pathname === '/api/headers/cookie') {
    res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/; HttpOnly']);
    return json(res, { ok: true, cookies: 2 });
  }
  if (pathname === '/api/gzip') {
    const payload = zlib.gzipSync(
      Buffer.from(JSON.stringify({ gzip: true, msg: '压缩响应', list: [1, 2, 3] }), 'utf8'),
    );
    return send(res, 200, payload, {
      'content-type': 'application/json; charset=utf-8',
      'content-encoding': 'gzip',
    });
  }
  if (pathname === '/api/binary/png') {
    // 1x1 透明 PNG
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    return send(res, 200, png, { 'content-type': 'image/png' });
  }
  if (pathname === '/api/download/file') {
    const body = Buffer.from('这是一个下载文件的内容\nline2\n', 'utf8');
    return send(res, 200, body, {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="mock-file.txt"',
    });
  }

  // —— 流式 ——
  // /api/sse（等价 /api/sse/with-charset）、/api/sse/plain、/api/sse/upper、
  // /api/sse/no-mime 不回 Content-Type，用于验证 Accept 请求头分类；其他变体改 content-type / 状态码 / 事件名
  if (pathname === '/api/sse' || pathname.startsWith('/api/sse/')) {
    const variant = pathname === '/api/sse' ? 'with-charset' : pathname.slice('/api/sse/'.length);
    return streamSse(req, res, url, variant);
  }
  if (pathname === '/api/ndjson') {
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    let i = 0;
    const timer = setInterval(() => {
      i += 1;
      res.write(`${JSON.stringify({ seq: i, text: `chunk ${i}`, at: Date.now() })}\n`);
      if (i >= 10) {
        clearInterval(timer);
        res.end();
      }
    }, 120);
    res.on('close', () => clearInterval(timer));
    return undefined;
  }
  if (pathname === '/api/chunked') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    let i = 0;
    const timer = setInterval(() => {
      i += 1;
      res.write(`chunk-${i};`);
      if (i >= 8) {
        clearInterval(timer);
        res.end('end');
      }
    }, 100);
    res.on('close', () => clearInterval(timer));
    return undefined;
  }

  // —— 跨域 ——
  if (pathname.startsWith('/api/cors/')) {
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type,x-mock-header',
      'access-control-expose-headers': 'x-custom-a',
    };
    if (method === 'OPTIONS') {
      res.writeHead(204, { ...corsHeaders, 'access-control-max-age': '600' });
      return res.end();
    }
    if (pathname === '/api/cors/preflight') return json(res, { ok: true, preflight: true }, 200, corsHeaders);
    if (pathname === '/api/cors/simple') return json(res, { ok: true, cors: '*', note: '跨域响应' }, 200, corsHeaders);
    // 不带 ACAO：浏览器会拦掉，用于验证 no-cors / 错误提示
    if (pathname === '/api/cors/blocked') return json(res, { ok: true, cors: 'missing' });
  }

  // ---------- 静态资源 ----------
  const filePath = safeJoin(PUBLIC_DIR, pathname === '/' ? '/index.html' : pathname);
  if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    return send(res, 200, fs.readFileSync(filePath), { 'content-type': MIME[ext] ?? 'application/octet-stream' });
  }
  // 测试页要 import /cases.mjs（及其依赖 ruleFixture.mjs）：直接从 mock/ 根目录读
  if (pathname === '/cases.mjs' || pathname === '/ruleFixture.mjs') {
    return send(res, 200, fs.readFileSync(path.join(ROOT, pathname.slice(1))), { 'content-type': MIME['.mjs'] });
  }

  text(res, `404 Not Found: ${method} ${pathname}`, 'text/plain; charset=utf-8', 404);
}

/** 目录穿越防护 */
function safeJoin(base, urlPath) {
  const target = path.normalize(path.join(base, decodeURIComponent(urlPath)));
  return target.startsWith(base) ? target : null;
}

/* ------------------------------------------------------------------ 启动 */

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error('[mock] handler error:', error);
    if (!res.headersSent) {
      text(res, `mock server error: ${error?.message ?? error}`, 'text/plain; charset=utf-8', 500);
    } else {
      res.end();
    }
  });
});

server.on('upgrade', (req, socket, head) => {
  if ((req.url ?? '').startsWith('/ws')) return handleUpgrade(req, socket, head);
  socket.destroy();
});

server.listen(PORT, HOST, () => {
  const base = `http://localhost:${PORT}`;
  console.log(`[mock] 测试页  ${base}/`);
  console.log(`[mock] 请求日志 ${base}/__log   清空 ${base}/__log/clear`);
  console.log(`[mock] 跨域基址 http://127.0.0.1:${PORT}`);
});
