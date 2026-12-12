/**
 * Mock 测试台前端。
 * 每个用例按 transports 渲染按钮，点击后真实发起请求，并把响应交给用例自带的 verify 判定。
 * 判定结果只依赖「响应体里是否出现该用例的 __mock 标记」+ 附加断言，不依赖任何外部脚本。
 */

import { CASES, GROUPS, STATE_LABEL, buildRuleConfig } from '/cases.mjs';

const BASE = location.origin;
const ALT = `http://127.0.0.1:${location.port || '80'}`;

const state = {
  group: 'all',
  query: '',
  /** key: `${caseId}:${transport}` → { result, verdict, at } */
  results: new Map(),
};

/** caseId → { card, resultsEl } */
const nodes = new Map();

/* ------------------------------------------------------------------ 工具 */

const $ = (sel, root = document) => root.querySelector(sel);

function safeParse(text) {
  if (typeof text !== 'string') return undefined;
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return undefined; }
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 1900);
}

function baseResult(transport) {
  return {
    transport,
    status: 0,
    statusText: '',
    url: '',
    headers: {},
    body: '',
    parsed: undefined,
    ms: 0,
    error: null,
    extra: {},
  };
}

function caseUrl(item) {
  if (item.absolute) return item.path;
  return (item.base === 'alt' ? ALT : BASE) + item.path;
}

function wsUrl(item) {
  const http = item.base === 'alt' ? ALT : BASE;
  return http.replace(/^http/, 'ws') + item.path;
}

function buildBody(item) {
  if (item.bodyType === 'formdata') {
    const form = new FormData();
    form.append('name', '张三');
    form.append('file', new Blob(['file-content'], { type: 'text/plain' }), 'a.txt');
    return form;
  }
  if (item.bodyType === 'blob') return new Blob(['binary-body-中文'], { type: 'application/octet-stream' });
  if (item.bodyType === 'large') return JSON.stringify({ pad: 'x'.repeat(1_100_000), case: item.id });
  if (item.body === undefined) return undefined;
  if (typeof item.body === 'string') return item.body;
  return JSON.stringify(item.body);
}

function caseHeaders(item) {
  const headers = { ...(item.headers ?? {}) };
  const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
  { /* 对象 body 默认按 JSON 发；FormData / Blob 交给浏览器自己算边界 */ }
  if (item.body && typeof item.body === 'object' && !hasContentType) { headers['content-type'] = 'application/json'; }
  return headers;
}

/** 查服务端日志：该用例是否真的打到了服务端（声明式 mock 应命中 false） */
async function networkHit(item) {
  try {
    const res = await fetch('/__log', { cache: 'no-store' });
    const data = await res.json();
    const marker = `case=${item.id}`;
    return (data.entries ?? []).some((entry) => `${entry.path}${entry.query ?? ''}`.includes(marker));
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ fetch */

function readFetchHeaders(response) {
  const headers = {};
  response.headers.forEach((value, key) => { headers[key] = value; });
  return headers;
}

/** 按用例的 mode 读 body（不同 mode 想验证的点不同） */
async function readFetchBody(item, response, result) {
  if (item.id === 'content-binary-png') {
    const buffer = await response.arrayBuffer();
    result.extra.byteLength = buffer.byteLength;
    result.extra.mime = response.headers.get('content-type') ?? '';
    result.body = `[binary ${buffer.byteLength} bytes]`;
    return;
  }
  if (response.type === 'opaque') {
    result.body = '';
    return;
  }
  if (item.mode === 'stream-read') {
    const reader = response.body?.getReader();
    let text = '';
    let chunks = 0;
    if (reader) {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks += 1;
        text += decoder.decode(value, { stream: true });
      }
    }
    result.extra.chunks = chunks;
    result.body = text;
    result.parsed = safeParse(text);
    return;
  }
  if (item.mode === 'clone') {
    const copy = response.clone();
    result.body = await response.text();
    const second = await copy.text();
    result.extra.cloneOk = second.length > 0 && second === result.body;
    result.parsed = safeParse(result.body);
    return;
  }
  result.body = await response.text();
  result.parsed = safeParse(result.body);
  if (item.id === 'response-instanceof') {
    result.extra.isResponse = response instanceof Response;
    result.extra.bodyUsed = response.bodyUsed;
  }
}

async function runFetch(item) {
  const result = baseResult('fetch');
  const started = performance.now();

  // 并发用例：8 个请求同时打出去，验证结果不串包
  if (item.mode === 'concurrent') {
    const url = caseUrl(item);
    const responses = await Promise.all(Array.from({ length: 8 }, () => fetch(url).then((res) => res.text()).catch(() => '')));
    result.status = 200;
    result.body = `8 个响应，命中 ${responses.filter((text) => text.includes('fetch-concurrent')).length} 个`;
    result.extra.total = responses.length;
    result.extra.hits = responses.filter((text) => text.includes('fetch-concurrent')).length;
    result.ms = Math.round(performance.now() - started);
    return result;
  }

  const url = caseUrl(item);
  const method = (item.method ?? 'GET').toUpperCase();
  const headers = caseHeaders(item);
  const body = buildBody(item);
  const init = { method, headers };
  if (body !== undefined && !['GET', 'HEAD'].includes(method)) { init.body = body; }
  if (item.mode === 'no-cors') { init.mode = 'no-cors'; }

  let controller;
  if (item.mode === 'abort') {
    controller = new AbortController();
    init.signal = controller.signal;
    setTimeout(() => controller.abort(), 80);
  }

  try {
    let input = url;
    if (item.mode === 'request-object') {
      input = new Request(url, init);
      // Request 已带 method/body，第二个参数只允许覆盖 signal 之类
      const response = await fetch(input);
      await collectFetch(item, response, result);
    } else if (item.mode === 'url-object') {
      await collectFetch(item, await fetch(new URL(url), init), result);
    } else {
      await collectFetch(item, await fetch(url, init), result);
    }
  } catch (error) {
    result.error = error?.message || String(error);
    result.extra.name = error?.name;
  }

  result.ms = Math.round(performance.now() - started);
  return result;
}

async function collectFetch(item, response, result) {
  result.status = response.status;
  result.statusText = response.statusText;
  result.url = response.url;
  result.headers = readFetchHeaders(response);
  result.extra.type = response.type;
  await readFetchBody(item, response, result);
}

/* ------------------------------------------------------------------ XHR */

function readXhrHeaders(xhr) {
  const headers = {};
  const raw = xhr.getAllResponseHeaders?.() ?? '';
  raw.trim().split(/[\r\n]+/).filter(Boolean).forEach((line) => {
    const index = line.indexOf(':');
    if (index > 0) { headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim(); }
  });
  return headers;
}

async function readXhrBody(item, xhr, result) {
  const responseType = xhr.responseType;

  if (item.id === 'content-binary-png') {
    if (responseType === 'blob') {
      const blob = xhr.response;
      result.extra.byteLength = blob?.size ?? 0;
      result.extra.mime = blob?.type ?? '';
      result.body = `[blob ${result.extra.byteLength} bytes]`;
    } else {
      const buffer = xhr.response;
      result.extra.byteLength = buffer?.byteLength ?? 0;
      result.extra.mime = result.headers['content-type'] ?? '';
      result.body = `[arraybuffer ${result.extra.byteLength} bytes]`;
    }
    return;
  }

  if (responseType === 'json') {
    result.parsed = xhr.response;
    try { result.body = JSON.stringify(xhr.response); } catch { result.body = ''; }
    try {
      const text = xhr.responseText;
      result.extra.responseTextState = !text ? 'empty' : (text.includes('"__mock"') ? 'mocked' : 'stale');
    } catch {
      result.extra.responseTextState = 'throws';
    }
    return;
  }

  if (responseType === 'blob') {
    const blob = xhr.response;
    result.extra.isBlob = blob instanceof Blob;
    if (blob instanceof Blob) {
      result.body = await blob.text();
      result.extra.mime = blob.type;
    } else {
      result.body = typeof blob === 'string' ? blob : '';
    }
    result.parsed = safeParse(result.body);
    return;
  }

  if (responseType === 'arraybuffer') {
    const buffer = xhr.response;
    result.extra.isArrayBuffer = buffer instanceof ArrayBuffer;
    if (buffer instanceof ArrayBuffer) {
      result.body = new TextDecoder().decode(buffer);
    } else {
      result.body = typeof buffer === 'string' ? buffer : '';
    }
    result.parsed = safeParse(result.body);
    return;
  }

  result.body = xhr.responseText ?? '';
  result.parsed = safeParse(result.body);
}

/** 同一 XHR 实例连续两次请求：第一次命中规则，第二次不应继承改写值 */
async function runXhrReuse(item) {
  const result = baseResult('xhr');
  const started = performance.now();
  const xhr = new XMLHttpRequest();

  const once = (url) => new Promise((resolve) => {
    const onLoad = () => {
      xhr.removeEventListener('load', onLoad);
      resolve({ status: xhr.status, text: xhr.responseText });
    };
    xhr.addEventListener('load', onLoad);
    xhr.open('GET', url);
    xhr.send(null);
  });

  const first = await once(caseUrl(item));
  const second = await once('/api/echo?case=xhr-reuse-second');

  result.status = second.status;
  result.body = second.text;
  result.parsed = safeParse(second.text);
  result.extra.first = first;
  result.extra.second = second;
  result.ms = Math.round(performance.now() - started);
  return result;
}

async function runXhr(item) {
  // 复用同一个 XHR 实例连续发两次：验证改写值不会残留到下一次请求
  if (item.mode === 'reuse') return runXhrReuse(item);

  const result = baseResult('xhr');
  const started = performance.now();
  const url = caseUrl(item);
  const method = (item.method ?? 'GET').toUpperCase();
  const async = item.xhr?.async !== false;

  const xhr = new XMLHttpRequest();
  if (item.xhr?.responseType) { xhr.responseType = item.xhr.responseType; }
  if (item.xhr?.timeout) { xhr.timeout = item.xhr.timeout; }

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    xhr.addEventListener('load', async () => {
      result.status = xhr.status;
      result.statusText = xhr.statusText;
      result.url = xhr.responseURL || url;
      result.headers = readXhrHeaders(xhr);
      try { await readXhrBody(item, xhr, result); } catch (error) {
        result.error = `读取响应失败：${error?.message ?? error}`;
      }
      finish();
    });
    xhr.addEventListener('error', () => { result.error = result.error ?? '网络错误（error 事件）'; finish(); });
    xhr.addEventListener('timeout', () => { result.extra.timedOut = true; result.error = '请求超时（timeout 事件）'; finish(); });
    xhr.addEventListener('abort', () => { result.extra.aborted = true; result.error = '请求被中止（abort 事件）'; finish(); });

    // 验证「回调里的 this 是否指向改写后的对象」
    if (item.mode === 'handler-this') {
      xhr.addEventListener('load', function onLoad() {
        result.extra.thisStatus = this?.status;
        result.extra.thisText = this?.responseText;
        result.extra.thisIsWrapper = this === xhr;
        result.extra.thisCtor = this?.constructor?.name;
      });
    }

    if (item.mode === 'upload') {
      result.extra.progressEvents = 0;
      xhr.upload.addEventListener('progress', () => { result.extra.progressEvents += 1; });
    }

    try {
      xhr.open(method, url, async);
      for (const [key, value] of Object.entries(caseHeaders(item))) xhr.setRequestHeader(key, value);
      const body = buildBody(item);
      xhr.send(body === undefined || ['GET', 'HEAD'].includes(method) ? null : body);
    } catch (error) {
      result.error = `请求发起失败：${error?.message ?? error}`;
      finish();
      return;
    }

    if (item.mode === 'abort') { setTimeout(() => xhr.abort(), 80); }

    // 同步 XHR 不会触发 load 事件回调队列，send 返回后直接收尾
    if (!async) {
      result.status = xhr.status;
      result.statusText = xhr.statusText;
      result.url = xhr.responseURL || url;
      result.headers = readXhrHeaders(xhr);
      void readXhrBody(item, xhr, result).finally(finish);
    }
  });

  // load 事件里其它监听器的赋值可能落在同一轮微任务之后，等一个 tick 再判定，避免读到半成品
  await new Promise((resolve) => setTimeout(resolve, 0));

  result.ms = Math.round(performance.now() - started);
  return result;
}

/* ------------------------------------------------------------------ SSE / WS */

function runEventSource(item) {
  const url = caseUrl(item);
  // eslint-disable-next-line no-async-promise-executor -- 测试台惯用写法：先清服务端日志再建连接
  return new Promise(async (resolve) => {
    const result = baseResult('eventsource');
    const messages = [];
    const started = performance.now();
    // 先清服务端日志，后面判断「声明式 mock 是否真的没发网络」才不受历史请求干扰
    await fetch('/__log/clear').catch(() => {});
    let source;
    try {
      source = new EventSource(url);
    } catch (error) {
      result.error = `EventSource 构造失败：${error?.message ?? error}`;
      resolve(result);
      return;
    }
    // 记录连接行为：open 次数 = 建连次数（自动重连会 +1），error 次数 = 断流次数，
    // readyStates 是若干时间点上的 readyState（1=OPEN / 0=CONNECTING / 2=CLOSED）
    let openCount = 0;
    let errorCount = 0;
    const readyStates = [];
    source.onopen = () => { openCount += 1; };
    source.onmessage = (event) => messages.push(event.data);
    source.onerror = () => { errorCount += 1; };

    const sample = () => readyStates.push(source.readyState);
    for (const at of [600, 1200, 2000, 2600]) {
      const wait = at - (performance.now() - started);
      if (wait > 0) { await sleep(wait); }
      sample();
    }
    try { source.close(); } catch { /* ignore */ }

    result.status = 200;
    result.ms = Math.round(performance.now() - started);
    result.extra.messages = messages;
    result.body = messages.join('\n');
    result.extra.openCount = openCount;
    result.extra.errorCount = errorCount;
    result.extra.readyStates = readyStates;
    result.extra.networkHit = await networkHit(item);
    resolve(result);
  });
}

function runWebSocket(item) {
  const url = wsUrl(item);
  // eslint-disable-next-line no-async-promise-executor -- 同上：await 之后才有真正的 socket 生命周期
  return new Promise(async (resolve) => {
    const result = baseResult('websocket');
    const messages = [];
    const started = performance.now();
    await fetch('/__log/clear').catch(() => {});
    let socket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      result.error = `WebSocket 构造失败：${error?.message ?? error}`;
      resolve(result);
      return;
    }
    // 记录连接生命周期：建连次数、多个时间点的 readyState、页面主动 close 后的收尾信息
    // （0=CONNECTING 1=OPEN 2=CLOSING 3=CLOSED）
    let openCount = 0;
    let closeInfo = null;
    const readyStates = [];
    socket.onopen = () => { openCount += 1; try { socket.send('ping'); } catch { /* ignore */ } };
    socket.onmessage = (event) => messages.push(typeof event.data === 'string' ? event.data : '[binary frame]');
    socket.onerror = () => { result.error = result.error ?? 'WebSocket error 事件'; };
    socket.onclose = (event) => { closeInfo = { code: event.code, wasClean: event.wasClean, reason: event.reason }; };

    for (const at of [400, 900, 1500]) {
      const wait = at - (performance.now() - started);
      if (wait > 0) { await sleep(wait); }
      readyStates.push(socket.readyState);
    }
    try { socket.close(); } catch { /* ignore */ }
    await sleep(250);

    result.status = 200;
    result.ms = Math.round(performance.now() - started);
    result.extra.messages = messages;
    result.body = messages.join('\n');
    result.extra.openCount = openCount;
    result.extra.readyStates = readyStates;
    result.extra.closeInfo = closeInfo;
    result.extra.finalReadyState = socket.readyState;
    result.extra.networkHit = await networkHit(item);
    resolve(result);
  });
}

/* ------------------------------------------------------------------ 执行 */

const RUNNERS = {
  fetch: runFetch,
  xhr: runXhr,
  eventsource: runEventSource,
  websocket: runWebSocket,
};

const TRANSPORT_LABEL = {
  fetch: 'Fetch',
  xhr: 'XHR',
  eventsource: 'EventSource',
  websocket: 'WebSocket',
};

async function execute(item, transport) {
  const runner = RUNNERS[transport];
  if (!runner) return;
  const key = `${item.id}:${transport}`;

  const entry = { result: null, verdict: { state: 'error', detail: '运行中…' }, at: Date.now() };
  state.results.set(key, entry);
  renderResult(item.id, transport);

  const button = nodes.get(item.id)?.card.querySelector(`.act[data-t="${transport}"]`);
  if (button) { button.disabled = true; }

  let result;
  try {
    result = await runner(item);
  } catch (error) {
    result = baseResult(transport);
    result.error = `执行异常：${error?.message ?? error}`;
  }

  let verdict;
  try {
    verdict = item.verify(result) ?? { state: 'fail', detail: '用例没有返回判定结果' };
  } catch (error) {
    verdict = { state: 'fail', detail: `断言抛错：${error?.message ?? error}` };
  }

  entry.result = result;
  entry.verdict = verdict;
  entry.at = Date.now();
  if (button) { button.disabled = false; }
  renderResult(item.id, transport);
  renderStats();
  return { item, transport, result, verdict };
}

/** 顺序执行（并发跑会把慢接口和流式用例搅在一起，也不好读结果） */
async function runList(list, transports) {
  for (const item of list) {
    const available = item.transports ?? ['fetch', 'xhr'];
    for (const transport of transports ?? available) {
      if (!available.includes(transport)) continue;

      await execute(item, transport);
    }
  }
}

/* ------------------------------------------------------------------ 渲染 */

function transportsOf(item) {
  return item.transports ?? ['fetch', 'xhr'];
}

function ruleSummary(item) {
  if (!item.rule) return '无规则 · 只验证真实链路';
  const parts = [`匹配 <code>${escapeHtml(item.rule.request)}</code>`];
  const script = item.rule.lanes?.request?.schemes?.[0]?.actions?.script ?? {};
  if (script.url) { parts.push(`改 URL → <code>${escapeHtml(script.url)}</code>`); }
  if (script.method) { parts.push(`改方法 → <code>${escapeHtml(script.method)}</code>`); }
  if (script.body) { parts.push('改请求体 / URL'); }
  if (script.headers) { parts.push('改请求头'); }
  const scheme = item.rule.responses?.[0] ?? {};
  if (scheme.streamKind) { parts.push(`声明式 mock（${scheme.streamKind.toUpperCase()}）`); }
  if (scheme.executionMode === 'transform') { parts.push('JS 转换真实响应'); }
  if (scheme.statusCode && scheme.statusCode !== '200') { parts.push(`状态码 → ${scheme.statusCode}`); }
  return parts.join(' · ');
}

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function createCaseCard(item) {
  const card = document.createElement('article');
  card.className = 'case';
  card.dataset.id = item.id;

  const head = document.createElement('div');
  head.className = 'case-head';
  head.innerHTML = `
    <span class="case-title">${escapeHtml(item.title)}</span>
    <span class="method" data-m="${escapeHtml(item.method ?? 'GET')}">${escapeHtml(item.method ?? 'GET')}</span>
    <code class="path">${escapeHtml(item.path)}</code>
    <span class="case-id">${escapeHtml(item.id)}</span>
  `;
  card.appendChild(head);

  const desc = document.createElement('p');
  desc.className = 'desc';
  desc.textContent = item.desc ?? '';
  card.appendChild(desc);

  const rule = document.createElement('div');
  rule.className = 'rule-hint';
  rule.innerHTML = `<b>规则</b>：${ruleSummary(item)}`;
  if (item.rule) {
    rule.title = '点击复制该用例的规则 JSON';
    rule.style.cursor = 'copy';
    rule.addEventListener('click', () => copyText(JSON.stringify(item.rule, null, 2), '已复制该用例规则'));
  }
  card.appendChild(rule);

  const actions = document.createElement('div');
  actions.className = 'actions';
  for (const transport of transportsOf(item)) {
    const button = document.createElement('button');
    button.className = 'act';
    button.dataset.t = transport;
    button.textContent = TRANSPORT_LABEL[transport] ?? transport;
    button.addEventListener('click', () => { void execute(item, transport); });
    actions.appendChild(button);
  }
  card.appendChild(actions);

  const results = document.createElement('div');
  results.className = 'results';
  card.appendChild(results);

  return { card, results };
}

function renderResult(caseId, transport) {
  const node = nodes.get(caseId);
  if (!node) return;
  const entry = state.results.get(`${caseId}:${transport}`);
  let box = node.results.querySelector(`.result[data-t="${transport}"]`);
  if (!entry) {
    box?.remove();
    return;
  }
  if (!box) {
    box = document.createElement('div');
    box.className = 'result';
    box.dataset.t = transport;
    node.results.appendChild(box);
  }
  const { result, verdict } = entry;
  box.dataset.state = verdict.state;

  const status = result ? (result.status || (result.error ? 'ERR' : '0')) : '…';
  const ms = result ? `${result.ms}ms` : '';
  const body = result?.body ?? '';
  const preview = body.length > 4000 ? `${body.slice(0, 4000)}\n… 还有 ${body.length - 4000} 字符` : body;

  box.innerHTML = `
    <div class="result-head">
      <span class="tp" data-t="${transport}">${TRANSPORT_LABEL[transport] ?? transport}</span>
      <span class="verdict">${STATE_LABEL[verdict.state] ?? verdict.state}</span>
      <span class="meta">status ${escapeHtml(status)} · ${escapeHtml(ms)}</span>
    </div>
    <div class="detail">${escapeHtml(verdict.detail)}</div>
    ${body ? `<details class="body"><summary>响应体 / 帧内容（${body.length} 字符）</summary><pre>${escapeHtml(preview)}</pre></details>` : ''}
  `;
}

function renderStats() {
  const counts = { pass: 0, fail: 0, miss: 0, error: 0 };
  for (const entry of state.results.values()) {
    counts[entry.verdict.state] = (counts[entry.verdict.state] ?? 0) + 1;
  }
  for (const [key, value] of Object.entries(counts)) {
    const el = document.querySelector(`.num[data-state="${key}"]`);
    if (el) { el.textContent = String(value); }
  }
}

function matchesFilter(item) {
  if (state.group !== 'all' && item.group !== state.group) return false;
  if (!state.query) return true;
  const q = state.query.toLowerCase();
  return `${item.id} ${item.title} ${item.desc ?? ''} ${item.path}`.toLowerCase().includes(q);
}

function render() {
  const app = $('#app');
  app.innerHTML = '';
  nodes.clear();

  for (const group of GROUPS) {
    const list = CASES.filter((item) => item.group === group.id && matchesFilter(item));
    if (!list.length) continue;

    const section = document.createElement('section');
    section.className = 'group';

    const head = document.createElement('div');
    head.className = 'group-head';
    head.innerHTML = `<h2>${escapeHtml(group.title)}</h2><span class="gdesc">${escapeHtml(group.desc)}</span><span class="gdesc">${list.length} 个用例</span>`;
    const runGroup = document.createElement('button');
    runGroup.className = 'btn ghost';
    runGroup.textContent = '运行本组';
    runGroup.addEventListener('click', async () => {
      runGroup.disabled = true;
      await runList(list);
      runGroup.disabled = false;
    });
    head.appendChild(runGroup);
    section.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'cases';
    for (const item of list) {
      const node = createCaseCard(item);
      nodes.set(item.id, node);
      grid.appendChild(node.card);
    }
    section.appendChild(grid);
    app.appendChild(section);
  }

  // 回填已有结果
  for (const item of CASES) {
    for (const transport of transportsOf(item)) {
      renderResult(item.id, transport);
    }
  }
  renderStats();
}

/* ------------------------------------------------------------------ 规则导入 */

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    toast(message);
  }
}

function rulesJson() {
  return JSON.stringify(buildRuleConfig(BASE), null, 2);
}

/* ------------------------------------------------------------------ 启动 */

async function boot() {
  // 分组筛选
  const filter = $('#groupFilter');
  const all = document.createElement('button');
  all.className = 'chip active';
  all.textContent = `全部 ${CASES.length}`;
  all.addEventListener('click', () => { state.group = 'all'; setActiveChip(all); render(); });
  filter.appendChild(all);
  for (const group of GROUPS) {
    const count = CASES.filter((item) => item.group === group.id).length;
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.textContent = `${group.title} ${count}`;
    chip.addEventListener('click', () => { state.group = group.id; setActiveChip(chip); render(); });
    filter.appendChild(chip);
  }

  $('#search').addEventListener('input', (event) => {
    state.query = event.target.value.trim();
    render();
  });

  $('#runAll').addEventListener('click', async (event) => {
    event.target.disabled = true;
    await runList(CASES.filter(matchesFilter));
    event.target.disabled = false;
    toast('全部用例执行完毕');
  });
  $('#runFetch').addEventListener('click', async (event) => {
    event.target.disabled = true;
    await runList(CASES.filter(matchesFilter), ['fetch']);
    event.target.disabled = false;
  });
  $('#runXhr').addEventListener('click', async (event) => {
    event.target.disabled = true;
    await runList(CASES.filter(matchesFilter), ['xhr']);
    event.target.disabled = false;
  });
  $('#clearResults').addEventListener('click', () => { state.results.clear(); render(); });
  $('#copyRules').addEventListener('click', () => { void copyText(rulesJson(), '规则 JSON 已复制，去扩展主面板导入'); });
  $('#downloadRules').addEventListener('click', () => {
    const blob = new Blob([rulesJson()], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'ajax-tools-mock-cases.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 3000);
  });
  $('#clearLog').addEventListener('click', async () => {
    await fetch('/__log/clear');
    toast('服务端请求日志已清空');
  });

  render();

  try {
    const res = await fetch('/__ping', { cache: 'no-store' });
    const info = await res.json();
    $('#serverInfo').textContent = `mock 服务 http://localhost:${info.port} · 跨域基址 ${ALT} · ${CASES.length} 个用例（${CASES.filter((c) => c.rule).length} 条规则）`;
  } catch {
    $('#serverInfo').textContent = 'mock 服务未响应，请先运行 node mock/server.mjs';
  }
}

function setActiveChip(active) {
  document.querySelectorAll('.chip').forEach((chip) => chip.classList.toggle('active', chip === active));
}

void boot();

// 供自动化脚本驱动：window.__MOCK_TESTS__ 暴露用例与结果
window.__MOCK_TESTS__ = {
  cases: CASES,
  execute,
  runList,
  results: state.results,
  base: BASE,
  alt: ALT,
  /** 执行单个用例并返回可序列化的判定结果（自动化脚本用） */
  run: async (caseId, transport) => {
    const item = CASES.find((entry) => entry.id === caseId);
    if (!item) return { state: 'error', detail: `未知用例：${caseId}` };
    const { verdict, result } = await execute(item, transport);
    return {
      state: verdict.state,
      detail: verdict.detail,
      status: result.status,
      ms: result.ms,
      error: result.error,
      body: String(result.body ?? '').slice(0, 400),
    };
  },
};
