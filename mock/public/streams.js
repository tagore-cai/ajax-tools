const RUN_ID = `stream-lab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const MAX_EVENTS = 80;
const active = new Map();

const $ = (selector) => document.querySelector(selector);

function setStatus(transport, text, state = 'closed') {
  const node = $(`[data-status="${transport}"]`);
  node.textContent = text;
  node.dataset.state = state;
}

function addEvent(transport, kind, body) {
  const list = $(`[data-events="${transport}"]`);
  list.querySelector('.empty')?.remove();
  const item = document.createElement('div');
  item.className = 'event';
  item.dataset.kind = kind === 'error' ? 'error' : 'message';
  const label = document.createElement('span');
  label.className = 'event-kind';
  label.textContent = kind;
  const content = document.createElement('span');
  content.className = 'event-body';
  content.textContent = body;
  item.append(label, content);
  list.append(item);
  while (list.children.length > MAX_EVENTS) list.firstElementChild.remove();
  const count = $(`[data-count="${transport}"]`);
  const total = Number(count.dataset.total ?? 0) + 1;
  count.dataset.total = String(total);
  count.textContent = `${total} 条${transport === 'websocket' ? '消息' : '事件'}`;
  list.scrollTop = list.scrollHeight;
}

function resetEvents(transport) {
  const list = $(`[data-events="${transport}"]`);
  list.replaceChildren();
  const count = $(`[data-count="${transport}"]`);
  count.dataset.total = '0';
  count.textContent = `0 条${transport === 'websocket' ? '消息' : '事件'}`;
}

function sseUrl(transport) {
  const url = new URL('/api/sse', location.origin);
  url.searchParams.set('keep', '1');
  url.searchParams.set('case', `${RUN_ID}-${transport}`);
  if (transport === 'xhr') { url.pathname = '/api/sse/no-mime'; }
  return url.href;
}

function makeSseDecoder(emit) {
  let pending = '';
  let data = [];
  let eventName = '';
  let hasData = false;

  const dispatchLine = (line) => {
    if (line === '') {
      if (hasData) { emit(eventName || 'message', data.join('\n')); }
      data = [];
      eventName = '';
      hasData = false;
      return;
    }
    if (line.startsWith(':')) return;
    const separator = line.indexOf(':');
    const field = separator < 0 ? line : line.slice(0, separator);
    const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
    if (field === 'data') {
      data.push(value);
      hasData = true;
    } else if (field === 'event') { eventName = value; }
  };

  return {
    push(chunk) {
      pending += chunk;
      let index = 0;
      let start = 0;
      while (index < pending.length) {
        const code = pending.charCodeAt(index);
        if (code !== 10 && code !== 13) { index += 1; continue; }
        if (code === 13 && index === pending.length - 1) break;
        dispatchLine(pending.slice(start, index));
        if (code === 13 && pending.charCodeAt(index + 1) === 10) { index += 1; }
        index += 1;
        start = index;
      }
      pending = pending.slice(start);
    },
  };
}

function startEventSource() {
  setStatus('eventsource', '正在连接', 'connecting');
  const source = new EventSource(sseUrl('eventsource'));
  let sawOpen = false;
  source.onopen = () => { sawOpen = true; setStatus('eventsource', '已连接', 'open'); };
  source.onmessage = (event) => addEvent('eventsource', event.type, event.data);
  source.addEventListener('done', (event) => addEvent('eventsource', event.type, event.data));
  source.onerror = () => setStatus('eventsource', sawOpen ? '连接中断，等待重连' : '连接失败或等待重连', 'reconnecting');
  return {
    stop() { source.close(); setStatus('eventsource', '已断开'); },
  };
}

function startFetch() {
  const controller = new AbortController();
  const decoder = new TextDecoder();
  const parse = makeSseDecoder((name, data) => addEvent('fetch', name, data));
  setStatus('fetch', '正在连接', 'connecting');
  const task = fetch(sseUrl('fetch'), {
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  }).then(async (response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!response.body) throw new Error('响应没有可读取的流');
    setStatus('fetch', '已连接', 'open');
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parse.push(decoder.decode(value, { stream: true }));
      }
      parse.push(decoder.decode());
      if (!controller.signal.aborted) { setStatus('fetch', '服务端已结束'); }
    } finally {
      reader.releaseLock();
    }
  }).catch((error) => {
    if (error.name !== 'AbortError') {
      setStatus('fetch', '连接失败', 'error');
      addEvent('fetch', 'error', error.message ?? String(error));
    }
  });
  void task;
  return {
    stop() { controller.abort(); setStatus('fetch', '已断开'); },
  };
}

function startXhr() {
  const xhr = new XMLHttpRequest();
  const parse = makeSseDecoder((name, data) => addEvent('xhr', name, data));
  let consumed = 0;
  setStatus('xhr', '正在连接', 'connecting');
  xhr.open('GET', sseUrl('xhr'));
  xhr.setRequestHeader('Accept', 'text/event-stream');
  xhr.onprogress = () => {
    setStatus('xhr', '已连接', 'open');
    const chunk = xhr.responseText.slice(consumed);
    consumed = xhr.responseText.length;
    parse.push(chunk);
  };
  xhr.onerror = () => {
    setStatus('xhr', '连接失败', 'error');
    addEvent('xhr', 'error', `HTTP ${xhr.status || '网络错误'}`);
  };
  xhr.onloadend = () => {
    if (xhr.status && xhr.status >= 400) {
      setStatus('xhr', `HTTP ${xhr.status}`, 'error');
      addEvent('xhr', 'error', `HTTP ${xhr.status}`);
    } else if (xhr.status && xhr.status < 400) { setStatus('xhr', '服务端已结束'); }
  };
  xhr.send();
  return {
    stop() { xhr.abort(); setStatus('xhr', '已断开'); },
  };
}

function startWebSocket() {
  const url = new URL('/ws/echo', location.origin.replace(/^http/, 'ws'));
  url.searchParams.set('case', `${RUN_ID}-websocket`);
  setStatus('websocket', '正在连接', 'connecting');
  const socket = new WebSocket(url);
  const sendButton = $('#send-ws');
  socket.onopen = () => {
    setStatus('websocket', '已连接', 'open');
    sendButton.disabled = false;
  };
  socket.onmessage = (event) => addEvent('websocket', '收到', String(event.data));
  socket.onerror = () => {
    setStatus('websocket', '连接失败', 'error');
    addEvent('websocket', 'error', 'WebSocket error 事件');
  };
  socket.onclose = (event) => {
    sendButton.disabled = true;
    if ($('#toggle-websocket').checked) { $('#toggle-websocket').checked = false; }
    active.delete('websocket');
    setStatus('websocket', `已关闭 (${event.code})`);
  };
  return {
    send(message) { if (socket.readyState === WebSocket.OPEN) { socket.send(message); } },
    stop() { socket.close(1000, 'user disconnect'); setStatus('websocket', '已断开'); },
  };
}

const starters = {
  eventsource: startEventSource,
  fetch: startFetch,
  xhr: startXhr,
  websocket: startWebSocket,
};

function toggle(transport, enabled) {
  if (enabled) {
    resetEvents(transport);
    const connection = starters[transport]();
    active.set(transport, connection);
  } else {
    active.get(transport)?.stop();
    active.delete(transport);
  }
}

document.querySelectorAll('[data-transport]').forEach((input) => {
  input.addEventListener('change', () => toggle(input.dataset.transport, input.checked));
});

$('#stop-all').addEventListener('click', () => {
  for (const input of document.querySelectorAll('[data-transport]')) {
    if (!input.checked) continue;
    input.checked = false;
    toggle(input.dataset.transport, false);
  }
});

$('#clear-log').addEventListener('click', () => {
  for (const input of document.querySelectorAll('[data-transport]')) resetEvents(input.dataset.transport);
});

$('#send-ws').addEventListener('click', () => {
  const input = $('#ws-message');
  if (!input.value.trim()) return;
  active.get('websocket')?.send(input.value);
  addEvent('websocket', '发送', input.value);
  input.value = '';
});

$('#ws-message').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { $('#send-ws').click(); }
});

window.addEventListener('pagehide', () => {
  for (const connection of active.values()) connection.stop();
  active.clear();
});
