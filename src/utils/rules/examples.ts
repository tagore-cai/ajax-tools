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

export const RESPONSE_EXAMPLES = [
  {
    egType: 'json',
    egTitle: 'e.g. json Basic',
    egText: `{\n  "status": 200,\n  "response": "OK"\n}\n`,
  },
  {
    egType: 'javascript',
    egTitle: 'e.g. javascript Basic',
    egText: `const data = [];
for (let i = 0; i < 10; i++) {
  data.push({ id: i });
}

return {
  "status": 200,
  "response": data
}
`,
  },
  {
    egType: 'javascript',
    egTitle: 'e.g. javascript Mock.js',
    egText: `const data = Mock.mock({
  'list|1-10': [{
    'id|+1': 1
  }]
});

return {
  "status": 200,
  "response": data
}

// Mock.js: https://github.com/nuysoft/Mock/wiki/Getting-Started
`,
  },
  {
    egType: 'javascript',
    egTitle: 'e.g. javascript Create Scene',
    egText: `const { method, payload, originalResponse } = arguments[0];
if (method === 'get') { // Method
  // do something
}
if (payload) { // parameters { queryStringParameters，requestPayload }
  // do something
}

return {
  "status": 200,
  "response": originalResponse
}
`,
  },
];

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
    egTitle: 'e.g. sse 多事件',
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
    egTitle: 'e.g. sse 单帧多行 data',
    egText: `data: {"status":200,
data: "msg":"multi-line data 会拼成同一帧"}

`,
  },
];

/**
 * WebSocket 规则示例：每行一帧，`<` 下行帧，`>` 表示「客户端 send 之后要回的帧」。
 */
export const WS_EXAMPLES = [
  {
    egType: 'websocket',
    egTitle: 'e.g. ws 下行 + send 回帧',
    egText: `< {"type":"welcome","sid":"mock-1"}
< {"type":"tick","n":1}
> {"type":"pong","echo":true}
`,
  },
  {
    egType: 'websocket',
    egTitle: 'e.g. ws 纯下行推送',
    egText: `< {"type":"notice","text":"mock 推送"}
< {"type":"notice","text":"第二条"}
`,
  },
];
