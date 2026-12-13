/**
 * mock 测试用例的唯一来源（页面与自动化脚本共用）。
 *
 * 每个用例：
 *   - path       请求路径（务必带 `?case=<id>` 标记，规则按该标记精确匹配，用例之间永不串味）
 *   - transports 参与的传输方式（默认 fetch + xhr）
 *   - rule       该用例应在扩展里配置的规则（没有规则 = 只测真实链路）
 *   - verify     对页面拿到的结果做判定：pass / fail / miss（未命中规则）
 *
 * 断言的核心技巧：命中规则的响应体会带 `"__mock":"<id>"`，
 * 服务端永远不会返回这个标记，所以「body 里有标记」==「规则确实生效」。
 */

import { upgradeRule } from './ruleFixture.mjs';

const pass = (detail) => ({ state: 'pass', detail });
const fail = (detail) => ({ state: 'fail', detail });
const miss = (detail) => ({ state: 'miss', detail });

export const STATE_LABEL = {
  pass: '通过',
  fail: '失败',
  miss: '未命中',
  error: '异常',
};

/* ------------------------------------------------------------------ 规则构造 */

/**
 * 生成一条标准 HTTP 规则；body 为对象时自动转成 JSON 文本。
 *
 * 用例仍按旧形状书写（规则级 responseText / replacementUrl ...，读起来最直观），
 * 返回前经 upgradeRule 升级成当前模型：响应内容进 responses、请求改写进请求方案。
 * body 为空且没有状态码 = 这条规则只做请求改写、不动响应。
 */
export function makeRule(id, path, body, extra = {}) {
  const responseText = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
  return upgradeRule({
    key: `case-${id}`,
    open: true,
    matchType: 'normal',
    matchMethod: '',
    request: path,
    requestDes: `[mock 用例] ${id}`,
    replacementMethod: '',
    replacementUrl: '',
    replacementStatusCode: '200',
    headers: '',
    requestPayloadText: '',
    responseText,
    language: 'json',
    sseKeepOpen: false,
    ...extra,
  });
}

/* ------------------------------------------------------------------ 断言工具 */

/** 读取响应体里的 mock 标记（兼容对象 / 数组 / 带 BOM / 非 JSON 文本） */
export function readMockMarker(result) {
  const parsed = result?.parsed;
  const pick = (value) =>
    value && typeof value === 'object' && typeof value.__mock === 'string' ? value.__mock : null;
  const direct = pick(parsed);
  if (direct) return direct;
  if (Array.isArray(parsed)) {
    const first = parsed.map(pick).find(Boolean);
    if (first) return first;
  }
  const match = /"__mock"\s*:\s*"([^"]+)"/.exec(result?.body ?? '');
  return match ? match[1] : null;
}

/** 期望：响应体被替换成带该用例标记的 mock 内容 */
function expectMock(id, options = {}) {
  const { status = 200, includes = [], check } = options;
  return (result) => {
    if (result.error) return fail(`请求失败：${result.error}`);
    const marker = readMockMarker(result);
    if (marker !== id) {
      return miss(`未命中规则：响应仍来自服务端（status=${result.status}）`);
    }
    if (status !== null && result.status !== status) {
      return fail(`状态码为 ${result.status}，期望 ${status}`);
    }
    for (const snippet of includes) {
      if (!(result.body ?? '').includes(snippet)) return fail(`响应体缺少片段 ${JSON.stringify(snippet)}`);
    }
    if (check) {
      const problem = check(result);
      if (problem) return fail(problem);
    }
    return pass('命中规则，响应体已被替换');
  };
}

/** 期望：只改状态码，响应体保持服务端原始内容 */
function expectStatusOnly(status) {
  return (result) => {
    if (result.error) return fail(`请求失败：${result.error}`);
    if (readMockMarker(result)) return fail('响应体被意外改写（本用例只应改状态码）');
    if (result.status !== status) return fail(`状态码为 ${result.status}，期望 ${status}`);
    return pass(`状态码已改为 ${status}，响应体未改动`);
  };
}

/** 期望：不发生改写，只验证真实链路可用 */
function expectRaw(options = {}) {
  const { status = 200, includes = [], check, label = '真实响应正常' } = options;
  return (result) => {
    if (result.error) return fail(`请求失败：${result.error}`);
    if (status !== null && result.status !== status) return fail(`状态码为 ${result.status}，期望 ${status}`);
    for (const snippet of includes) {
      if (!(result.body ?? '').includes(snippet)) return fail(`响应体缺少片段 ${JSON.stringify(snippet)}`);
    }
    if (check) {
      const problem = check(result);
      if (problem) return fail(problem);
    }
    return pass(label);
  };
}

/** 期望：请求按预期失败（abort / timeout / 断连） */
function expectFailure(kind, check) {
  return (result) => {
    if (!result.error) return fail(`期望 ${kind} 失败，实际成功了（status=${result.status}）`);
    if (check) {
      const problem = check(result);
      if (problem) return fail(problem);
    }
    return pass(`按预期失败：${result.error}`);
  };
}

/* ------------------------------------------------------------------ 分组 */

export const GROUPS = [
  { id: 'json', title: '基础 JSON', desc: '对象 / 数组 / 深嵌套 / 大响应 / 编码与坏 JSON' },
  { id: 'content', title: '内容类型', desc: '文本 / HTML / XML / CSV / JS / 空响应 / GBK / gzip / 二进制' },
  { id: 'status', title: '状态码与重定向', desc: '404 / 500 / 401 改 200、204/304 无体、302 跳转、非 200 开关' },
  { id: 'method', title: '请求方法与请求体', desc: 'GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS + 各种 body 类型' },
  { id: 'query', title: '查询参数与路径', desc: '重复参数、中文编码、慢接口、自定义请求头' },
  { id: 'rewrite', title: '请求改写', desc: '改 URL / 方法 / 请求头 / 请求体 / 查询串；只改状态码' },
  { id: 'response', title: '响应对象行为', desc: 'status/url/headers、clone、instanceof、流式读取' },
  { id: 'special', title: '特殊调用方式', desc: 'Request/URL 入参、abort、跨域、responseType、同步 XHR、并发' },
  {
    id: 'stream',
    title: '流式与长连接',
    desc: 'SSE（真实 / mock / 发完保持长连 / 发完即断）、NDJSON、chunked、WebSocket（真实 / mock，均验证连接生命周期）',
  },
  { id: 'error', title: '异常链路', desc: '连接被重置、超时挂起、端口不通' },
];

/* ------------------------------------------------------------------ 用例 */

export const CASES = [
  /* ---------------- 基础 JSON ---------------- */
  {
    id: 'json-simple',
    group: 'json',
    title: '简单 JSON 对象',
    desc: 'GET 返回对象，规则整段替换 body',
    method: 'GET',
    path: '/api/json/simple?case=json-simple',
    rule: makeRule('json-simple', '/api/json/simple?case=json-simple', {
      __mock: 'json-simple',
      code: 0,
      msg: 'mocked by ajax-tools',
      data: { id: 999, name: 'mock-data', tags: ['x'] },
    }),
    verify: expectMock('json-simple', { includes: ['mocked by ajax-tools', '"id": 999'] }),
  },
  {
    id: 'json-array',
    group: 'json',
    title: '顶层数组响应',
    desc: '响应体是数组（不是对象）时也能替换',
    method: 'GET',
    path: '/api/json/array?case=json-array',
    rule: makeRule('json-array', '/api/json/array?case=json-array', [
      { __mock: 'json-array', id: 101, title: 'mock item' },
      { id: 102, title: 'mock item 2' },
    ]),
    verify: expectMock('json-array', { includes: ['mock item'] }),
  },
  {
    id: 'json-nested',
    group: 'json',
    title: '深层嵌套',
    desc: '6 层嵌套对象 + 二维数组',
    method: 'GET',
    path: '/api/json/nested?case=json-nested',
    rule: makeRule('json-nested', '/api/json/nested?case=json-nested', {
      __mock: 'json-nested',
      level1: { level2: { level3: { level4: { level5: { level6: { value: 'mock-deep' } } } } } },
    }),
    verify: expectMock('json-nested', { includes: ['mock-deep'] }),
  },
  {
    id: 'json-big-response',
    group: 'json',
    title: '大响应（约 600KB）',
    desc: '服务端返回 2000 条数据，规则换成小 body：验证大响应读取不被截断',
    method: 'GET',
    path: '/api/json/big?count=2000&case=json-big-response',
    rule: makeRule('json-big-response', '/api/json/big?count=2000&case=json-big-response', {
      __mock: 'json-big-response',
      replaced: true,
    }),
    verify: expectMock('json-big-response'),
  },
  {
    id: 'json-big-mock',
    group: 'json',
    title: '大 mock body（JS 生成 500 条）',
    desc: '用 JavaScript 规则现场造 500 条数据，验证大 body 回写',
    method: 'GET',
    path: '/api/json/big?count=5&case=json-big-mock',
    rule: makeRule(
      'json-big-mock',
      '/api/json/big?count=5&case=json-big-mock',
      `const list = [];
for (let i = 0; i < 500; i++) list.push({ id: i, __mock: 'json-big-mock', name: 'row-' + i });
return { total: 500, list };`,
      { language: 'javascript' },
    ),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (readMockMarker(result) !== 'json-big-mock') return miss('未命中规则');
      const parsed = result.parsed;
      if (!parsed || parsed.total !== 500) return fail(`total 应为 500，实际 ${parsed && parsed.total}`);
      if (!Array.isArray(parsed.list) || parsed.list.length !== 500) return fail('list 长度不是 500');
      return pass('500 条 mock 数据完整返回');
    },
  },
  {
    id: 'json-unicode',
    group: 'json',
    title: '中文 / emoji / 转义字符',
    desc: '验证 UTF-8 往返：中文、🎉、引号、反斜杠、\\u2028',
    method: 'GET',
    path: '/api/json/unicode?case=json-unicode',
    rule: makeRule('json-unicode', '/api/json/unicode?case=json-unicode', {
      __mock: 'json-unicode',
      cn: '中文测试通过',
      emoji: '🎉🚀',
      quotes: 'a"b\'c',
      backslash: 'C:\\path\\to',
      lineSeparator: 'a\u2028b',
    }),
    verify: (result) => {
      if (readMockMarker(result) !== 'json-unicode') return miss('未命中规则');
      const parsed = result.parsed;
      if (parsed?.cn !== '中文测试通过') return fail(`中文乱码或被截断：${JSON.stringify(parsed?.cn)}`);
      if (parsed?.emoji !== '🎉🚀') return fail(`emoji 异常：${JSON.stringify(parsed?.emoji)}`);
      if (parsed?.lineSeparator !== 'a\u2028b') return fail('\\u2028 被吃掉');
      return pass('中文 / emoji / 转义字符往返正常');
    },
  },
  {
    id: 'json-invalid',
    group: 'json',
    title: '服务端返回坏 JSON',
    desc: 'content-type 是 json 但 body 不合法；规则仍应生效',
    method: 'GET',
    path: '/api/json/invalid?case=json-invalid',
    rule: makeRule('json-invalid', '/api/json/invalid?case=json-invalid', { __mock: 'json-invalid', fixed: true }),
    verify: expectMock('json-invalid', { check: (r) => (r.parsed ? null : '替换后仍不是合法 JSON') }),
  },
  {
    id: 'json-bom',
    group: 'json',
    title: '带 UTF-8 BOM 的 JSON',
    desc: '原响应以 BOM 开头（JSON.parse 会炸），规则替换后应正常解析',
    method: 'GET',
    path: '/api/json/bom?case=json-bom',
    rule: makeRule('json-bom', '/api/json/bom?case=json-bom', { __mock: 'json-bom', ok: true }),
    verify: expectMock('json-bom', { check: (r) => (r.parsed ? null : 'BOM 未被清理，JSON 解析失败') }),
  },
  {
    id: 'json-null',
    group: 'json',
    title: 'body 为 null',
    desc: '规则返回字面量 null',
    method: 'GET',
    path: '/api/json/null?case=json-null',
    rule: makeRule('json-null', '/api/json/null?case=json-null', 'null'),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if ((result.body ?? '').trim() !== 'null') return fail(`body 为 ${JSON.stringify(result.body)}，期望 null`);
      return pass('body 为 null');
    },
  },
  {
    id: 'json-empty-object',
    group: 'json',
    title: '空对象替换',
    desc: '服务端返回 {}，规则换成有内容的对象',
    method: 'GET',
    path: '/api/json/empty?case=json-empty-object',
    rule: makeRule('json-empty-object', '/api/json/empty?case=json-empty-object', {
      __mock: 'json-empty-object',
      filled: 1,
    }),
    verify: expectMock('json-empty-object'),
  },

  /* ---------------- 内容类型 ---------------- */
  {
    id: 'content-text',
    group: 'content',
    title: '纯文本',
    desc: 'text/plain；规则用 JS 返回纯文本（非 JSON）',
    method: 'GET',
    path: '/api/text/plain?case=content-text',
    rule: makeRule(
      'content-text',
      '/api/text/plain?case=content-text',
      `return '纯文本已被替换 by __mock content-text';`,
      { language: 'javascript' },
    ),
    verify: expectRaw({ check: (r) => (r.body.includes('content-text') ? null : `body=${JSON.stringify(r.body)}`) }),
  },
  {
    id: 'content-html',
    group: 'content',
    title: 'HTML 片段',
    desc: 'text/html 响应被替换为新的 HTML',
    method: 'GET',
    path: '/api/text/html?case=content-html',
    rule: makeRule(
      'content-html',
      '/api/text/html?case=content-html',
      `return '<section data-mock="content-html"><h2>MOCK HTML</h2></section>';`,
      { language: 'javascript' },
    ),
    verify: expectRaw({ includes: ['data-mock="content-html"'] }),
  },
  {
    id: 'content-xml',
    group: 'content',
    title: 'XML',
    desc: 'application/xml 响应被替换',
    method: 'GET',
    path: '/api/xml?case=content-xml',
    rule: makeRule(
      'content-xml',
      '/api/xml?case=content-xml',
      `return '<?xml version="1.0" encoding="UTF-8"?><root mock="content-xml"><item>MOCK</item></root>';`,
      { language: 'javascript' },
    ),
    verify: expectRaw({ includes: ['mock="content-xml"'] }),
  },
  {
    id: 'content-csv',
    group: 'content',
    title: 'CSV',
    desc: 'text/csv 响应被替换',
    method: 'GET',
    path: '/api/csv?case=content-csv',
    rule: makeRule('content-csv', '/api/csv?case=content-csv', `return 'id,name\\n1,mock-csv\\n';`, {
      language: 'javascript',
    }),
    verify: expectRaw({ includes: ['mock-csv'] }),
  },
  {
    id: 'content-js',
    group: 'content',
    title: 'JavaScript 文件',
    desc: 'application/javascript 响应被替换',
    method: 'GET',
    path: '/api/js?case=content-js',
    rule: makeRule('content-js', '/api/js?case=content-js', `return 'window.__MOCK_JS__ = { mock: "content-js" };';`, {
      language: 'javascript',
    }),
    verify: expectRaw({ includes: ['content-js'] }),
  },
  {
    id: 'content-empty-body',
    group: 'content',
    title: '空响应体注入内容',
    desc: '服务端返回 200 + 空 body，规则往里塞 JSON',
    method: 'GET',
    path: '/api/empty-body?case=content-empty-body',
    rule: makeRule('content-empty-body', '/api/empty-body?case=content-empty-body', {
      __mock: 'content-empty-body',
      injected: true,
    }),
    verify: expectMock('content-empty-body'),
  },
  {
    id: 'content-gbk',
    group: 'content',
    title: 'GBK 编码响应（无规则）',
    desc: 'charset=gbk：XHR responseText 按 charset 解码；fetch 的 text() 规范固定 UTF-8，乱码属平台行为',
    method: 'GET',
    path: '/api/charset/gbk?case=content-gbk',
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      const body = result.body ?? '';
      if (body.includes('中文测试')) return pass(`${result.transport} 按 charset 正确解码`);
      // fetch 的 Response.text() 只能按 UTF-8 解码，非法字节会变成 U+FFFD，这是平台行为
      if (result.transport === 'fetch' && body.includes('\uFFFD')) {
        return pass('fetch 按 UTF-8 解码（平台行为，非拦截器问题）');
      }
      return fail(`解码结果异常：${JSON.stringify(body)}`);
    },
  },
  {
    id: 'content-gbk-rewrite',
    group: 'content',
    title: 'GBK 响应的原文本给到规则',
    desc: '规则读取 arguments.originalResponse：fetch 必须按 charset 解码，不能把乱码交给规则',
    method: 'GET',
    path: '/api/charset/gbk?case=content-gbk-rewrite',
    rule: makeRule(
      'content-gbk-rewrite',
      '/api/charset/gbk?case=content-gbk-rewrite',
      `return { __mock: 'content-gbk-rewrite', original: String(args.originalResponse || '') };`,
      { language: 'javascript' },
    ),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (readMockMarker(result) !== 'content-gbk-rewrite') return miss('未命中规则');
      const original = String(result.parsed?.original ?? '');
      if (!original.includes('中文测试')) return fail(`originalResponse 是乱码：${JSON.stringify(original)}`);
      return pass('originalResponse 按 charset 正确解码');
    },
  },
  {
    id: 'content-gzip',
    group: 'content',
    title: 'gzip 压缩响应',
    desc: 'content-encoding: gzip，浏览器自动解压后规则替换',
    method: 'GET',
    path: '/api/gzip?case=content-gzip',
    rule: makeRule('content-gzip', '/api/gzip?case=content-gzip', { __mock: 'content-gzip', unzipped: true }),
    verify: expectMock('content-gzip'),
  },
  {
    id: 'content-binary-png',
    group: 'content',
    title: '二进制 PNG（无规则）',
    desc: 'fetch 读 arrayBuffer / XHR 读 blob，验证二进制不被文本化破坏',
    method: 'GET',
    path: '/api/binary/png?case=content-binary-png',
    transports: ['fetch', 'xhr'],
    xhr: { responseType: 'blob' },
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      const size = result.extra?.byteLength ?? 0;
      if (result.status !== 200) return fail(`status=${result.status}`);
      if (!size) return fail('读到的二进制长度为 0');
      if (!String(result.extra?.mime ?? '').includes('png')) return fail(`mime=${result.extra?.mime}`);
      return pass(`二进制完整：${size} 字节，${result.extra?.mime}`);
    },
  },
  {
    id: 'content-download',
    group: 'content',
    title: '下载文件（octet-stream）',
    desc: 'content-disposition 附件响应，验证头部与字节完整',
    method: 'GET',
    path: '/api/download/file?case=content-download',
    verify: expectRaw({
      includes: ['这是'],
      label: '下载响应正常',
      check: (r) =>
        String(r.headers?.['content-disposition'] ?? '').includes('mock-file.txt')
          ? null
          : `content-disposition=${r.headers?.['content-disposition']}`,
    }),
  },

  /* ---------------- 状态码 ---------------- */
  {
    id: 'status-404-to-200',
    group: 'status',
    title: '404 → 200 + mock 数据',
    desc: '最典型场景：接口 404 时伪造成功响应',
    method: 'GET',
    path: '/api/status/404?case=status-404-to-200',
    rule: makeRule(
      'status-404-to-200',
      '/api/status/404?case=status-404-to-200',
      { __mock: 'status-404-to-200', ok: true },
      { replacementStatusCode: '200' },
    ),
    verify: expectMock('status-404-to-200'),
  },
  {
    id: 'status-500-to-503',
    group: 'status',
    title: '500 → 503 改状态码',
    desc: '规则把 500 改成 503 并替换 body',
    method: 'GET',
    path: '/api/status/500?case=status-500-to-503',
    rule: makeRule(
      'status-500-to-503',
      '/api/status/500?case=status-500-to-503',
      { __mock: 'status-500-to-503' },
      { replacementStatusCode: '503' },
    ),
    verify: expectMock('status-500-to-503', { status: 503 }),
  },
  {
    id: 'status-401-to-200',
    group: 'status',
    title: '401 → 200 伪造登录态',
    desc: '规则把鉴权失败改成成功',
    method: 'GET',
    path: '/api/status/401?case=status-401-to-200',
    rule: makeRule(
      'status-401-to-200',
      '/api/status/401?case=status-401-to-200',
      { __mock: 'status-401-to-200', user: 'mock-user' },
      { replacementStatusCode: '200' },
    ),
    verify: expectMock('status-401-to-200'),
  },
  {
    id: 'status-200-to-418',
    group: 'status',
    title: '200 → 418（只改状态码）',
    desc: '规则只设状态码、不写 body：body 必须保持服务端原样',
    method: 'GET',
    path: '/api/json/simple?case=status-200-to-418',
    rule: makeRule('status-200-to-418', '/api/json/simple?case=status-200-to-418', '', {
      replacementStatusCode: '418',
      responseText: '',
    }),
    verify: expectStatusOnly(418),
  },
  {
    id: 'status-204',
    group: 'status',
    title: '改成 204 无响应体',
    desc: '204 不能带 body，改写时不得抛错（Response 构造对 204 有强约束）',
    method: 'GET',
    path: '/api/json/simple?case=status-204',
    rule: makeRule(
      'status-204',
      '/api/json/simple?case=status-204',
      { __mock: 'status-204', ignored: true },
      { replacementStatusCode: '204' },
    ),
    verify: (result) => {
      if (result.error) return fail(`204 改写导致异常：${result.error}`);
      if (result.status !== 204) return fail(`status=${result.status}，期望 204`);
      if ((result.body ?? '').length) return fail(`204 响应不应有 body，实际 ${result.body.length} 字节`);
      return pass('204 无 body，未抛错');
    },
  },
  {
    id: 'status-304',
    group: 'status',
    title: '改成 304',
    desc: '304 同样不允许 body',
    method: 'GET',
    path: '/api/json/simple?case=status-304',
    rule: makeRule(
      'status-304',
      '/api/json/simple?case=status-304',
      { __mock: 'status-304' },
      { replacementStatusCode: '304' },
    ),
    verify: (result) => {
      if (result.error) return fail(`304 改写导致异常：${result.error}`);
      if (result.status !== 304) return fail(`status=${result.status}，期望 304`);
      return pass('304 状态正确');
    },
  },
  {
    id: 'status-201',
    group: 'status',
    title: '201 Created + mock',
    desc: 'POST 创建成功场景',
    method: 'POST',
    path: '/api/status/201?case=status-201',
    rule: makeRule(
      'status-201',
      '/api/status/201?case=status-201',
      { __mock: 'status-201', id: 'new-1' },
      { replacementStatusCode: '201' },
    ),
    body: { name: 'create-me' },
    verify: expectMock('status-201', { status: 201 }),
  },
  {
    id: 'status-redirect',
    group: 'status',
    title: '302 重定向后改写',
    desc: '请求 /api/redirect（302 → /api/json/simple），规则按原始 URL 命中并改写最终响应',
    method: 'GET',
    path: '/api/redirect?case=status-redirect',
    rule: makeRule('status-redirect', '/api/redirect?case=status-redirect', {
      __mock: 'status-redirect',
      viaRedirect: true,
    }),
    verify: expectMock('status-redirect'),
  },
  {
    id: 'status-not200-switch',
    group: 'status',
    title: '非 200 强制 200（开关）',
    desc: '规则只改 body，靠「非 200 强制 200」开关把 500 变 200（该开关默认开启）',
    method: 'GET',
    path: '/api/status/500?case=status-not200-switch',
    rule: makeRule(
      'status-not200-switch',
      '/api/status/500?case=status-not200-switch',
      { __mock: 'status-not200-switch' },
      { replacementStatusCode: '' },
    ),
    verify: expectMock('status-not200-switch', { status: 200 }),
  },

  /* ---------------- 请求方法 ---------------- */
  {
    id: 'method-get',
    group: 'method',
    title: 'GET',
    desc: '查询串回显',
    method: 'GET',
    path: '/api/echo?case=method-get&who=get',
    verify: expectRaw({ check: (r) => (r.parsed?.method === 'GET' ? null : `method=${r.parsed?.method}`) }),
  },
  {
    id: 'method-post-json',
    group: 'method',
    title: 'POST JSON',
    desc: 'application/json body 原样送达',
    method: 'POST',
    path: '/api/echo?case=method-post-json',
    body: { a: 1, cn: '中文' },
    verify: expectRaw({
      check: (r) => {
        if (r.parsed?.method !== 'POST') return `method=${r.parsed?.method}`;
        if (r.parsed?.bodyKind !== 'json') return `bodyKind=${r.parsed?.bodyKind}`;
        if (r.parsed?.body?.cn !== '中文') return 'body 中文丢失';
        return null;
      },
    }),
  },
  {
    id: 'method-post-form',
    group: 'method',
    title: 'POST 表单（urlencoded）',
    desc: 'a=1&b=2 表单提交',
    method: 'POST',
    path: '/api/echo?case=method-post-form',
    body: 'a=1&b=2&cn=%E4%B8%AD%E6%96%87',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    verify: expectRaw({
      check: (r) =>
        r.parsed?.bodyKind === 'form' && r.parsed?.body?.cn === '中文'
          ? null
          : `body=${JSON.stringify(r.parsed?.body)}`,
    }),
  },
  {
    id: 'method-post-formdata',
    group: 'method',
    title: 'POST FormData',
    desc: 'multipart/form-data 分段完整',
    method: 'POST',
    path: '/api/echo?case=method-post-formdata',
    bodyType: 'formdata',
    verify: expectRaw({
      check: (r) => {
        if (r.parsed?.bodyKind !== 'multipart') return `bodyKind=${r.parsed?.bodyKind}`;
        const fields = r.parsed?.body?.fields ?? [];
        if (!fields.includes('name') || !fields.includes('file')) return `fields=${fields.join(',')}`;
        return null;
      },
    }),
  },
  {
    id: 'method-post-text',
    group: 'method',
    title: 'POST 纯文本',
    desc: 'text/plain body',
    method: 'POST',
    path: '/api/echo?case=method-post-text',
    body: 'hello 中文 body',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    verify: expectRaw({
      check: (r) => (r.parsed?.body === 'hello 中文 body' ? null : `body=${JSON.stringify(r.parsed?.body)}`),
    }),
  },
  {
    id: 'method-post-blob',
    group: 'method',
    title: 'POST 二进制 Blob',
    desc: 'body 是 Blob（二进制），验证不被文本化',
    method: 'POST',
    path: '/api/echo?case=method-post-blob',
    bodyType: 'blob',
    verify: expectRaw({ check: (r) => (r.parsed?.bodyKind === 'binary' ? null : `bodyKind=${r.parsed?.bodyKind}`) }),
  },
  {
    id: 'method-put',
    group: 'method',
    title: 'PUT',
    desc: 'PUT + JSON body',
    method: 'PUT',
    path: '/api/echo?case=method-put',
    body: { op: 'put' },
    verify: expectRaw({ check: (r) => (r.parsed?.method === 'PUT' ? null : `method=${r.parsed?.method}`) }),
  },
  {
    id: 'method-patch',
    group: 'method',
    title: 'PATCH',
    desc: 'PATCH + JSON body',
    method: 'PATCH',
    path: '/api/echo?case=method-patch',
    body: { op: 'patch' },
    verify: expectRaw({ check: (r) => (r.parsed?.method === 'PATCH' ? null : `method=${r.parsed?.method}`) }),
  },
  {
    id: 'method-delete',
    group: 'method',
    title: 'DELETE',
    desc: 'DELETE 无 body',
    method: 'DELETE',
    path: '/api/echo?case=method-delete',
    verify: expectRaw({ check: (r) => (r.parsed?.method === 'DELETE' ? null : `method=${r.parsed?.method}`) }),
  },
  {
    id: 'method-head',
    group: 'method',
    title: 'HEAD',
    desc: 'HEAD 无响应体，拦截链不得因空 body 出错',
    method: 'HEAD',
    path: '/api/json/simple?case=method-head',
    verify: expectRaw({ status: 200, check: (r) => ((r.body ?? '').length === 0 ? null : 'HEAD 不应有 body') }),
  },
  {
    id: 'method-options',
    group: 'method',
    title: 'OPTIONS',
    desc: 'OPTIONS 请求',
    method: 'OPTIONS',
    path: '/api/echo?case=method-options',
    verify: expectRaw({ status: null, check: (r) => (r.status < 400 ? null : `status=${r.status}`) }),
  },
  {
    id: 'method-post-large',
    group: 'method',
    title: 'POST 1MB body',
    desc: '大请求体，验证 body 未被破坏',
    method: 'POST',
    path: '/api/echo?case=method-post-large',
    bodyType: 'large',
    verify: expectRaw({ check: (r) => (r.parsed?.bodyBytes > 1000000 ? null : `bodyBytes=${r.parsed?.bodyBytes}`) }),
  },

  /* ---------------- 查询参数 ---------------- */
  {
    id: 'query-multi',
    group: 'query',
    title: '重复参数 / 中文 / 加号',
    desc: 'tag=a&tag=b、keyword=中文、sp=a+b（加号应为空格）',
    method: 'GET',
    path: '/api/query?case=query-multi&keyword=%E4%B8%AD%E6%96%87&tag=a&tag=b&sp=a+b&empty=',
    verify: expectRaw({
      check: (r) => {
        const tags = r.parsed?.tags ?? [];
        if (tags.length !== 2) return `重复参数丢失：tags=${JSON.stringify(tags)}`;
        if (r.parsed?.keyword !== '中文') return `中文参数异常：${r.parsed?.keyword}`;
        if (r.parsed?.plus !== 'a b') return `加号未解成空格：${JSON.stringify(r.parsed?.plus)}`;
        return null;
      },
    }),
  },
  {
    id: 'query-path-encoded',
    group: 'query',
    title: '中文路径',
    desc: '/api/path/中文路径，验证编码与解码',
    method: 'GET',
    path: '/api/path/中文路径?case=query-path-encoded',
    verify: expectRaw({ check: (r) => (r.parsed?.path?.includes('中文路径') ? null : `path=${r.parsed?.path}`) }),
  },
  {
    id: 'query-slow',
    group: 'query',
    title: '慢接口（1200ms）',
    desc: '验证耗时统计与慢响应不被提前结束',
    method: 'GET',
    path: '/api/slow?ms=1200&case=query-slow',
    verify: expectRaw({ check: (r) => (r.ms >= 1100 ? null : `耗时 ${r.ms}ms，短于服务端延迟`) }),
  },
  {
    id: 'query-custom-header',
    group: 'query',
    title: '自定义请求头',
    desc: '请求头 x-mock-header 应原样送达（无规则）',
    method: 'GET',
    path: '/api/echo?case=query-custom-header',
    headers: { 'x-mock-header': 'from-page' },
    verify: expectRaw({
      check: (r) =>
        r.parsed?.headers?.['x-mock-header'] === 'from-page' ? null : `header=${r.parsed?.headers?.['x-mock-header']}`,
    }),
  },

  /* ---------------- 请求改写 ---------------- */
  {
    id: 'rewrite-url',
    group: 'rewrite',
    title: '改写请求 URL',
    desc: '规则把 URL 换成 /api/echo/rewrite-target，服务端回显的 path 应改变',
    method: 'GET',
    path: '/api/echo/rewrite-url?case=rewrite-url',
    rule: makeRule('rewrite-url', '/api/echo/rewrite-url?case=rewrite-url', '', {
      replacementUrl: '{{BASE}}/api/echo/rewrite-target',
      responseText: '',
      replacementStatusCode: '',
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (result.parsed?.path !== '/api/echo/rewrite-target') return miss(`URL 未改写：path=${result.parsed?.path}`);
      return pass('请求 URL 已改写');
    },
  },
  {
    id: 'rewrite-method',
    group: 'rewrite',
    title: '改写请求方法 GET → POST',
    desc: '规则把 GET 改成 POST，服务端回显 method 应为 POST',
    method: 'GET',
    path: '/api/echo/rewrite-method?case=rewrite-method',
    rule: makeRule('rewrite-method', '/api/echo/rewrite-method?case=rewrite-method', '', {
      replacementMethod: 'POST',
      responseText: '',
      replacementStatusCode: '',
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (result.parsed?.method !== 'POST') return miss(`方法未改写：method=${result.parsed?.method}`);
      return pass('请求方法已改写为 POST');
    },
  },
  {
    id: 'rewrite-header',
    group: 'rewrite',
    title: '改写请求头',
    desc: '规则注入 x-mock-header: injected',
    method: 'GET',
    path: '/api/echo/rewrite-header?case=rewrite-header',
    rule: makeRule('rewrite-header', '/api/echo/rewrite-header?case=rewrite-header', '', {
      headers: '{ "x-mock-header": "injected" }',
      responseText: '',
      replacementStatusCode: '',
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      const value = result.parsed?.headers?.['x-mock-header'];
      if (value !== 'injected') return miss(`请求头未改写：${value}`);
      return pass('请求头已注入');
    },
  },
  {
    id: 'rewrite-body-json',
    group: 'rewrite',
    title: '改写请求体（JSON）',
    desc: 'JS 规则解析 body 并加字段',
    method: 'POST',
    path: '/api/echo/rewrite-body-json?case=rewrite-body-json',
    body: { a: 1 },
    rule: makeRule(
      'rewrite-body-json',
      '/api/echo/rewrite-body-json?case=rewrite-body-json',
      `const payload = JSON.parse(args);
payload.injected = true;
return JSON.stringify(payload);`,
      {
        language: 'javascript',
        requestPayloadText: `const payload = JSON.parse(args);
payload.injected = true;
return JSON.stringify(payload);`,
        responseText: '',
        replacementStatusCode: '',
        matchMethod: 'POST',
      },
    ),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      const body = result.parsed?.body;
      if (!body || body.injected !== true) return miss(`请求体未改写：${JSON.stringify(body)}`);
      return pass('请求体已注入字段');
    },
  },
  {
    id: 'rewrite-query',
    group: 'rewrite',
    title: '改写查询串（GET）',
    desc: 'GET 规则的 requestPayloadText 返回新 URL',
    method: 'GET',
    path: '/api/echo/rewrite-query?case=rewrite-query&x=1',
    rule: makeRule('rewrite-query', '/api/echo/rewrite-query?case=rewrite-query', '', {
      requestPayloadText: `const { requestUrl } = args;
return requestUrl.replace('x=1', 'x=2');`,
      responseText: '',
      replacementStatusCode: '',
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      const pairs = result.parsed?.queryPairs ?? [];
      const x = pairs.find(([key]) => key === 'x')?.[1];
      if (x !== '2') return miss(`查询串未改写：x=${x}`);
      return pass('查询串已改写 x=2');
    },
  },
  {
    id: 'rewrite-request-and-response',
    group: 'rewrite',
    title: '高级请求动作与响应转换',
    desc: '按顺序替换 URL 与查询参数、移除和设置请求头、改方法并修改 JSON 字段，再转换真实响应',
    method: 'POST',
    path: '/api/echo/rewrite-both?case=rewrite-request-and-response&tag=old-a&tag=old-b&debug=1&keep=yes',
    headers: { 'x-mock-header': 'old-value', 'x-remove-me': 'old-value' },
    body: { removeMe: 'remove this', retained: true },
    rule: (() => {
      const rule = makeRule(
        'rewrite-request-and-response',
        '/api/echo/rewrite-both?case=rewrite-request-and-response',
        `const echo = JSON.parse(args.originalResponse);
const body = typeof echo.body === 'string' ? JSON.parse(echo.body) : echo.body;
return {
  __mock: 'rewrite-request-and-response',
  method: echo.method,
  path: echo.path,
  queryPairs: echo.queryPairs,
  header: echo.headers['x-mock-header'],
  removedHeader: echo.headers['x-remove-me'] ?? null,
  body,
};`,
        { language: 'javascript' },
      );
      rule.lanes.request.schemes = [
        {
          id: `${rule.key}-advanced-request`,
          enabled: true,
          conditions: [],
          conditionMode: 'all',
          actions: {
            url: '{{BASE}}/api/echo/rewrite-both-target',
            querySource: 'original',
            query: [
              { op: 'set', name: 'tag', value: 'final' },
              { op: 'remove', name: 'debug' },
              { op: 'set', name: 'added', value: 'yes' },
            ],
            headers: [
              { op: 'remove', name: 'x-mock-header' },
              { op: 'set', name: 'x-mock-header', value: 'rewritten-request' },
              { op: 'remove', name: 'x-remove-me' },
            ],
            method: 'PUT',
            body: {
              mode: 'fields',
              fields: [
                { op: 'set', path: 'details.total', value: '42' },
                { op: 'remove', path: 'removeMe' },
              ],
            },
          },
        },
      ];
      return rule;
    })(),
    verify: (result) => {
      const response = result.parsed;
      if (response?.__mock !== 'rewrite-request-and-response') return miss('请求改写或响应转换未命中');
      if (response.method !== 'PUT') return fail(`请求方法未改写：${response.method}`);
      if (response.path !== '/api/echo/rewrite-both-target') return fail(`请求 URL 未改写：${response.path}`);
      const query = response.queryPairs ?? [];
      if (
        JSON.stringify(query) !==
        JSON.stringify([
          ['case', 'rewrite-request-and-response'],
          ['tag', 'final'],
          ['keep', 'yes'],
          ['added', 'yes'],
        ])
      ) {
        return fail(`查询参数操作顺序或结果错误：${JSON.stringify(query)}`);
      }
      if (response.header !== 'rewritten-request') return fail(`请求头未改写：${response.header}`);
      if (response.removedHeader !== null) return fail(`请求头未移除：${response.removedHeader}`);
      if (
        response.body?.retained !== true ||
        response.body?.removeMe !== undefined ||
        response.body?.details?.total !== 42
      ) {
        return fail(`请求体未改写：${JSON.stringify(response.body)}`);
      }
      return pass('有序请求动作已发送，响应转换返回服务端收到的改写请求');
    },
  },
  {
    id: 'rewrite-args-original',
    group: 'rewrite',
    title: '规则读原始响应 arguments',
    desc: '规则收到 originalResponse（服务端原文）后再加工',
    method: 'GET',
    path: '/api/json/simple?case=rewrite-args-original',
    rule: makeRule(
      'rewrite-args-original',
      '/api/json/simple?case=rewrite-args-original',
      `const { originalResponse, method, payload } = args;
const data = JSON.parse(originalResponse);
return { __mock: 'rewrite-args-original', gotMethod: method, gotKeys: Object.keys(data), hadQuery: Object.keys(payload.queryStringParameters).length > 0 };`,
      { language: 'javascript' },
    ),
    verify: (result) => {
      if (readMockMarker(result) !== 'rewrite-args-original') return miss('未命中规则');
      if (result.parsed?.gotMethod !== 'GET') return fail(`method 入参错误：${result.parsed?.gotMethod}`);
      if (!Array.isArray(result.parsed?.gotKeys) || !result.parsed.gotKeys.includes('code')) {
        return fail('originalResponse 未传入');
      }
      if (result.parsed?.hadQuery !== true) return fail('payload.queryStringParameters 为空');
      return pass('arguments 透传正确');
    },
  },

  /* ---------------- 响应对象行为 ---------------- */
  {
    id: 'response-props',
    group: 'response',
    title: 'status / url / type / headers',
    desc: '静态 Mock 合成的 Response，只读属性应与真实同源响应一致（type=basic）',
    method: 'GET',
    path: '/api/json/simple?case=response-props',
    transports: ['fetch'],
    rule: makeRule('response-props', '/api/json/simple?case=response-props', { __mock: 'response-props' }),
    verify: (result) => {
      if (readMockMarker(result) !== 'response-props') return miss('未命中规则');
      if (result.status !== 200) return fail(`status=${result.status}`);
      if (!String(result.url ?? '').includes('/api/json/simple')) return fail(`url 丢失：${result.url}`);
      if (result.extra?.type !== 'basic') return fail(`type=${result.extra?.type}`);
      if (!String(result.headers?.['content-type'] ?? '').includes('json')) {
        return fail(`content-type=${result.headers?.['content-type']}`);
      }
      return pass('Response 属性完整');
    },
  },
  {
    id: 'response-clone',
    group: 'response',
    title: 'response.clone() 两次读取',
    desc: '改写后的 Response 仍可 clone 并分别读取',
    method: 'GET',
    path: '/api/json/simple?case=response-clone',
    transports: ['fetch'],
    mode: 'clone',
    rule: makeRule('response-clone', '/api/json/simple?case=response-clone', {
      __mock: 'response-clone',
      note: 'cloned',
    }),
    verify: (result) => {
      if (readMockMarker(result) !== 'response-clone') return miss('未命中规则');
      if (result.extra?.cloneOk !== true) return fail(`clone 失败：${result.extra?.cloneError ?? '第二次读取为空'}`);
      return pass('clone 后可重复读取');
    },
  },
  {
    id: 'response-instanceof',
    group: 'response',
    title: 'instanceof Response',
    desc: '改写后的对象必须仍是 Response 实例（Proxy 容易踩坑）',
    method: 'GET',
    path: '/api/json/simple?case=response-instanceof',
    transports: ['fetch'],
    rule: makeRule('response-instanceof', '/api/json/simple?case=response-instanceof', {
      __mock: 'response-instanceof',
    }),
    verify: (result) => {
      if (readMockMarker(result) !== 'response-instanceof') return miss('未命中规则');
      if (result.extra?.isResponse !== true) return fail('instanceof Response 失败');
      if (result.extra?.bodyUsed !== true) return fail('bodyUsed 未随读取更新');
      return pass('instanceof 与 bodyUsed 正常');
    },
  },
  {
    id: 'response-stream-read',
    group: 'response',
    title: 'reader 逐块读取 body',
    desc: '改写后的响应仍可按流读取（模拟下载进度）',
    method: 'GET',
    path: '/api/json/big?count=200&case=response-stream-read',
    transports: ['fetch'],
    mode: 'stream-read',
    rule: makeRule('response-stream-read', '/api/json/big?count=200&case=response-stream-read', {
      __mock: 'response-stream-read',
      payload: 'x'.repeat(500),
    }),
    verify: (result) => {
      if (readMockMarker(result) !== 'response-stream-read') return miss('未命中规则');
      if (!(result.extra?.chunks > 0)) return fail('reader 未读到任何块');
      return pass(`流式读取正常（${result.extra.chunks} 块）`);
    },
  },
  {
    id: 'response-custom-headers',
    group: 'response',
    title: '自定义响应头可读',
    desc: '改写后 response.headers 仍能读到自定义头（Set-Cookie 属禁止访问头，任何实现都读不到）',
    method: 'GET',
    path: '/api/headers/custom?case=response-custom-headers',
    verify: expectRaw({
      label: '自定义响应头完整可读',
      check: (r) => {
        if (r.headers?.['x-custom-a'] !== 'alpha') return `x-custom-a=${r.headers?.['x-custom-a']}`;
        if (!r.headers?.['x-custom-b']) return 'x-custom-b 缺失';
        if (r.headers?.['set-cookie']) return 'Set-Cookie 不应可读';
        return null;
      },
    }),
  },

  /* ---------------- 特殊调用方式 ---------------- */
  {
    id: 'fetch-request-object',
    group: 'special',
    title: 'fetch(new Request(...))',
    desc: '入参是 Request 对象而非字符串',
    method: 'GET',
    path: '/api/echo?case=fetch-request-object',
    transports: ['fetch'],
    mode: 'request-object',
    verify: expectRaw({ check: (r) => (r.parsed?.method === 'GET' ? null : `method=${r.parsed?.method}`) }),
  },
  {
    id: 'fetch-request-object-rewrite',
    group: 'special',
    title: 'Request 入参 + 改写 URL（body 不能丢）',
    desc: 'fetch(new Request(POST+body)) 命中改 URL 规则后，body 必须仍然送达',
    method: 'POST',
    path: '/api/echo/request-rewrite?case=fetch-request-object-rewrite',
    transports: ['fetch'],
    mode: 'request-object',
    body: { fromRequest: true, n: 42 },
    rule: makeRule('fetch-request-object-rewrite', '/api/echo/request-rewrite?case=fetch-request-object-rewrite', '', {
      replacementUrl: '{{BASE}}/api/echo/request-rewrite-target',
      responseText: '',
      replacementStatusCode: '',
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (result.parsed?.path !== '/api/echo/request-rewrite-target') return miss(`URL 未改写：${result.parsed?.path}`);
      if (result.parsed?.body?.fromRequest !== true) return fail('改 URL 后请求体丢失');
      return pass('URL 已改写且 body 保留');
    },
  },
  {
    id: 'fetch-url-object',
    group: 'special',
    title: 'fetch(new URL(...))',
    desc: '入参是 URL 对象',
    method: 'GET',
    path: '/api/echo?case=fetch-url-object',
    transports: ['fetch'],
    mode: 'url-object',
    verify: expectRaw({ check: (r) => (r.parsed?.method === 'GET' ? null : `method=${r.parsed?.method}`) }),
  },
  {
    id: 'fetch-abort',
    group: 'special',
    title: 'fetch + AbortController',
    desc: '80ms 后 abort 慢接口，应抛 AbortError',
    method: 'GET',
    path: '/api/slow?ms=3000&case=fetch-abort',
    transports: ['fetch'],
    mode: 'abort',
    verify: expectFailure('abort', (r) => (r.extra?.name === 'AbortError' ? null : `错误类型为 ${r.extra?.name}`)),
  },
  {
    id: 'fetch-no-cors',
    group: 'special',
    title: 'fetch mode: no-cors（跨域 opaque）',
    desc: '命中静态 Mock 后不发网络，但页面看到的仍是 opaque 语义（status=0、body 不可读），不得抛错',
    method: 'GET',
    path: '/api/cors/simple?case=fetch-no-cors',
    base: 'alt',
    transports: ['fetch'],
    mode: 'no-cors',
    rule: makeRule('fetch-no-cors', '/api/cors/simple?case=fetch-no-cors', { __mock: 'fetch-no-cors' }),
    verify: (result) => {
      if (result.error) return fail(`opaque 响应导致异常：${result.error}`);
      if (result.extra?.type !== 'opaque') return fail(`type=${result.extra?.type}`);
      if (result.status !== 0) return fail(`opaque status 应为 0，实际 ${result.status}`);
      return pass('opaque 响应未被破坏');
    },
  },
  {
    id: 'fetch-cors',
    group: 'special',
    title: '跨域请求（localhost → 127.0.0.1）',
    desc: '跨域 + 规则改写',
    method: 'GET',
    path: '/api/cors/simple?case=fetch-cors',
    base: 'alt',
    transports: ['fetch', 'xhr'],
    rule: makeRule('fetch-cors', '/api/cors/simple?case=fetch-cors', { __mock: 'fetch-cors', crossOrigin: true }),
    verify: expectMock('fetch-cors'),
  },
  {
    id: 'xhr-response-type-json',
    group: 'special',
    title: 'XHR responseType=json',
    desc: '改写后 response 应是对象，responseText 也应可用',
    method: 'GET',
    path: '/api/json/simple?case=xhr-response-type-json',
    transports: ['xhr'],
    xhr: { responseType: 'json' },
    rule: makeRule('xhr-response-type-json', '/api/json/simple?case=xhr-response-type-json', {
      __mock: 'xhr-response-type-json',
      ok: 1,
    }),
    verify: (result) => {
      if (readMockMarker(result) !== 'xhr-response-type-json') return miss('未命中规则');
      if (typeof result.parsed !== 'object' || result.parsed === null) return fail('response 不是对象');
      // 原生 XHR 在 responseType=json 时 responseText 会抛错或为空，只要不是「旧内容」就算正常
      if (result.extra?.responseTextState === 'stale') return fail('responseText 仍是未改写的原始内容');
      return pass(`responseType=json 正常（responseText: ${result.extra?.responseTextState}）`);
    },
  },
  {
    id: 'xhr-response-type-blob',
    group: 'special',
    title: 'XHR responseType=blob',
    desc: '改写后应得到包含 mock 文本的 Blob',
    method: 'GET',
    path: '/api/json/simple?case=xhr-response-type-blob',
    transports: ['xhr'],
    xhr: { responseType: 'blob' },
    rule: makeRule('xhr-response-type-blob', '/api/json/simple?case=xhr-response-type-blob', {
      __mock: 'xhr-response-type-blob',
      viaBlob: true,
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (!result.extra?.isBlob) return fail(`response 不是 Blob（responseType=blob 应返回 Blob）`);
      if (readMockMarker(result) !== 'xhr-response-type-blob') return fail('Blob 里仍是未改写的原始内容');
      return pass('responseType=blob 正常');
    },
  },
  {
    id: 'xhr-response-type-arraybuffer',
    group: 'special',
    title: 'XHR responseType=arraybuffer',
    desc: '纯文本响应改写后 arraybuffer 字节应可解码出 mock 文本',
    method: 'GET',
    path: '/api/json/simple?case=xhr-response-type-arraybuffer',
    transports: ['xhr'],
    xhr: { responseType: 'arraybuffer' },
    rule: makeRule('xhr-response-type-arraybuffer', '/api/json/simple?case=xhr-response-type-arraybuffer', {
      __mock: 'xhr-response-type-arraybuffer',
      viaBuffer: true,
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (!result.extra?.isArrayBuffer) {
        return fail('response 不是 ArrayBuffer（responseType=arraybuffer 应返回 ArrayBuffer）');
      }
      if (readMockMarker(result) !== 'xhr-response-type-arraybuffer') return fail('ArrayBuffer 里仍是未改写的原始内容');
      return pass('responseType=arraybuffer 正常');
    },
  },
  {
    id: 'xhr-sync',
    group: 'special',
    title: '同步 XHR（async=false）',
    desc: '同步请求也要走完改写链路',
    method: 'GET',
    path: '/api/json/simple?case=xhr-sync',
    transports: ['xhr'],
    xhr: { async: false },
    rule: makeRule('xhr-sync', '/api/json/simple?case=xhr-sync', { __mock: 'xhr-sync', sync: true }),
    verify: (result) => {
      if (result.error) return fail(`同步 XHR 失败：${result.error}`);
      if (readMockMarker(result) !== 'xhr-sync') return miss('未命中规则');
      return pass('同步 XHR 改写正常');
    },
  },
  {
    id: 'xhr-reuse-instance',
    group: 'special',
    title: '复用同一个 XHR 实例',
    desc: '同一实例连续两次 open/send：第二次不能残留第一次的改写状态',
    method: 'GET',
    path: '/api/json/simple?case=xhr-reuse-instance',
    transports: ['xhr'],
    mode: 'reuse',
    rule: makeRule('xhr-reuse-instance', '/api/json/simple?case=xhr-reuse-instance', {
      __mock: 'xhr-reuse-instance',
      first: true,
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      const first = result.extra?.first ?? {};
      const second = result.extra?.second ?? {};
      if (!String(first.text ?? '').includes('xhr-reuse-instance')) return fail('第一次请求未命中规则');
      if (String(second.text ?? '').includes('__mock')) return fail('第二次请求残留了第一次的改写结果');
      if (safeParse(String(second.text))?.method !== 'GET') {
        return fail(`第二次响应异常：${String(second.text).slice(0, 60)}`);
      }
      return pass('两次请求互不污染');
    },
  },
  {
    id: 'xhr-handler-this',
    group: 'special',
    title: '事件回调里的 this',
    desc: 'addEventListener 回调里 this.status / this.responseText 必须是改写后的值',
    method: 'GET',
    path: '/api/json/simple?case=xhr-handler-this',
    transports: ['xhr'],
    mode: 'handler-this',
    rule: makeRule('xhr-handler-this', '/api/json/simple?case=xhr-handler-this', {
      __mock: 'xhr-handler-this',
      viaThis: true,
    }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (
        readMockMarker({ parsed: safeParse(result.extra?.thisText), body: result.extra?.thisText }) !==
        'xhr-handler-this'
      ) {
        return fail(`回调里 this.responseText 还是原始内容：${String(result.extra?.thisText).slice(0, 80)}`);
      }
      if (result.extra?.thisStatus !== 200) return fail(`this.status=${result.extra?.thisStatus}`);
      return pass('回调 this 指向改写后的对象');
    },
  },
  {
    id: 'xhr-upload-progress',
    group: 'special',
    title: '上传进度 + 1MB body',
    desc: 'upload.onprogress 能触发，body 完整送达',
    method: 'POST',
    path: '/api/echo?case=xhr-upload-progress',
    transports: ['xhr'],
    mode: 'upload',
    bodyType: 'large',
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (result.parsed?.bodyBytes < 1000000) return fail(`body 不完整：${result.parsed?.bodyBytes} 字节`);
      if (!(result.extra?.progressEvents > 0)) return fail('未收到上传进度事件');
      return pass(`上传进度正常（${result.extra.progressEvents} 次）`);
    },
  },
  {
    id: 'xhr-abort',
    group: 'special',
    title: 'XHR abort',
    desc: '80ms 后 abort，应触发 onabort / loadend',
    method: 'GET',
    path: '/api/slow?ms=3000&case=xhr-abort',
    transports: ['xhr'],
    mode: 'abort',
    verify: expectFailure('abort', (r) => (r.extra?.aborted === true ? null : '未触发 abort 事件')),
  },
  {
    id: 'xhr-timeout',
    group: 'special',
    title: 'XHR timeout',
    desc: 'timeout=300ms 打永不响应的接口，应触发 ontimeout',
    method: 'GET',
    path: '/api/hang?case=xhr-timeout',
    transports: ['xhr'],
    mode: 'timeout',
    xhr: { timeout: 300 },
    verify: expectFailure('timeout', (r) => (r.extra?.timedOut === true ? null : '未触发 timeout 事件')),
  },
  {
    id: 'fetch-concurrent',
    group: 'special',
    title: '8 个并发请求',
    desc: '并发命中同一条规则，结果不得串包',
    method: 'GET',
    path: '/api/json/simple?case=fetch-concurrent',
    transports: ['fetch'],
    mode: 'concurrent',
    rule: makeRule('fetch-concurrent', '/api/json/simple?case=fetch-concurrent', { __mock: 'fetch-concurrent' }),
    verify: (result) => {
      if (result.error) return fail(`请求失败：${result.error}`);
      if (result.extra?.total !== 8) return fail(`并发数异常：${result.extra?.total}`);
      if (result.extra?.hits !== 8) return fail(`只有 ${result.extra?.hits}/8 命中规则`);
      return pass('8 个并发全部命中且未串包');
    },
  },

  /* ---------------- 流式 ---------------- */
  {
    id: 'stream-sse',
    group: 'stream',
    title: 'SSE 真实流（无规则）',
    desc: 'EventSource 连接真实 /api/sse，收到 5 条消息',
    method: 'GET',
    path: '/api/sse?case=stream-sse',
    transports: ['eventsource'],
    verify: (result) => {
      if (result.error) return fail(`SSE 失败：${result.error}`);
      const count = result.extra?.messages?.length ?? 0;
      if (count < 2) return fail(`只收到 ${count} 条消息`);
      return pass(`收到 ${count} 条 SSE 消息`);
    },
  },
  {
    id: 'stream-sse-mock',
    group: 'stream',
    title: 'SSE 声明式 mock',
    desc: '规则直接提供 SSE 帧，不发真实连接（服务端日志不应出现该请求）',
    method: 'GET',
    path: '/api/sse-mock?case=stream-sse-mock',
    transports: ['eventsource'],
    rule: makeRule(
      'stream-sse-mock',
      '/api/sse-mock?case=stream-sse-mock',
      'data: {"__mock":"stream-sse-mock","seq":1}\n\ndata: {"seq":2}\n\n',
      {
        streamKind: 'sse',
        language: 'json',
        responseText: 'data: {"__mock":"stream-sse-mock","seq":1}\n\ndata: {"seq":2}\n\n',
      },
    ),
    verify: (result) => {
      if (result.error) return fail(`SSE mock 失败：${result.error}`);
      const messages = result.extra?.messages ?? [];
      if (!messages.length) return fail('没有收到任何 mock 帧');
      if (!messages.join('\n').includes('stream-sse-mock')) return fail(`帧内容不符：${messages.join(' | ')}`);
      if (result.extra?.networkHit !== false) return fail('声明式 mock 却打了真实网络');
      return pass(`收到 ${messages.length} 条 mock 帧，未发起真实请求`);
    },
  },
  {
    id: 'stream-sse-keep-open',
    group: 'stream',
    title: 'SSE 发完保持长连接',
    desc: '规则 sseKeepOpen=true：帧发完后连接不关闭，EventSource 应一直 OPEN 且不重连',
    method: 'GET',
    path: '/api/sse-keep?case=stream-sse-keep-open',
    transports: ['eventsource'],
    rule: makeRule(
      'stream-sse-keep-open',
      '/api/sse-keep?case=stream-sse-keep-open',
      'data: {"__mock":"sse-keep","seq":1}\n\ndata: {"seq":2}\n\n',
      { streamKind: 'sse', language: 'json', sseKeepOpen: true },
    ),
    verify: (result) => {
      if (result.error) return fail(`SSE 长连接失败：${result.error}`);
      const messages = result.extra?.messages ?? [];
      if (messages.length < 2) return fail(`只收到 ${messages.length} 条帧`);
      if (result.extra?.networkHit !== false) return fail('声明式 mock 却打了真实网络');
      const openCount = result.extra?.openCount ?? 0;
      const errorCount = result.extra?.errorCount ?? 0;
      const states = result.extra?.readyStates ?? [];
      if (openCount !== 1) return fail(`建连 ${openCount} 次（长连接应只建 1 次，出现重连说明被断开了）`);
      if (errorCount > 0) return fail(`出现 ${errorCount} 次 error（长连接不应断流）`);
      if (!states.length || states.some((s) => s !== 1)) {
        return fail(`readyState 采样 ${JSON.stringify(states)}（应全程 1=OPEN）`);
      }
      return pass(`2 条帧 + 连接持续 OPEN（采样 ${JSON.stringify(states)}，未重连）`);
    },
  },
  {
    id: 'stream-sse-close-after-send',
    group: 'stream',
    title: 'SSE 发完即断开',
    desc: '规则 sseKeepOpen=false（默认）：帧发完后流结束，EventSource 应离开 OPEN 状态',
    method: 'GET',
    path: '/api/sse-close?case=stream-sse-close-after-send',
    transports: ['eventsource'],
    rule: makeRule(
      'stream-sse-close-after-send',
      '/api/sse-close?case=stream-sse-close-after-send',
      'data: {"__mock":"sse-close","seq":1}\n\ndata: {"seq":2}\n\n',
      { streamKind: 'sse', language: 'json', sseKeepOpen: false },
    ),
    verify: (result) => {
      if (result.error) return fail(`SSE 发完断开失败：${result.error}`);
      const messages = result.extra?.messages ?? [];
      if (messages.length < 2) return fail(`只收到 ${messages.length} 条帧`);
      if (result.extra?.networkHit !== false) return fail('声明式 mock 却打了真实网络');
      const states = result.extra?.readyStates ?? [];
      const errorCount = result.extra?.errorCount ?? 0;
      const openCount = result.extra?.openCount ?? 0;
      // 断流的判据：任一采样点已不是 OPEN，或收到过 error，或已经重连过
      const leftOpen = states.some((s) => s !== 1);
      if (!leftOpen && errorCount === 0 && openCount < 2) {
        return fail(`连接始终 OPEN（采样 ${JSON.stringify(states)}），说明发完没有断开`);
      }
      return pass(`2 条帧后断开（采样 ${JSON.stringify(states)} · error ${errorCount} · 建连 ${openCount} 次）`);
    },
  },
  {
    id: 'stream-ndjson',
    group: 'stream',
    title: 'NDJSON 流',
    desc: 'application/x-ndjson 分块流式读取（引擎应透传不缓冲）',
    method: 'GET',
    path: '/api/ndjson?case=stream-ndjson',
    transports: ['fetch'],
    mode: 'stream-read',
    verify: expectRaw({
      check: (r) => ((r.extra?.chunks ?? 0) > 0 ? null : '未读到分块'),
      label: 'NDJSON 流式读取正常',
    }),
  },
  {
    id: 'stream-chunked',
    group: 'stream',
    title: '分块文本流',
    desc: '多次 write 的 text/plain，页面应能分块读到',
    method: 'GET',
    path: '/api/chunked?case=stream-chunked',
    transports: ['fetch'],
    mode: 'stream-read',
    verify: expectRaw({
      check: (r) => ((r.body ?? '').includes('chunk-8') ? null : `body 不完整：${r.body}`),
      label: '分块文本完整',
    }),
  },
  {
    id: 'stream-ws',
    group: 'stream',
    title: 'WebSocket 真实连接（无规则）',
    desc: '连接 /ws/echo，收到服务端推送并能 echo',
    method: 'GET',
    path: '/ws/echo?case=stream-ws',
    transports: ['websocket'],
    verify: (result) => {
      if (result.error) return fail(`WS 失败：${result.error}`);
      const messages = result.extra?.messages ?? [];
      if (!messages.some((m) => m.includes('connected'))) return fail('未收到服务端欢迎帧');
      if (!messages.some((m) => m.includes('[echo]'))) return fail('未收到 echo 帧');
      // 连接生命周期：真实 WS 应一次建连、期间保持 OPEN、页面 close 后落到 CLOSED
      const states = result.extra?.readyStates ?? [];
      if ((result.extra?.openCount ?? 0) !== 1) return fail(`建连 ${result.extra?.openCount} 次（应 1 次）`);
      if (!states.length || states.some((v) => v !== 1)) {
        return fail(`readyState 采样 ${JSON.stringify(states)}（应全程 1=OPEN）`);
      }
      if (result.extra?.finalReadyState !== 3) {
        return fail(`主动 close 后 readyState=${result.extra?.finalReadyState}（应 3=CLOSED）`);
      }
      return pass(`WS 收到 ${messages.length} 帧 · 连接 OPEN→CLOSED（采样 ${JSON.stringify(states)}）`);
    },
  },
  {
    id: 'stream-ws-mock',
    group: 'stream',
    title: 'WebSocket 声明式 mock',
    desc: '规则提供下行帧，不发真实连接',
    method: 'GET',
    path: '/ws/mock?case=stream-ws-mock',
    transports: ['websocket'],
    rule: makeRule(
      'stream-ws-mock',
      '/ws/mock?case=stream-ws-mock',
      '< {"__mock":"stream-ws-mock","hi":true}\n> {"reply":"pong-from-mock"}\n',
      {
        streamKind: 'ws',
        language: 'json',
        responseText: '< {"__mock":"stream-ws-mock","hi":true}\n> {"reply":"pong-from-mock"}\n',
      },
    ),
    verify: (result) => {
      if (result.error) return fail(`WS mock 失败：${result.error}`);
      const messages = result.extra?.messages ?? [];
      if (!messages.join('\n').includes('stream-ws-mock')) return fail(`下行帧不符：${messages.join(' | ')}`);
      if (!messages.join('\n').includes('pong-from-mock')) return fail('send 后未收到回帧');
      if (result.extra?.networkHit !== false) return fail('声明式 mock 却建立了真实连接');
      // mock WS 的语义是「连接保持到页面主动 close」，这里连状态一起断言
      const states = result.extra?.readyStates ?? [];
      if (!states.length || states.some((v) => v !== 1)) {
        return fail(`mock 连接 readyState 采样 ${JSON.stringify(states)}（应保持 1=OPEN）`);
      }
      if (result.extra?.finalReadyState !== 3) {
        return fail(`页面 close 后 readyState=${result.extra?.finalReadyState}（应 3=CLOSED）`);
      }
      return pass(`WS mock 帧与回帧正常 · 连接保持 OPEN 至页面 close`);
    },
  },

  /* ---------------- 异常链路 ---------------- */
  {
    id: 'error-network-reset',
    group: 'error',
    title: '连接被重置',
    desc: '服务端直接断连：fetch 抛 TypeError，XHR 触发 error 事件',
    method: 'GET',
    path: '/api/reset?case=error-network-reset',
    verify: expectFailure('网络错误'),
  },
  {
    id: 'error-connection-refused',
    group: 'error',
    title: '端口不通',
    desc: '请求 127.0.0.1:1，连接被拒绝',
    method: 'GET',
    path: 'http://127.0.0.1:1/api/nope',
    absolute: true,
    verify: expectFailure('连接失败'),
  },
  {
    id: 'error-hang',
    group: 'error',
    title: '永挂起的接口 + 主动放弃',
    desc: 'fetch 500ms 后 abort，页面不能一直 pending',
    method: 'GET',
    path: '/api/hang?case=error-hang',
    transports: ['fetch'],
    mode: 'abort',
    verify: expectFailure('超时放弃', (r) => (r.extra?.name === 'AbortError' ? null : `错误类型为 ${r.extra?.name}`)),
  },
];

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ 规则导出 */

/** 生成可直接导入扩展的规则配置（一组用例一条规则）；base 用于替换规则里的 {{BASE}} 占位 */
export function buildRuleConfig(base = 'http://localhost:5178') {
  const rules = CASES.filter((item) => item.rule).map((item) => {
    // 规则已是当前模型（请求改写在方案里），占位符统一按序列化后的文本替换，不依赖字段位置
    return JSON.parse(JSON.stringify(item.rule).replaceAll('{{BASE}}', base));
  });
  return [
    {
      summaryText: 'Mock 测试用例（自动生成）',
      collapseActiveKeys: [],
      headerClass: 'ajax-tools-color-blue',
      interfaceList: rules,
    },
  ];
}

/** 用例 → 规则数量，供页面显示 */
export const RULE_CASE_COUNT = CASES.filter((item) => item.rule).length;
export const TOTAL_CASE_COUNT = CASES.length;
