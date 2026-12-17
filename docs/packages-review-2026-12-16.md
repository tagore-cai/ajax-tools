# 工作区核心包 Review 与修复 TODO

日期：2026-12-16  
范围：`packages/common-utils`、`packages/interceptor-core`、`packages/rule-engine`，以及包 README 与相关设计文档

## 审查基线

- 阅读：三个包的 `README.md`、根 `README.md` / `README-zh.md`、`docs/url-query-semantics.md`、`docs/request-rewrite-review.md`、`docs/request-rewrite-implementation.md`、`docs/headers-semantics.md`
- 验证：
  - `pnpm compile:packages` 通过
  - `pnpm exec eslint packages` 通过
  - `node --import ./mock/ts-loader.mjs mock/verify-common-utils.mjs`：11 项通过
  - `node --import ./mock/ts-loader.mjs mock/verify-filters.mjs`：通过
  - `node --import ./mock/ts-loader.mjs mock/verify-request-rewrite.mjs`：43 项通过
  - `node --import ./mock/ts-loader.mjs mock/verify-package-api.mjs`：5 项通过
- 以下问题主要来自源码审查与边界探查，现有用例未覆盖；标注「已实测」的已在 Node 探针复现。

## 问题总览与 TODO

状态说明：`[ ]` 待修复，`[~]` 进行中，`[x]` 已完成。

| ID | 优先级 | 包 / 模块 | 问题摘要 | 状态 |
| --- | --- | --- | --- | --- |
| PKG-001 | P1 | interceptor-core / XHR | XHR Mock 进入响应链时响应头为空，且可能造成重复捕获 | [x] |
| PKG-002 | P1 | interceptor-core / XHR | 响应头原地修改不生效（引用比较） | [x] |
| PKG-003 | P1 | common-utils + rule-engine | 请求改写丢失 URL userinfo（用户名/密码） | [x] |
| PKG-004 | P1 | rule-engine / lanes | 畸形 `lanes` 导致选择与摘要函数抛异常 | [x] |
| PKG-005 | P1 | interceptor-core / stream | EventSource Mock 自然关闭后状态未清理，仍可 push / 重复 close | [x] |
| PKG-006 | P1 | interceptor-core / stream | WebSocket 二进制帧捕获与 Mock 回帧丢失 | [x] |
| PKG-007 | P1 | interceptor-core / fetch | Fetch 重建 Request 克隆失败时静默丢失请求体 | [x] |
| PKG-008 | P2 | interceptor-core / fetch | `readRequestBody` clone 异常 reject，违反返回 undefined 契约 | [x] |
| PKG-009 | P2 | rule-engine / requestActions | `remove` 不存在的嵌套 body 字段会创建中间对象 | [x] |
| PKG-010 | P2 | rule-engine / requestActions | header remove 校验未被使用的 value；sample 校验可能重复报错 | [x] |
| PKG-011 | P2 | rule-engine / lanes + requestActions | 「已配置」与摘要计数口径不一致 | [x] |
| PKG-012 | P2 | rule-engine / filter | `FILTER_OPS` 缺少求值已支持的 query starts/ends 等操作 | [x] |
| PKG-013 | P2 | rule-engine / filter | query `?debug=` 的 `eq ''` 与 `exists` 语义不一致 | [x] |
| PKG-014 | P2 | interceptor-core / utils | SSE/WS 解析器裁剪 payload 空白，且两个 SSE 解析器裸行策略不一致 | [x] |
| PKG-015 | P2 | interceptor-core / utils | `toText(Blob)` 返回 `'{}'` | [x] |
| PKG-016 | P2 | rule-engine / variant | `normalizeRule` 未补齐请求方案的 `conditions` | [x] |
| PKG-017 | P2 | rule-engine / simulate | `coveringMockOf` 忽略传输层兼容性 | [x] |
| PKG-018 | P2 | rule-engine / requestActions | 请求 method 缺少语法校验 | [x] |
| PKG-019 | P2 | interceptor-core / XHR + stream | Mock 兼容性缺口（默认 content-type、responseURL、实例常量、事件类型等） | [x] |
| PKG-020 | P2 | 文档 / README | XHR 拦截链阶段、executionMode 等文档与代码不一致 | [x] |
| PKG-021 | P2 | 宿主集成 | 规则级 status 筛选无效；响应头覆盖大小写合并问题；捕获重复 | [x] |
| PKG-022 | P3 | 多个包 | 正则缓存无上限、正则 trim 不一致、URLSearchParams 重复键、order 语义注释等小问题 | [x] |
| PKG-023 | P2 | 跨包公共工具 | 不同拦截器 / 规则引擎 / 捕获 / 页面脚本重复实现 header、Mock 默认值、Blob 编码、SSE 行解码等 | [x] |

## 详细发现

### PKG-001 XHR Mock 响应链响应头丢失
- 位置：`packages/interceptor-core/src/interceptors/xhrInterceptor.ts:440-444`、`:492-516`
- 现象：`serveMockXhr` 把合成头放在 `wrapper.__headers`，但 `applyResponseToXhr` 从 `real.getAllResponseHeaders()` 读取；Mock 没有真实 `send()`，结果为 `{}`。
- 影响：响应拦截器看不到 Mock 响应头；宿主捕获可能拿到空 MIME；扩展侧 `reportMockToCapture` 与响应链捕获可能重复。
- 修复方向：`applyResponseToXhr` 使用 `wrapper.__headers` 作为 Mock 响应头；捕获拦截器跳过 `originRequest.mock`。

### PKG-002 XHR 响应头原地修改不生效
- 位置：`packages/interceptor-core/src/interceptors/xhrInterceptor.ts:505-516`
- 现象：判断 `processed.headers !== response.headers` 是引用比较；`InterceptorManager` 浅拷贝响应，原地修改 headers 时引用不变。
- 影响：README 示例的 `response.headers['content-type'] = ...` 在 XHR 路径无效。
- 修复方向：保存修改前后快照比较，或响应链结束后始终把 `processed.headers` 同步到 `wrapper.__headers`。

### PKG-003 请求改写丢失 URL userinfo
- 位置：`packages/common-utils/src/index.ts:117-132`、`:162-172`；`packages/rule-engine/src/requestActions.ts:104-113`、`:238-280`
- 现象：`ParsedUrlParts.base = origin + pathname`，`origin` 不含用户名密码；发生 URL/query 改写后 userinfo 丢失。已实测。
- 修复方向：`baseOf` 保留 username/password（或提供独立字段并在拼接时还原）。

### PKG-004 畸形 lanes 抛异常
- 位置：`packages/rule-engine/src/lanes.ts:28-34`、`:93-105`、`:117-138`
- 现象：`isCurrentRule` 只判断 `!!rule.lanes`；`rule?.lanes?.request.schemes` 在缺少 `request` 时抛错；`lanes.request.enabled` 同理。已实测 `{ lanes: {} }`。
- 修复方向：`isCurrentRule` 校验两侧结构，读取全部使用可选链并校验数组。

### PKG-005 EventSource Mock 自然关闭状态未清理
- 位置：`packages/interceptor-core/src/interceptors/streamInterceptor.ts:130-136`、`:164-170`
- 现象：自然关闭只 `setState(2)` 并上报 closed，未设置 `state.closed = true`；之后 `push()` 仍可派发事件，再 `close()` 会重复上报 closed。
- 修复方向：自然关闭设置 `state.closed = true`；`push` 同时要求 `readyState === 1`。

### PKG-006 WebSocket 二进制帧丢失
- 位置：`packages/interceptor-core/src/utils/encoding.ts:44-55`；`packages/interceptor-core/src/interceptors/streamInterceptor.ts:287-297`、`:369-378`
- 现象：浏览器 WebSocket 默认 `binaryType = 'blob'`，`encodeBody(Blob)` 同步返回空 body；捕获与 `onSend` 得到空内容。
- 修复方向：流拦截器对 Blob 走异步 `arrayBuffer()` 后 base64 上报；Mock 发送 Blob 也异步转换。

### PKG-007 Fetch 重建 Request 静默丢请求体
- 位置：`packages/interceptor-core/src/interceptors/fetchInterceptor.ts:220-246`
- 现象：`source.clone().arrayBuffer()` 失败后 `catch {}` 静默继续，URL/method/header 改写时可能发送无 body 请求。
- 修复方向：克隆失败时显式失败（或明确回滚），不得静默发送丢失正文的请求。

### PKG-008 readRequestBody 契约违例
- 位置：`packages/interceptor-core/src/utils/requestBody.ts:1-3`；`packages/interceptor-core/src/interceptors/fetchInterceptor.ts:276-287`
- 现象：`request.clone()` 抛错时 Promise reject，违反「读取失败返回 undefined」；Fetch 拦截器未 catch，可能在进入规则链前失败。
- 修复方向：clone/getReader 包 try/catch 返回 `undefined`。

### PKG-009 body remove 创建中间对象
- 位置：`packages/rule-engine/src/requestActions.ts:179-196`
- 现象：对 `{}` 执行 `{ op: 'remove', path: 'a.b' }` 得到 `{"a":{}}`。已实测。
- 修复方向：`remove` 路径中间层不存在时直接返回，不创建节点、不记录 change。

### PKG-010 header remove 校验 value / 重复校验
- 位置：`packages/rule-engine/src/requestActions.ts:360-367`、`:390-399`
- 现象：`op: 'remove'` 仍校验 value 中的换行等字符并报 `header-value`；sample 执行异常可能与静态问题重复。
- 修复方向：仅 `set` 校验 value；sample 结果去重。

### PKG-011 配置/计数口径不一致
- 位置：`packages/rule-engine/src/lanes.ts:56-67`；`packages/rule-engine/src/requestActions.ts:403-418`
- 现象：keep body 不计配置但 counts 计 1；`querySource: 'target'` 无 URL 算已配置但执行无操作；空名称行计配置。已实测。
- 修复方向：统一以实际有效动作判定，忽略空行、keep、缺少 URL 的 querySource。

### PKG-012 FILTER_OPS 与求值/文档不同步
- 位置：`packages/rule-engine/src/filter.ts:57-70`
- 现象：query 求值支持 starts/ends 但 UI 不提供；body 求值支持 exists/nexists/starts/ends 但 UI 不提供。
- 修复方向：同步 `FILTER_OPS`、文档和 UI 白名单。

### PKG-013 query 空值 eq 语义
- 位置：`packages/rule-engine/src/filter.ts:257-259`、`:314-332`
- 现象：`?debug=` `exists=true`、`eq ''=false`。已实测。
- 修复方向：文本比较只把 null/undefined 视为缺失，保留有序比较的空串保护，并补文档/测试。

### PKG-014 SSE/WS 解析裁剪与漂移
- 位置：`packages/interceptor-core/src/utils/stream.ts:16-59`；`packages/interceptor-core/src/utils/sseParser.ts:8-21`
- 现象：`parseSseEvents` / `parseWsFrames` 裁剪 payload 尾随/多余前导空白；`parseSseEvents` 支持裸行 data 而 `createSseParser` 忽略。已实测。
- 修复方向：按协议保留 payload 空白（仅移除冒号后一个空格），统一两个 SSE 解析器裸行策略。

### PKG-015 toText(Blob) 返回 `'{}'`
- 位置：`packages/interceptor-core/src/utils/stream.ts:69-79`
- 现象：Blob 走 JSON.stringify 返回 `'{}'`。
- 修复方向：明确返回空串（与 encodeBody(Blob) 一致）或文档化并避免调用方误用。

### PKG-016 normalizeRule 请求方案条件
- 位置：`packages/rule-engine/src/variant.ts:43-56`
- 现象：只补齐 `responses` 的 conditions，未处理 `lanes.request.schemes`。
- 修复方向：同步补齐请求方案的 conditions 数组。

### PKG-017 coveringMockOf 传输层
- 位置：`packages/rule-engine/src/simulate.ts:291-307`
- 现象：未考虑 `mockCompatibleWithTransport`，WS Mock 可能误判为覆盖 fetch 请求方案。
- 修复方向：增加可选 transport 参数或调整说明与调用方传参；无法判定时不报完全覆盖。

### PKG-018 method 语法校验
- 位置：`packages/rule-engine/src/requestActions.ts:309-315`
- 现象：非法 method 不在校验/动作层报错，直到原生 fetch 构造才失败，绕过回滚与失败上报。
- 修复方向：增加 token 校验并纳入 `validateRequestActions`（同步 UI 错误文案）。

### PKG-019 Mock 兼容性缺口
- 位置：`packages/interceptor-core/src/interceptors/xhrInterceptor.ts:397-479`、`:78-99`、`:27`；`packages/interceptor-core/src/interceptors/streamInterceptor.ts:32-54`、`:261-270`
- 现象：XHR 二进制 Mock 未显式 content-type 时 ArrayBuffer 落为 text/plain；Blob + arraybuffer 写 `''`；`responseURL` 未镜像；合成事件非 ProgressEvent；Mock ES/WS 实例缺 OPEN/CLOSED 等常量；`addEventListener` 忽略 `{ once }`；push 未限制 open 状态。
- 修复方向：逐项补齐；默认头与 Fetch 对齐，事件/常量按最小兼容层补全。

### PKG-020 文档与代码不一致
- `packages/interceptor-core/README.md:380`、`:388` 声称 XHR 在 open 和 send 各求值一次，实际仅 send 阶段调用 `chain.request`。
- `docs/request-rewrite-implementation.md:46` 声称引擎只读 `executionMode`，实际 `executionModeOf` 只按内容形态推导。
- `packages/rule-engine/README.md:193` 的 normalizeRule 描述覆盖范围过宽。
- 根 README 的「空正文返回空响应」需要说明 `bodyMode: replace` / 已配置条件。
- `filter.ts:34-39` 注释称变体条件无 status，已过期。

### PKG-021 宿主集成问题
- `src/views/main/modals/RuleFiltersModal.vue` 使用默认 `FILTER_FIELDS`（含 status），但 `parentFilters()` 过滤 status，规则级 status 条件永远不生效。
- `src/utils/capture/networkCapture.ts` 的 `captureInterceptor.response` 未跳过 `origin?.mock`，XHR Mock 响应链会产生重复捕获（与 PKG-001 叠加）。
- `src/entrypoints/pageScript.ts` 的响应头覆盖使用大小写敏感对象展开，`Content-Type` 与 `content-type` 会并存导致覆盖失效或 Fetch 头合并异常。
- `src/utils/rules/responsePlan.ts` / `capturedAddPlan.ts` 对 JS 转换草稿也使用 `VARIANT_FILTER_FIELDS` 校验，status 条件被拒。

### PKG-022 其他小问题
- `packages/rule-engine/src/match.ts:18-29` 正则缓存无上限。（已修：超过上限清空）
- `packages/rule-engine/src/match.ts:65-78` 与 `filter.ts:310-330`：校验 trim 正则源、运行时不 trim。（已修：运行时同样 trim）
- `packages/rule-engine/src/filter.ts:150-163`：`normalizeBody(URLSearchParams)` 丢失重复键。（已修）
- `packages/rule-engine/src/simulate.ts:120-135`：`listParentCandidates().order` 与 `simulate().order` 语义不同，类型注释写「全局顺序号」易误导。（已修：明确为命中候选顺序）
- `packages/interceptor-core/src/interceptors/fetchInterceptor.ts:101-113`、`:399-407`：改写响应 clone 后丢失外层 Proxy 的 url/type/redirected 覆盖。（已修）
- `packages/interceptor-core/src/interceptors/fetchInterceptor.ts:347-353`：流式响应上报的 method 使用原始 method。（已修）
- `packages/interceptor-core/src/interceptors/interceptorManager.ts:68-80`：响应条件使用初始请求快照。（已修：每个拦截器求值条件前读取最新 `processed.meta.request`）
- XHR Mock 合成事件仍是基础 `Event`，未提供 `ProgressEvent` 的 `loaded` / `total`；事件回调 `this` / `event.target` 为真实 XHR 实例而非 wrapper。（已修：统一事件派发层 `utils/eventTarget.ts`，Mock 与真实 XHR 事件转发均以 wrapper 为 `this` / `target`，生命周期事件使用 `ProgressEvent`）

### PKG-023 跨包重复处理收敛到公共 utils
- `packages/common-utils/src/headers.ts`：新增 `headerValue`、`hasHeader`、`normalizeHeaders`、`setHeader`、`removeHeader`、`mergeHeaders`、`parseHeaderLines`、`isValidHeaderName`。
  - `interceptor-core` 的 `formatHeaders` / `headerValue`、`rule-engine` 的 `headerOf` / 请求头改写 / 方法校验、`pageScript` 的 header 归一化/解析/覆盖、捕获模块的 content-type 读取统一复用。
- `packages/interceptor-core/src/utils/mock.ts`：新增 `NO_BODY_STATUS_CODES`、`isNoBodyResponse`、`mockContentType`、`buildMockHeaders`，Fetch 与 XHR 拦截器共用同一套 Mock 默认头与无正文判定。
- `packages/interceptor-core/src/utils/encoding.ts`：新增 `encodeBodyAsync`，统一 Blob 异步编码；stream 拦截器、pageScript Mock 上报、捕获拦截器、background Blob 读取共用。
- `packages/interceptor-core/src/utils/sseParser.ts`：抽取共享 SSE 行状态机 `createSseLineDecoder`，`parseSseEvents` 与 `createSseParser` 共用字段/空白/裸行语义。
- `streamInterceptor`：抽取 `copyConstants` / `installWrappedConstructor`，统一 EventSource / WebSocket 包装构造器与 Mock 实例的常量装配。
- `packages/interceptor-core/src/utils/eventTarget.ts`：新增轻量 EventTarget 派发层（`once` / `handleEvent` / target 绑定 / `on*` 处理器），Mock EventSource/WebSocket 与 XHR wrapper 共用。
- 宿主侧：抽取 `src/utils/rules/stableValue.ts` 与 `requestSchemeTrial.bodyTextOf`，消除 `responsePlan`/`ruleCopyPlan` 与 `RequestSchemeEditor` 的重复实现。
- 传输层专属逻辑保留原处：Fetch 的中止流代理与 opaque 语义、XHR 生命周期镜像、EventSource/WebSocket 帧协议与 Mock 连接控制各自不同。

## 修复验证

- `pnpm compile` 通过
- 新增 `mock/verify-package-regressions.mjs`（15 项，含 header/Mock 共享规则/`encodeBodyAsync`/响应链最新请求条件）加入 `pnpm test:packages` 与 `mock/run-all.mjs`
- `request-rewrite-e2e` 补充 XHR Mock 事件断言：`ProgressEvent`、`loaded/total/lengthComputable`、`this === xhr`、`event.target === xhr`
- `pnpm exec eslint` 对本次改动文件通过
- 纯逻辑全量：`node mock/run-all.mjs --pure` 16 个套件全部通过
- 浏览器回归：
  - `xhr-request` 9 项通过
  - `request-rewrite-e2e` 通过
  - `sse` 27 项、`streams-page` 9 项通过
  - `e2e` 142 项通过
- 备注：`pnpm lint` 在未改动的 `src/entrypoints/background.ts`、`src/utils/messageReply.ts`、`src/utils/storage/*`、`src/views/unetwork/lib/ruleBuilder.ts` 存在既有 prettier/local 规则报错；本次未改动这些文件。