/** Monaco 编辑器的「Example」下拉示例模板（迁移自原 common/value.ts） */

export const HEADERS_EXAMPLES = [
  {
    egType: 'json',
    egTitle: 'e.g. json',
    egText: `{\n  "Content-Type": "application/json"\n}\n`,
  },
  {
    egType: 'javascript',
    egTitle: 'e.g. javascript',
    egText: `return {\n  "Content-Type": "application/json"\n}\n`,
  },
];

export const REQUEST_PAYLOAD_EXAMPLES = [
  {
    egTitle: 'e.g. GET',
    egText: `const { requestUrl, queryStringParameters } = arguments[0];

let newRequestUrl = requestUrl.split('?')[0] + '?';
const queryParams = Object.assign(queryStringParameters, {
  // Add or replace the input parameters
  test: 'test123'
})
Object.keys(queryParams).forEach((key, index) => {
  if (index !== 0) newRequestUrl += '&';
  newRequestUrl += key+'='+queryParams[key];
});

return newRequestUrl;
`,
  },
  {
    egTitle: 'e.g. POST Json',
    egText: `// if args is Json
const args = arguments[0];

const params = JSON.parse(args);
params.test = 'test123';

return JSON.stringify(params);
`,
  },
  {
    egTitle: 'e.g. POST FormData',
    egText: `// if args is FormData Object
const args = arguments[0];

args.append('test', 'test123');

return args;
`,
  },
];

export const JSON_RESPONSE_EXAMPLES = [
  {
    egType: 'json',
    egTitle: '基础对象',
    egText: `{
  "code": 0,
  "message": "ok",
  "data": {
    "id": 1,
    "name": "示例"
  }
}
`,
  },
  {
    egType: 'json',
    egTitle: '列表 / 分页',
    egText: `{
  "code": 0,
  "data": {
    "list": [
      { "id": 1, "name": "第一项" },
      { "id": 2, "name": "第二项" }
    ],
    "total": 2,
    "page": 1,
    "pageSize": 20
  }
}
`,
  },
  {
    egType: 'json',
    egTitle: '错误响应',
    egText: `{
  "code": 400,
  "message": "参数不合法",
  "data": null
}
`,
  },
];

/**
 * JS 响应体示例。
 *
 * 引擎会把函数返回值直接作为响应体：返回对象时自动 JSON.stringify，
 * 返回字符串时原样输出。不要包成旧版的 `{ status, response }`。
 */
export const JS_RESPONSE_EXAMPLES = [
  {
    egType: 'javascript',
    egTitle: '按 req body 返回不同 JSON',
    egText: `// args 结构见「查看可用变量」模板
const { method, url, headers, payload, originalResponse } = args;
const raw = payload.requestPayload;

let body = {};
try {
  body = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? {});
} catch {
  body = {};
}

// 按请求体字段分流；状态码请在变体的「状态码」里设置，不在这里返回
if (body.type === 'vip') {
  return {
    code: 0,
    data: { plan: 'vip', price: 0 },
  };
}

return {
  code: 0,
  data: { plan: 'basic', price: 99 },
};
`,
  },
  {
    egType: 'javascript',
    egTitle: '按 query 返回不同 JSON',
    egText: `const { method, url, headers, payload, originalResponse } = args;
const query = payload.queryStringParameters;
const id = Number(query.id ?? 0);

if (id > 100) {
  return {
    code: 0,
    data: { level: 'large', id },
  };
}

return {
  code: 0,
  data: { level: 'small', id },
};
`,
  },
  {
    egType: 'javascript',
    egTitle: '查看可用变量',
    egText: `// args 是唯一入参：
// method / url / headers / payload.queryStringParameters /
// payload.requestPayload / originalResponse
const { method, url, headers, payload, originalResponse } = args;

return {
  method,
  url,
  headers,
  queryStringParameters: payload.queryStringParameters,
  requestPayload: payload.requestPayload,
  originalResponse,
};
`,
  },
  {
    egType: 'javascript',
    egTitle: 'Mock.js 随机 JSON',
    egText: `const data = Mock.mock({
  'list|5': [{
    'id|+1': 1,
    'name': '@cname',
    'price|10-100': 1,
  }],
});

return {
  code: 0,
  data,
};
`,
  },
  {
    egType: 'javascript',
    egTitle: '返回纯文本 / HTML',
    egText: `// 返回字符串时原样作为响应体，不会自动加引号。
// JSON 请直接 return 对象，不要 return JSON 字符串。
return '<section data-mock="true"><h2>MOCK HTML</h2></section>';
`,
  },
];

/** 通用响应示例池；具体编辑器按类型取上面两组，避免把 JS 模板塞给 JSON */
export const RESPONSE_EXAMPLES = [...JSON_RESPONSE_EXAMPLES, ...JS_RESPONSE_EXAMPLES];

export const DECLARATIVE_NET_REQUEST_EXAMPLES = [
  {
    egTitle: 'e.g. redirect url',
    egText: `[
  {
    "id": 1,
    "priority": 1,
    "action": {
      "type": "redirect",
      "redirect": {
        "transform": {
          "host": "new.react.docschina.org",
          "scheme": "https"
        }
      }
    },
    "condition": {
      "urlFilter": "main",
      "domains" : ["react.docschina.org"],
      "resourceTypes": ["script"]
    }
  }
]
`,
  },
  {
    egTitle: 'e.g. block url',
    egText: `[
  {
    "id" : 1,
    "priority": 1,
    "action" : { "type" : "block" },
    "condition" : {
      "urlFilter" : "main",
      "domains" : ["react.docschina.org"],
      "resourceTypes" : ["script"]
    }
  }
]
`,
  },
];

/**
 * SSE 规则示例：标准 `event:` / `data:` 帧，空行分隔事件。
 * 引擎按帧依次派发，默认发完即关闭（可在弹窗里切换成长连接）。
 */
export const SSE_EXAMPLES = [
  {
    egType: 'sse',
    egTitle: '基础消息（单帧）',
    egText: `data: {"status":200,"message":"ok"}

`,
  },
  {
    egType: 'sse',
    egTitle: '多事件 + 结束帧',
    egText: `event: message
data: {"id":1,"text":"hello"}

event: message
data: {"id":2,"text":"world"}

event: done
data: [DONE]

`,
  },
  {
    egType: 'sse',
    egTitle: '命名事件 + 多行 data',
    egText: `event: update
data: {
data:   "id": 1,
data:   "text": "多行 data 会在客户端拼成同一个字符串"
data: }

`,
  },
  {
    egType: 'sse',
    egTitle: '仅结束帧 [DONE]',
    egText: `data: [DONE]

`,
  },
];

/**
 * WebSocket 规则示例：每行一帧，`<` 下行帧，`>` 表示「客户端 send 之后要回的帧」。
 */
export const WS_EXAMPLES = [
  {
    egType: 'websocket',
    egTitle: '连接欢迎 + 心跳推送',
    egText: `< {"type":"welcome","sid":"mock-1"}
< {"type":"tick","n":1}
< {"type":"tick","n":2}
`,
  },
  {
    egType: 'websocket',
    egTitle: '客户端发送后回帧',
    egText: `< {"type":"ready"}
> {"type":"pong","ok":true}
`,
  },
  {
    egType: 'websocket',
    egTitle: '文本与 JSON 混合',
    egText: `< notice: connected
< {"type":"message","id":1,"text":"hello"}
> {"type":"ack","id":1}
`,
  },
];
