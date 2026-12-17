# 核心包 Review Issues（可提交版）

日期：2026-12-16  
来源：[packages-review-2026-12-16.md](packages-review-2026-12-16.md)  
说明：以下条目可直接拆分为 issue / PR 任务；优先级与状态见来源文档 TODO 表。

---

## PKG-001 [P1] XHR Mock 进入响应链时响应头为空并可能重复捕获

**Labels**: `bug`, `priority: P1`, `package: interceptor-core`, `area: xhr`, `area: capture`

**Location**
- `packages/interceptor-core/src/interceptors/xhrInterceptor.ts:440-444`
- `packages/interceptor-core/src/interceptors/xhrInterceptor.ts:492-516`
- `src/utils/capture/networkCapture.ts:137-205`

**Repro / Evidence**
1. 配置一条 XHR 静态 Mock 规则，并设置 `responseHeaders: 'content-type: application/json\nx-custom: from-mock'`。
2. 页面发起 XHR 命中 Mock，响应拦截器读取 `response.headers`。
3. `response.headers` 为 `{}`，`x-custom` / `content-type` 缺失；开启捕获时可能同时收到 `reportMockToCapture` 与响应链两条 HTTP 捕获，后者 mime 为空。

**Expected**
- XHR Mock 进入响应链时 `response.headers` 包含 Mock 合成头；
- 捕获列表每条请求只出现一次（Mock 事件带 `mock: true`）。

**Fix**
- `applyResponseToXhr` 从 `wrapper.__headers` 读取 Mock 头（无 Mock 时才读 `real.getAllResponseHeaders()`）；
- `captureInterceptor.response` 遇到 `origin?.mock` 直接返回，不重复上报。

**Acceptance**
- 纯逻辑/浏览器用例验证 XHR Mock 响应头在响应链可读，且捕获只发一次。

---

## PKG-002 [P1] XHR 响应头原地修改不生效

**Labels**: `bug`, `priority: P1`, `package: interceptor-core`, `area: xhr`

**Location**: `packages/interceptor-core/src/interceptors/xhrInterceptor.ts:505-516`

**Repro**
```ts
const interceptor = {
  response(res) {
    res.headers['content-type'] = 'application/json; charset=utf-8';
    return res;
  },
};
```
XHR 响应后页面调用 `xhr.getResponseHeader('content-type')` 仍返回旧值。

**Root cause**
`InterceptorManager.runResponseInterceptors` 浅拷贝响应，`processed.headers === response.headers`；当前用引用比较决定是否写入 `wrapper.__headers`，原地修改被漏掉。

**Fix**
- 响应链前记录 headers 快照，或响应链后始终把 `processed.headers` 复制到 `wrapper.__headers`。

**Acceptance**
- 原地修改与返回新 headers 对象两种拦截器在 XHR 路径都能通过 `getResponseHeader` / `getAllResponseHeaders` 读到新值。

---

## PKG-003 [P1] 请求改写丢失 URL 中的用户名/密码

**Labels**: `bug`, `priority: P1`, `package: common-utils`, `package: rule-engine`

**Location**
- `packages/common-utils/src/index.ts:117-132`
- `packages/common-utils/src/index.ts:162-172`
- `packages/rule-engine/src/requestActions.ts:104-113`、`:238-280`

**Repro（已实测）**
```text
input:  https://u:p@example.com/a?x=1
action: query set y=2
output: https://example.com/a?x=1&y=2
```
设置目标 URL `https://u:p@b.test/b` 同样丢失 userinfo。

**Fix**
- `ParsedUrlParts.base` 保留 username/password，或新增字段并在 `requestActions` 拼装时还原。

**Acceptance**
- URL/query 改写保留 userinfo；无 userinfo 的 URL 输出不变；补单测。

---

## PKG-004 [P1] 畸形 lanes 导致规则引擎函数抛异常

**Labels**: `bug`, `priority: P1`, `package: rule-engine`, `area: storage`

**Location**: `packages/rule-engine/src/lanes.ts:28-34`、`:93-105`、`:117-138`

**Repro（已实测）**
```ts
requestSchemesOf({ lanes: {} });       // TypeError: Cannot read properties of undefined (reading 'schemes')
ruleHasActiveScheme({ lanes: {} });    // TypeError
laneSummaryOf({ lanes: {} });          // TypeError
```

**Fix**
- `isCurrentRule` 校验 `lanes.request` / `lanes.response` 为对象；
- 所有读取使用 `?.` 与 `Array.isArray`；
- 畸形规则按旧结构/无效规则忽略。

**Acceptance**
- 缺 `request`/`response`/`lanes` 为 null/string 时相关函数不抛错；`selectParent`、`laneSummaryOf` 有回归用例。

---

## PKG-005 [P1] EventSource Mock 自然结束后未标记关闭

**Labels**: `bug`, `priority: P1`, `package: interceptor-core`, `area: stream`

**Location**: `packages/interceptor-core/src/interceptors/streamInterceptor.ts:130-136`、`:164-170`

**Repro**
1. `keepOpen !== true` 的 EventSource Mock 发送完最后一帧后自然关闭；
2. 调用控制器的 `push('data')` 仍返回 `true` 并派发 `message`；
3. 再调用 `es.close()` 会第二次上报 `sseState: 'closed'`。

**Fix**
- 自然关闭时设置 `state.closed = true`；
- `push()` / `emitEvent()` 同时要求 `readyState === 1`。

**Acceptance**
- 自然关闭后 `push` 返回 `false`、不派发事件；重复 close 不重复上报。

---

## PKG-006 [P1] WebSocket 二进制帧在捕获与 Mock 回帧中丢失

**Labels**: `bug`, `priority: P1`, `package: interceptor-core`, `area: stream`

**Location**
- `packages/interceptor-core/src/utils/encoding.ts:44-55`
- `packages/interceptor-core/src/interceptors/streamInterceptor.ts:287-297`、`:369-378`

**Repro**
- 真实 WebSocket 二进制消息（默认 `binaryType = 'blob'`）触发 `onStreamEvent` 时 `body` 为 `''`、`isBase64` 为 `false`；
- Mock WebSocket 页面 `send(Blob)` 时 `onSend` 收到空串。

**Fix**
- 流拦截器遇到 Blob 异步读取 `arrayBuffer()` 后 `bytesToBase64()` 上报；
- Mock `send` 对 Blob 异步处理后再触发 `onSend`/捕获。

**Acceptance**
- 真实/ Mock WebSocket 收发二进制内容在捕获中 `isBase64: true` 且 body 与原文一致。

---

## PKG-007 [P1] Fetch 重建 Request 克隆失败时静默丢失请求体

**Labels**: `bug`, `priority: P1`, `package: interceptor-core`, `area: fetch`

**Location**: `packages/interceptor-core/src/interceptors/fetchInterceptor.ts:220-246`

**Repro**
- 以带不可克隆 body 的 `Request` 调用 fetch，并命中只改 URL/method/header 的拦截器；
- `rebuildRequest` 的 `catch {}` 吞掉克隆失败，最终发送的请求没有 body。

**Fix**
- 需要重建请求且 body 非空时，克隆失败应抛出明确错误（触发既有错误处理/回滚），不能静默丢弃。

**Acceptance**
- 无 body 请求改写正常；不可克隆 body + 改写不再静默发送空 body。

---

## PKG-008 [P2] readRequestBody 违反「读取失败返回 undefined」契约

**Labels**: `bug`, `priority: P2`, `package: interceptor-core`

**Location**: `packages/interceptor-core/src/utils/requestBody.ts:1-3`、`packages/interceptor-core/src/interceptors/fetchInterceptor.ts:276-287`

**Repro（已实测）**
- 对已使用/已锁定的 Request 调用 `readRequestBody`，Promise reject `TypeError`，而非 README 承诺的 `undefined`。

**Fix**
- `request.clone().body?.getReader()` 包 try/catch，失败返回 `undefined`。

**Acceptance**
- 已消费/锁定的 Request 返回 `undefined`，不抛出；Fetch 继续按 `bodyUnavailable` 处理。

---

## PKG-009 [P2] body remove 不存在的嵌套路径会创建中间对象

**Labels**: `bug`, `priority: P2`, `package: rule-engine`, `area: request-actions`

**Location**: `packages/rule-engine/src/requestActions.ts:179-196`

**Repro（已实测）**
```text
body: {}
actions.body = { mode: 'fields', fields: [{ op: 'remove', path: 'a.b' }] }
result: {"a":{}}
```

**Fix**
- `remove` 时中间层不存在（或为 null/undefined）直接返回，不创建对象、不产出 change；遇到非对象标量维持 `body-path`。

**Acceptance**
- remove 缺失路径后 body 原样；set 行为不变。

---

## PKG-010 [P2] header remove 校验无用 value / sample 校验重复报错

**Labels**: `bug`, `priority: P2`, `package: rule-engine`, `area: request-actions`

**Location**: `packages/rule-engine/src/requestActions.ts:360-367`、`:390-399`

**Repro（已实测）**
```ts
validateRequestActions({
  headers: [{ op: 'remove', name: 'x-a', value: 'bad\nvalue' }],
});
// => [{ code: 'header-value', index: 0 }]
```
remove 不使用 value，校验不应报错。

**Fix**
- value 校验仅对 `op === 'set'` 执行；
- sample 执行结果与静态检查按 code/index 去重。

**Acceptance**
- remove + 非法 value 校验通过；静态与 sample 命中同一问题时只报一次。

---

## PKG-011 [P2] 配置判定与摘要计数口径不一致

**Labels**: `bug`, `priority: P2`, `package: rule-engine`

**Location**: `packages/rule-engine/src/lanes.ts:56-67`、`packages/rule-engine/src/requestActions.ts:403-418`

**Repro（已实测）**
- `{ body: { mode: 'keep' } }`：`hasRequestActions=false`，`requestActionCounts().body=1`；
- `{ querySource: 'target' }` 无 URL：算已配置但不产生动作；
- 空名称 query/header 行计为已配置。

**Fix**
- 统一按有效动作判定：忽略空名称/空路径行，keep 与缺少 URL 的 querySource 不算配置，也不计入摘要。

**Acceptance**
- `isRequestSchemeConfigured` 与 `requestActionCounts` 对上述输入一致；相关既有用例保持通过。

---

## PKG-012 [P2] FILTER_OPS 与求值能力/文档不同步

**Labels**: `bug`, `priority: P2`, `package: rule-engine`, `area: filter`

**Location**: `packages/rule-engine/src/filter.ts:57-70`

**Repro**
- 表达式求值支持 query `starts`/`ends`、body `exists`/`nexists`/`starts`/`ends`，但 `FILTER_OPS` 未列出，UI 下拉无法选择；README 与 `docs/url-query-semantics.md` 声称支持。

**Fix**
- 补齐 `FILTER_OPS` 与文档一致，检查 UI 无回归。

**Acceptance**
- 各字段下拉选项与 `matchesFilter` 支持矩阵一致。

---

## PKG-013 [P2] query 空值 `?debug=` 的 `eq ''` 与 `exists` 语义不一致

**Labels**: `bug`, `priority: P2`, `package: rule-engine`, `area: filter`

**Location**: `packages/rule-engine/src/filter.ts:257-259`、`:314-332`

**Repro（已实测）**
```ts
matchesFilter({ field:'query', key:'debug', op:'exists' }, { url:'https://a.test/?debug=' }); // true
matchesFilter({ field:'query', key:'debug', op:'eq', value:'' }, { url:'https://a.test/?debug=' }); // false
```

**Fix**
- 文本比较只把 `null/undefined` 视为缺失，使 `eq ''` 可命中空字符串；`gt/lt` 保留空串保护。

**Acceptance**
- `?debug=` 的 `exists`/`eq ''`/`neq 'x'` 行为有明确测试；缺失参数语义不变。

---

## PKG-014 [P2] SSE/WS 解析裁剪 payload 空白且两个 SSE 解析器行为不一致

**Labels**: `bug`, `priority: P2`, `package: interceptor-core`, `area: parser`

**Location**: `packages/interceptor-core/src/utils/stream.ts:16-59`、`packages/interceptor-core/src/utils/sseParser.ts:8-21`

**Repro（已实测）**
```text
parseSseEvents('data: hello  \n\n')      -> data: 'hello'    （期望 'hello  '）
parseWsFrames('< hello world  ')        -> 'hello world'    （期望 'hello world  '）
parseSseEvents('hello\n\n')             -> 事件 message/hello
createSseParser(...).push('hello\n\n')  -> 无事件
```

**Fix**
- 按 SSE 规范仅移除冒号后的一个空格，保留其余空白；WS 帧前缀后仅移除一个空格，保留尾部空白；
- 两个 SSE 解析器统一裸行处理，支持 `\r` 换行。

**Acceptance**
- 空白保真与分块边界测试通过；既有 `verify-sse-parser` / 捕获流程保持通过。

---

## PKG-015 [P2] toText(Blob) 返回 `'{}'`

**Labels**: `bug`, `priority: P2`, `package: interceptor-core`

**Location**: `packages/interceptor-core/src/utils/stream.ts:69-79`

**Repro（已实测）**: `toText(new Blob(['abc'])) === '{}'`。

**Fix**
- Blob 无法同步读取时返回空串（与 `encodeBody(Blob)` 一致），并文档说明需异步读取。

**Acceptance**
- `toText(Blob)` 返回 `''`；其他类型行为不变。

---

## PKG-016 [P2] normalizeRule 未补齐请求方案 conditions

**Labels**: `bug`, `priority: P2`, `package: rule-engine`

**Location**: `packages/rule-engine/src/variant.ts:43-56`

**Repro**
- 导入缺少 `conditions` 的请求改写方案后，`normalizeRule` 只保证 `responses` 内的 conditions 为数组，`lanes.request.schemes[].conditions` 仍为 `undefined`。

**Fix**
- 同时遍历 `lanes.request.schemes` 补齐 conditions，保留数组引用与既有语义。

**Acceptance**
- `normalizeRule` 后所有请求方案与响应方案都有 conditions 数组；README 描述同步。

---

## PKG-017 [P2] coveringMockOf 忽略传输层兼容性

**Labels**: `bug`, `priority: P2`, `package: rule-engine`

**Location**: `packages/rule-engine/src/simulate.ts:291-307`

**Repro**
- 同规则中请求改写方案匹配 fetch，静态 Mock 是 WS 形态且条件覆盖该方案；`coveringMockOf` 仍提示被完全覆盖，但该 WS Mock 对 fetch 不生效。

**Fix**
- 增加可选 transport 参数或仅在没有传输层冲突时判定完全覆盖；文档注明判定边界。

**Acceptance**
- WS Mock 不再误报覆盖非 WebSocket 请求方案；同传输层判定保持原行为。

---

## PKG-018 [P2] 请求 method 缺少语法校验

**Labels**: `bug`, `priority: P2`, `package: rule-engine`

**Location**: `packages/rule-engine/src/requestActions.ts:309-315`

**Repro**
- `actions.method = 'BAD METHOD'` 通过 `validateRequestActions`，执行阶段也不抛 `RequestActionError`，到原生 fetch 才失败。

**Fix**
- 增加 HTTP token 校验，新增 `method-invalid` issue code，并同步 `RequestSchemeEditor` 与 i18n 文案。

**Acceptance**
- 非法 method 在保存校验即报错；合法自定义方法（如 `PROPFIND`）仍可用。

---

## PKG-019 [P2] XHR / 流 Mock 兼容性缺口

**Labels**: `bug`, `priority: P2`, `package: interceptor-core`, `area: mock`

**Location**
- `packages/interceptor-core/src/interceptors/xhrInterceptor.ts:397-479`、`:78-99`、`:27`
- `packages/interceptor-core/src/interceptors/streamInterceptor.ts:32-54`、`:261-270`

**Issues**
- XHR 二进制 Mock 未显式 `content-type` 时 ArrayBuffer 默认 `text/plain`（Fetch 为 `application/octet-stream`）；
- `responseType === 'arraybuffer'` + Blob 数据写入字符串 `''`；
- `RESPONSE_ATTRS` 缺 `responseURL`，Mock 回调里 `this.responseURL` 为空；
- Mock ES/WS 实例缺 `CONNECTING/OPEN/CLOSING/CLOSED` 常量；
- `addEventListener` 忽略 `{ once: true }`；
- ES/WS mock `push()` 不限制连接处于 OPEN 状态。

**Fix / Acceptance**
- 统一默认头，修正 arraybuffer 空值，镜像 responseURL，补常量/once/open 状态保护并加回归。

---

## PKG-020 [P2] 文档与实现不一致清单

**Labels**: `docs`, `priority: P2`

**Items**
1. `packages/interceptor-core/README.md:380`、`:388`：XHR「open 与 send 阶段各求值一次」→ 实际只在 `send` 阶段调用 `chain.request`（代码为当前行为，更新文档并删除幂等要求或明确历史说明）。
2. `docs/request-rewrite-implementation.md:46`：引擎读 `executionMode` → 实际 `executionModeOf` 只按内容形态推导，更新为最终实现口径。
3. `packages/rule-engine/README.md:193`：normalizeRule 补齐范围需与实现（补齐后）一致。
4. `README.md:40-42` / `README-zh.md:40-42`：补充空正文需 `bodyMode: replace` 或已配置状态。
5. `packages/rule-engine/src/filter.ts:34-39`：删除「变体条件没有 status」过期注释。

**Acceptance**
- 对应文档行更新，`pnpm compile` / lint 通过。

---

## PKG-021 [P2] 宿主集成问题

**Labels**: `bug`, `priority: P2`, `area: ui`, `area: capture`, `area: rules`

**Items**
1. `RuleFiltersModal.vue` 使用默认 `FILTER_FIELDS`（含 `status`），但 `parentFilters()` 忽略 status → 规则级 status 条件为死选项。改为传入 `VARIANT_FILTER_FIELDS`。
2. `networkCapture.ts` 响应捕获未跳过 `origin.mock` → 与 PKG-001 叠加造成 XHR Mock 重复捕获。加入跳过逻辑。
3. `pageScript.ts` 响应头覆盖大小写敏感 → 统一按小写 key 合并，避免 `Content-Type` 与 `content-type` 并存导致 Fetch 头合并或 XHR 旧值优先。
4. `responsePlan.ts` 对 JS 转换草稿仍用 `VARIANT_FILTER_FIELDS` 校验 → 按执行阶段选择字段白名单。

**Acceptance**
- 规则级筛选弹窗不再提供 status；XHR Mock 只捕获一次；响应头覆盖大小写不敏感且生效。

---

## PKG-022 [P3] 小问题与后续优化

**Labels**: `refactor`, `priority: P3`

- `match.ts` 正则缓存无上限，改为有界缓存或 LRU。
- `matchesFilter` regex 与 `hasInvalidRegex` 的 trim 口径统一。
- `normalizeBody(URLSearchParams)` 保留重复键。
- `simulate` 的 `order` 与 `listParentCandidates().order` 注释/文档统一。
- Fetch 改写响应 `clone()` 保留 url/type/redirected；流式上报使用 `processed.method`。
- `InterceptorManager` 响应条件改用最新 `processed.meta.request`。