#!/usr/bin/env node
/**
 * SSE 拼接结果逻辑回归（不依赖浏览器）。
 *
 * 用法：node --import ./mock/ts-loader.mjs mock/verify-sse-concat.mjs
 */
import { concatSse } from '../src/utils/capture/sseConcat.ts';

let pass = 0;
let fail = 0;
function check(label, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`✓ ${label}`);
  } else {
    fail += 1;
    console.log(`✗ ${label}${detail ? '：' + detail : ''}`);
  }
}

const openai = [
  { eventName: 'message', body: '{"choices":[{"delta":{"content":"你"}}]}' },
  { eventName: 'message', body: '{"choices":[{"delta":{"content":"好"}}]}' },
  { eventName: 'message', body: '[DONE]' },
];
check('OpenAI delta 提取正文', concatSse(openai, 'text').text === '你好');
check('OpenAI [DONE] 被跳过', concatSse(openai, 'text').skipped === 1, 'skipped=' + concatSse(openai, 'text').skipped);

const anthropic = [
  { eventName: 'message_start', body: '{"type":"message_start","message":{"id":"x"}}' },
  {
    eventName: 'content_block_delta',
    body: '{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}',
  },
  {
    eventName: 'content_block_delta',
    body: '{"type":"content_block_delta","delta":{"type":"text_delta","text":" world"}}',
  },
  { eventName: 'message_stop', body: '{"type":"message_stop"}' },
];
const ar = concatSse(anthropic, 'text');
check('Anthropic text_delta 提取正文', ar.text === 'Hello world', JSON.stringify(ar));
check('Anthropic 控制帧跳过 2 个', ar.skipped === 2, 'skipped=' + ar.skipped);
check('Anthropic 提取帧计数', ar.extracted === 2, 'extracted=' + ar.extracted);

const plain = [
  { eventName: 'message', body: '你' },
  { eventName: 'message', body: '好' },
  { eventName: 'message', body: '呀' },
];
check('纯文本流 raw 逐帧换行', concatSse(plain, 'raw').text === '你\n好\n呀');
check('纯文本流 text 视图回退 raw', concatSse(plain, 'text').view === 'raw');
check('纯文本流 text 视图保留正文', concatSse(plain, 'text').text === '你好呀');

const frames = concatSse(plain, 'frames').text;
check(
  '规范帧含 event/data/空行',
  frames === 'event: message\ndata: 你\n\n\nevent: message\ndata: 好\n\n\nevent: message\ndata: 呀\n\n',
  JSON.stringify(frames),
);

const errorFrame = [
  { eventName: 'message', body: '{"choices":[{"delta":{"content":"部分回答"}}]}' },
  { eventName: 'error', body: '{"error":{"message":"rate limit"}}' },
];
const er = concatSse(errorFrame, 'text');
check('error 事件不污染正文', er.text === '部分回答', JSON.stringify(er));
check('error 事件计入跳过', er.skipped === 1, 'skipped=' + er.skipped);

const gemini = [
  { eventName: 'message', body: '{"candidates":[{"content":{"parts":[{"text":"Gem"}]}}]}' },
  { eventName: 'message', body: '{"candidates":[{"content":{"parts":[{"text":"ini"}]}}]}' },
];
check('Gemini candidates 提取正文', concatSse(gemini, 'text').text === 'Gemini');

const mixed = [
  { eventName: 'message', body: '{"choices":[{"delta":{"content":"A"}}]}' },
  { eventName: 'message', body: '不是 JSON 的文本' },
  { eventName: 'ping', body: '' },
];
const mr = concatSse(mixed, 'text');
check('混合流正确提取与跳过', mr.text === 'A不是 JSON 的文本' && mr.skipped === 1, JSON.stringify(mr));

// —— 累积快照流：每帧是截至当前的完整正文 ——
const cumulativePlain = [
  { eventName: 'message', body: '你' },
  { eventName: 'message', body: '你好' },
  { eventName: 'message', body: '你好呀' },
];
const cp = concatSse(cumulativePlain, 'text');
check('累积纯文本只取最后一帧', cp.text === '你好呀', JSON.stringify(cp));
check('累积纯文本标记 cumulative', cp.cumulative === true);

const cumulativeJson = [
  { eventName: 'message', body: '{"choices":[{"delta":{"content":"你"}}]}' },
  { eventName: 'message', body: '{"choices":[{"delta":{"content":"你好"}}]}' },
  { eventName: 'message', body: '{"choices":[{"delta":{"content":"你好呀"}}]}' },
];
const cj = concatSse(cumulativeJson, 'text');
check('累积 JSON 快照只取最后一帧', cj.text === '你好呀', JSON.stringify(cj));
check('累积 JSON 标记 cumulative', cj.cumulative === true);

const cumulativeWithEmptyFirst = [
  { eventName: 'message', body: '' },
  { eventName: 'message', body: 'A' },
  { eventName: 'message', body: 'AB' },
];
const ce = concatSse(cumulativeWithEmptyFirst, 'text');
check('首帧空内容不打断累积识别', ce.cumulative === true && ce.text === 'AB', JSON.stringify(ce));

const incremental = [
  { eventName: 'message', body: '你' },
  { eventName: 'message', body: '好' },
  { eventName: 'message', body: '呀' },
];
check('增量流不误判为累积', concatSse(incremental, 'text').cumulative === false);
check('增量流仍正确连接', concatSse(incremental, 'text').text === '你好呀');

check('raw 视图不做累积折叠', concatSse(cumulativePlain, 'raw').text === '你\n你好\n你好呀');
check('raw 视图不标记 cumulative', concatSse(cumulativePlain, 'raw').cumulative === false);
check('单帧不误判累积', concatSse([{ eventName: 'message', body: '你好' }], 'text').cumulative === false);

check('空事件不报错', concatSse([], 'text').text === '');

// —— 自建协议：正文在 result 字段，结尾是 {"message":"done"} 控制帧 ——
const resultStream = [
  { eventName: 'message', body: '{"result":"一、梳理审查对象："}' },
  { eventName: 'message', body: '{"result":"需围绕职权依据展开"}' },
  { eventName: 'message', body: '{"result":"</think>"}' },
  { eventName: 'message', body: '{"message":"done"}' },
];
const rs = concatSse(resultStream, 'text');
check('result 字段提取正文', rs.text === '一、梳理审查对象：需围绕职权依据展开</think>', JSON.stringify(rs));
check('result 流提取帧数', rs.extracted === 3, 'extracted=' + rs.extracted);
check('{"message":"done"} 判为控制帧', rs.skipped === 1, 'skipped=' + rs.skipped);
check('result 流不误判累积', rs.cumulative === false);

// —— 其他自建字段 ——
check(
  'answer 字段提取',
  concatSse(
    [
      { eventName: 'message', body: '{"answer":"A"}' },
      { eventName: 'message', body: '{"answer":"B"}' },
    ],
    'text',
  ).text === 'AB',
);
check('output 字段提取', concatSse([{ eventName: 'message', body: '{"output":"A"}' }], 'text').text === 'A');
check(
  '嵌套 data.result 提取',
  concatSse(
    [
      { eventName: 'message', body: '{"data":{"result":"A"}}' },
      { eventName: 'message', body: '{"data":{"result":"B"}}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  '唯一非状态字符串字段兜底',
  concatSse(
    [
      { eventName: 'message', body: '{"whatever":"A"}' },
      { eventName: 'message', body: '{"whatever":"B"}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  'OpenAI Responses delta 字符串',
  concatSse(
    [
      { eventName: 'message', body: '{"type":"response.output_text.delta","delta":"A"}' },
      { eventName: 'message', body: '{"type":"response.output_text.delta","delta":"B"}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  '旧版 completions choices[].text',
  concatSse([{ eventName: 'message', body: '{"choices":[{"text":"A"}]}' }], 'text').text === 'A',
);

// —— 控制帧不会因为 status 字段被误当正文 ——
check(
  'status:done 不进正文',
  concatSse([{ eventName: 'message', body: '{"status":"done"}' }], 'text').text === '{"status":"done"}',
);
check(
  '纯控制帧回退 raw 而非空白',
  concatSse([{ eventName: 'message', body: '{"code":0,"msg":"ok"}' }], 'text').view === 'raw',
);
check(
  'error 对象帧被跳过',
  concatSse([{ eventName: 'message', body: '{"error":{"message":"rate limit"}}' }], 'text').skipped === 1,
);

// —— review 补齐的盲区 ——
const cumulativeWithControl = [
  { eventName: 'message', body: '{"result":"你"}' },
  { eventName: 'ping', body: '' },
  { eventName: 'message', body: '{"result":"你好"}' },
  { eventName: 'message', body: '{"message":"done"}' },
];
const cc = concatSse(cumulativeWithControl, 'text');
check('累积流 + 控制帧仍识别累积', cc.cumulative === true && cc.text === '你好', JSON.stringify(cc));
check('累积流控制帧计数', cc.skipped === 2, 'skipped=' + cc.skipped);

const allControl = [
  { eventName: 'message_start', body: '{"type":"message_start"}' },
  { eventName: 'ping', body: '' },
  { eventName: 'message', body: '[DONE]' },
];
const ac = concatSse(allControl, 'text');
check('全控制帧 skipped 计数', ac.skipped === 3, JSON.stringify(ac));
check('全控制帧回退 raw', ac.view === 'raw' && ac.extracted === 0);

const emptyBody = [{ eventName: 'message', body: '' }];
check(
  '空 body 的 frames 仍输出 event/data',
  concatSse(emptyBody, 'frames').text === 'event: message\ndata: \n\n',
  JSON.stringify(concatSse(emptyBody, 'frames').text),
);

// —— 结构对齐：同深度同字段比较，对象就递归 ——
check('选中路径被回传', rs.path === 'result', 'path=' + rs.path);
check(
  'OpenAI 选中路径',
  concatSse(openai, 'text').path === 'choices[].delta.content',
  'path=' + concatSse(openai, 'text').path,
);
check(
  'Gemini 选中路径',
  concatSse(gemini, 'text').path === 'candidates[].content.parts[].text',
  'path=' + concatSse(gemini, 'text').path,
);
check(
  '深层嵌套递归到叶子',
  concatSse(
    [
      { eventName: 'message', body: '{"a":{"b":{"c":{"text":"A"}}}}' },
      { eventName: 'message', body: '{"a":{"b":{"c":{"text":"B"}}}}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  '数组按下标对齐',
  concatSse(
    [
      { eventName: 'message', body: '{"choices":[{"delta":{"content":"A"}}]}' },
      { eventName: 'message', body: '{"choices":[{"delta":{"content":"B"}}]}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  '数组多下标正文全部合并',
  concatSse(
    [
      { eventName: 'message', body: '{"choices":[{"delta":{"content":"甲"}},{"delta":{"content":"乙"}}]}' },
      { eventName: 'message', body: '{"choices":[{"delta":{"content":"丙"}},{"delta":{"content":"丁"}}]}' },
    ],
    'text',
  ).text === '甲乙丙丁',
);
check(
  '同字段类型不一致时该路径不取',
  concatSse(
    [
      { eventName: 'message', body: '{"x":{"text":"A"}}' },
      { eventName: 'message', body: '{"x":"B"}' },
    ],
    'text',
  ).view === 'raw',
);
check(
  '部分帧缺该字段不影响对齐',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"A"}' },
      { eventName: 'message', body: '{"other":1}' },
      { eventName: 'message', body: '{"result":"B"}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  '元信息字段不参与竞争',
  concatSse(
    [
      { eventName: 'message', body: '{"trace_id":"abc12345","result":"A"}' },
      { eventName: 'message', body: '{"trace_id":"def67890","result":"B"}' },
    ],
    'text',
  ).path === 'result',
);
check(
  '纯数字值不被当正文',
  concatSse(
    [
      { eventName: 'message', body: '{"seq":"1","result":"A"}' },
      { eventName: 'message', body: '{"seq":"2","result":"B"}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  '值为 UUID 不被当正文',
  concatSse(
    [
      { eventName: 'message', body: '{"rid":"123e4567-e89b-12d3-a456-426614174000","result":"A"}' },
      { eventName: 'message', body: '{"rid":"123e4567-e89b-12d3-a456-426614174001","result":"B"}' },
    ],
    'text',
  ).text === 'AB',
);
check(
  '常量值不如变化值优先',
  concatSse(
    [
      { eventName: 'message', body: '{"label":"固定","result":"A"}' },
      { eventName: 'message', body: '{"label":"固定","result":"B"}' },
    ],
    'text',
  ).path === 'result',
);
check(
  '真实业务流 14 帧全提取',
  (() => {
    const real = [
      '{"result":"一、梳理审查对象："}',
      '{"result":"，需围绕职权依据展开"}',
      '{"result":"。\\n二、结合要素审查结论："}',
      '{"result":"法律正确、程序合法。"}',
      '{"result":"：围绕原告诉辩意见逐项回应"}',
      '{"result":"政诉讼法第六十九条。"}',
      '{"result":"</think>"}',
      '{"result":"本院认为，被告北京市公安局海淀分局"}',
      '{"result":"具有作出治安管理行政处罚的法定职权。"}',
      '{"result":"法事实有询问笔录、现场视频"}',
      '{"result":"清楚、证据充分；适用《治安管理处罚法》"}',
      '{"result":"规定正确，并依法履行了受案、调查"}',
      '{"result":"程序合法。复议机关作出的复议决定"}',
      '{"result":"不当。原告的诉讼请求缺乏事实与法律依据。"}',
      '{"message":"done"}',
    ].map((body) => ({ eventName: 'message', body }));
    const out = concatSse(real, 'text');
    return out.extracted === 14 && out.skipped === 1 && out.path === 'result' && out.text.includes('本院认为');
  })(),
);

// —— 证据优先：字段名规则不该误杀正文 ——
check(
  '未知字段名也能选中正文',
  concatSse(
    [
      { eventName: 'message', body: '{"zzz_unheard_of":"被告人张某辩称，其行为属于正当防卫，"}' },
      { eventName: 'message', body: '{"zzz_unheard_of":"不应承担刑事责任。"}' },
    ],
    'text',
  ).path === 'zzz_unheard_of',
);
check(
  '正文恰叫 status 也不被元信息规则误杀',
  concatSse(
    [
      { eventName: 'message', body: '{"status":"本院认为，原告的诉讼请求","seq":"1"}' },
      { eventName: 'message', body: '{"status":"缺乏事实与法律依据，不予支持。","seq":"2"}' },
    ],
    'text',
  ).path === 'status',
);
check(
  '长随机串不压过短正文',
  concatSse(
    [
      { eventName: 'message', body: '{"token":"aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z","text":"第一段"}' },
      { eventName: 'message', body: '{"token":"bC4eF6gH8iK0lM2nO4qR6sT8uV0wX2yZ4a","text":"第二段"}' },
    ],
    'text',
  ).path === 'text',
);
check(
  '纯英文增量流',
  concatSse(
    [
      { eventName: 'message', body: '{"out":"The court finds that "}' },
      { eventName: 'message', body: '{"out":"the claim lacks merit."}' },
    ],
    'text',
  ).text === 'The court finds that the claim lacks merit.',
);
check(
  '单帧也能提取',
  concatSse([{ eventName: 'message', body: '{"x":"唯一一帧的正文内容在这里"}' }], 'text').extracted === 1,
);
check(
  '根节点 error 帧整帧跳过',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"部分回答"}' },
      { eventName: 'message', body: '{"error":{"message":"rate limit"}}' },
    ],
    'text',
  ).text === '部分回答',
);
check(
  '短样本不会被字符构成误杀',
  concatSse(
    [
      { eventName: 'message', body: '{"b":"A"}' },
      { eventName: 'message', body: '{"b":"B"}' },
    ],
    'text',
  ).text === 'AB',
);

// —— final「完整结果」视图：与 text 同一管线，定位为可直接复制的成品 ——
check(
  'final 视图给出完整正文',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"甲"}' },
      { eventName: 'message', body: '{"result":"乙"}' },
    ],
    'final',
  ).text === '甲乙',
);
check(
  'final 视图累积流取最后一帧',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"你"}' },
      { eventName: 'message', body: '{"result":"你好"}' },
    ],
    'final',
  ).text === '你好',
);
check('final 视图跳过控制帧', concatSse(openai, 'final').text === '你好');
check('final 与 text 正文一致', concatSse(resultStream, 'final').text === concatSse(resultStream, 'text').text);
check(
  'final 视图提不出正文时仍回退 raw',
  concatSse(plain, 'final').view === 'raw' && concatSse(plain, 'final').text === '你好呀',
);
check('final 视图空事件不报错', concatSse([], 'final').text === '');

// —— 规模：旧实现按 500 条裁剪，超出后拼接结果不完整；现在不限条数，必须全量拼出 ——
const bulk = (n) =>
  Array.from({ length: n }, (_, i) => ({ eventName: 'message', body: JSON.stringify({ result: `字${i}` }) }));
const expectedBulk = (n) => Array.from({ length: n }, (_, i) => `字${i}`).join('');
for (const n of [500, 501, 2000]) {
  const r = concatSse(bulk(n), 'text');
  check(
    `${n} 条增量流完整拼接`,
    r.text === expectedBulk(n) && r.extracted === n,
    `len=${r.text.length} extracted=${r.extracted}`,
  );
}
check('超长流 final 与 text 一致', concatSse(bulk(2000), 'final').text === expectedBulk(2000));
check(
  '超长流 fullFrame 骨架取最后一帧',
  (() => {
    const r = concatSse(bulk(2000), 'final');
    return r.fullFrame === JSON.stringify({ result: expectedBulk(2000) });
  })(),
);

// —— fullFrame：保留原始 JSON 结构的完整帧，换行/制表符以字面 \n \t 可见 ——
check(
  'fullFrame 增量流拼回原结构',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"不当。原告的诉讼请"}' },
      { eventName: 'message', body: '{"result":"\\n求缺乏事实与法律依据，本院不予支持。"}' },
    ],
    'final',
  ).fullFrame === '{"result":"不当。原告的诉讼请\\n求缺乏事实与法律依据，本院不予支持。"}',
);
check(
  'fullFrame 换行以字面 \\n 可见而非真实换行',
  concatSse([{ eventName: 'message', body: '{"result":"甲\\n乙"}' }], 'final').fullFrame === '{"result":"甲\\n乙"}',
);
check(
  'fullFrame 制表符以字面 \\t 可见',
  concatSse([{ eventName: 'message', body: '{"result":"甲\\t乙"}' }], 'final').fullFrame === '{"result":"甲\\t乙"}',
);
check(
  'fullFrame 空格原样保留',
  concatSse([{ eventName: 'message', body: '{"result":"a  b   c"}' }], 'final').fullFrame === '{"result":"a  b   c"}',
);
check(
  'fullFrame 保留其他字段',
  concatSse(
    [
      {
        eventName: 'message',
        body: '{"requestId":"9f8a1b2c-4d5e-6f70-8192-a3b4c5d6e7f8","result":"不当。原告的诉讼请求"}',
      },
      {
        eventName: 'message',
        body: '{"requestId":"9f8a1b2c-4d5e-6f70-8192-a3b4c5d6e7f9","result":"缺乏事实与法律依据。"}',
      },
    ],
    'final',
  ).fullFrame ===
    '{"requestId":"9f8a1b2c-4d5e-6f70-8192-a3b4c5d6e7f9","result":"不当。原告的诉讼请求缺乏事实与法律依据。"}',
);
check(
  'fullFrame 保留 OpenAI 嵌套结构',
  concatSse(openai, 'final').fullFrame === '{"choices":[{"delta":{"content":"你好"}}]}',
);
check(
  'fullFrame 累积流取最后一帧结构',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"你"}' },
      { eventName: 'message', body: '{"result":"你好"}' },
    ],
    'final',
  ).fullFrame === '{"result":"你好"}',
);
check(
  'fullFrame 尾部控制帧不污染',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"甲"}' },
      { eventName: 'message', body: '{"result":"乙"}' },
      { eventName: 'message', body: '{"message":"done"}' },
    ],
    'final',
  ).fullFrame === '{"result":"甲乙"}',
);
check(
  'fullFrame 数组多下标各归其位',
  concatSse(
    [
      { eventName: 'message', body: '{"choices":[{"delta":{"content":"甲"}},{"delta":{"content":"乙"}}]}' },
      { eventName: 'message', body: '{"choices":[{"delta":{"content":"丙"}},{"delta":{"content":"丁"}}]}' },
    ],
    'final',
  ).fullFrame === '{"choices":[{"delta":{"content":"甲丙"}},{"delta":{"content":"乙丁"}}]}',
);
check('fullFrame 纯文本流为空', concatSse(plain, 'final').fullFrame === undefined);
check(
  'fullFrame 与 text 正文一致',
  (() => {
    const events = [
      { eventName: 'message', body: '{"result":"甲"}' },
      { eventName: 'message', body: '{"result":"乙"}' },
    ];
    const r = concatSse(events, 'final');
    return JSON.parse(r.fullFrame).result === r.text;
  })(),
);
check('fullFrame 空事件为空', concatSse([], 'final').fullFrame === undefined);
check(
  'fullFrame 跳过尾部空帧',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"你好"}' },
      { eventName: 'message', body: '{"result":""}' },
    ],
    'final',
  ).fullFrame === '{"result":"你好"}',
);
check(
  'fullFrame 不取结尾控制帧作骨架',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"甲"}' },
      { eventName: 'message', body: '{"message":"done"}' },
    ],
    'final',
  ).fullFrame === '{"result":"甲"}',
);

// —— raw 视图帧边界：JSON 帧 join('') 会首尾相连成一坨，必须逐帧换行 ——
check(
  'raw JSON 帧逐帧换行',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"甲"}' },
      { eventName: 'message', body: '{"result":"乙"}' },
      { eventName: 'message', body: '{"message":"done"}' },
    ],
    'raw',
  ).text === '{"result":"甲"}\n{"result":"乙"}\n{"message":"done"}',
);
check(
  'raw 帧数与行数一致',
  (() => {
    const events = Array.from({ length: 15 }, (_, i) => ({ eventName: 'message', body: `{"result":"帧${i}"}` }));
    const lines = concatSse(events, 'raw').text.split('\n');
    return lines.length === 15 && lines[0] === '{"result":"帧0"}' && lines[14] === '{"result":"帧14"}';
  })(),
);
check(
  'raw 保留控制帧',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"甲"}' },
      { eventName: 'message', body: '[DONE]' },
    ],
    'raw',
  ).text === '{"result":"甲"}\n[DONE]',
);
check(
  'raw 空 body 帧保留为空行',
  concatSse(
    [
      { eventName: 'message', body: '{"result":"甲"}' },
      { eventName: 'message', body: '' },
      { eventName: 'message', body: '{"result":"乙"}' },
    ],
    'raw',
  ).text === '{"result":"甲"}\n\n{"result":"乙"}',
);
check('raw 空事件不产生换行', concatSse([], 'raw').text === '');
check(
  'raw 与 text 回退路径互不影响',
  (() => {
    // 纯文本流：raw 视图换行，但 text 视图回退时仍紧贴连接（逐字吐字可读）
    const r = concatSse(plain, 'raw');
    const t = concatSse(plain, 'text');
    return r.text === '你\n好\n呀' && t.text === '你好呀' && t.view === 'raw';
  })(),
);

console.log(`\n结果：${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
