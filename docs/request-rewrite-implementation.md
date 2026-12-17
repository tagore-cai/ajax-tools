# 请求改写 · 实现计划

状态：执行中  
日期：2026-12-12  
依据：[request-rewrite-prd.md](request-rewrite-prd.md) v1.1（已确认 + 已采纳口径）

本文回答“怎么落地、按什么顺序、怎么证明做完了”。需求口径以 PRD 为准，本文不重复论证。

## 1. 范围

| 做 | 不做 |
| --- | --- |
| 新数据模型、三阶段执行引擎、失败回滚 | 旧规则迁移、兼容执行、迁移复核页 |
| 侧栏两分区、请求改写方案编辑器、统一响应编辑器 | 单次重放、取消/阻止请求 |
| 从 U-Network 创建请求改写、多父规则候选预检、样本试算 | 重做 DNR 编辑器 |
| 旧结构数据按“没有规则”处理 + 首次提示 | 修改静态原型（已与 PRD 对齐，以 PRD 为准） |

## 2. 数据模型

```text
父规则 DefaultInterfaceObject
├─ 匹配范围（沿用现有字段）
│   matchMethod / matchType / request / pageUrlFilter / filters / filterMode
│   父规则条件只允许请求侧字段，status 行读取时丢弃
├─ lanes                      ← 新模型标记；没有 lanes 的规则视为旧结构，按“没有规则”处理
│   ├─ request  { enabled, schemes[] }
│   └─ response { enabled }   ← 响应方案数组沿用历史字段名 responses，开关放在 lanes.response
└─ responses[]                ← 响应方案（类型仍叫 ResponseVariant）
```

请求改写方案 `RequestScheme`：

```text
{ id, enabled, name?, conditions[], conditionMode?, actions }
actions:
  url?          目标协议、主机与路径，不含 query
  querySource?  'original' | 'target'      目标 URL 自带 query 时的选择
  queryBase?    Array<[name, value]>       querySource = target 时的基础键值对
  method?
  query?        [{ op: 'set' | 'remove', name, value? }]
  headers?      [{ op: 'set' | 'remove', name, value? }]
  body?         { mode: 'keep' | 'fields' | 'replace' | 'raw', fields?, text? }
  script?       { url?, method?, headers?, body? }   进阶脚本模式，启用后替代结构化动作
```

响应方案新增 `executionMode: 'mock' | 'transform'`，由编辑器按内容形态写入（JavaScript = transform，其余 = mock）；该字段是展示/导出用的派生字段，运行期由 `executionModeOf` 按内容形态（`language`、`binaryKey`、`streamKind`）重新判定，不信任外部写入的 `executionMode`。

方案是否“已配置”决定它参不参与匹配：

- 响应方案：正文、二进制、状态码、响应头任一有值，或 `bodyMode === 'replace'`（明确空响应）才算已配置；全空的新行是占位，不参与匹配。
- 请求方案：`actions` 任一字段有值才算已配置。
- 父规则：没有任何“已配置且启用”的方案，或两个分区都关闭，视同空规则，不参与选择。

旧字段处理：

- 请求侧规则级扁平字段（`replacementUrl` / `replacementMethod` / `headers` / `requestPayloadText`）从类型中移除，能力迁到方案的高级脚本模式。
- 响应侧规则级扁平字段本期保留为空占位，新引擎与新 UI 都不读写，后续单独清理。

## 3. 执行引擎

位置：`src/utils/rules/`（纯函数，可在 Node 里测）+ `src/entrypoints/pageScript.ts`（装配）。

```text
请求阶段
  1. 原始请求快照 subject（url / method / headers / body / query / protocol）
  2. selectParent：分组从上到下、组内从上到下，第一条“启用 + 页面范围 + URL + method + 请求条件 + 非空”的父规则
  3. pickRequestScheme：请求分区里第一个启用、已配置、条件命中的方案（只选不执行）
  4. pickStaticMock：响应分区里第一个启用、已配置、executionMode = mock、条件命中的方案
  5. Mock 命中 → request.mock 短路（不发网络），请求改写不执行，上报捕获
  6. 否则应用请求方案；任一步异常 → 回滚到本次输入快照，按原请求继续
  7. 把 { 父规则, 请求方案, subject } 存进 request.meta，响应阶段沿用

响应阶段
  1. mock 短路的请求直接返回
  2. pickTransform：响应分区里第一个启用、已配置、executionMode = transform、
     请求条件 + 真实 status 条件都命中的方案
  3. 命中 → 改 status / 响应头 / 响应体（JS 读 originalResponse）；异常 → 原响应透传
  4. 未命中 → 原响应透传；“非 200 改写”只在转换方案命中时生效
```

删除的旧路径：URL 精确度加权、status 延迟判定、响应阶段重选规则、兜底变体生成与“兜底钉到最后”。

新增/改动的文件：

| 文件 | 作用 |
| --- | --- |
| `src/types.ts` | `RequestScheme`、`RequestActions`、`RuleLanes`、`executionMode` |
| `utils/rules/lanes.ts` | 分区读写、是否已配置、是否空规则、旧结构过滤 |
| `utils/rules/requestActions.ts` | 结构化动作的试算与校验（编辑器和引擎共用） |
| `utils/rules/select.ts` | 重写为父规则选择 + 三个执行点的 first-match |
| `utils/rules/variant.ts` | 去掉兜底逻辑；`executionMode` 推导 |
| `utils/rules/simulate.ts` | 候选父规则预检与样本推演（编辑器、侧栏共用） |
| `entrypoints/pageScript.ts` | 三阶段装配、回滚、失败上报、Mock 上报捕获 |
| `lib/ajaxInterceptor/interceptors/xhrInterceptor.ts` | 请求头改为整体采用拦截结果，支持移除 |
| `entrypoints/content.ts` / `background.ts` | 失败记录回传面板；读取时过滤旧结构规则并记一次性提示 |

失败呈现：页面把失败（阶段、规则 key、方案 id、原因、已回退/已跳过）发给 content script，写入 `ajaxToolsRuleFailures`；主面板规则行显示“执行失败”与原因，规则被编辑后清除；U-Network 捕获记录显示对应事件。

## 4. 界面

| 位置 | 改动 |
| --- | --- |
| 规则行（`RuleItem.vue`） | 行头两个摘要 chip：“请求改写 · N 个方案 · 已启用/已停用”“响应处理 · Mock a · JS b · 已启用/已停用”，规则停用有文字；展开后是“请求改写”“响应处理”两个分区，各带开关 |
| 请求方案列表（新 `RequestSchemeList.vue`） | 名称、条件、一行动作摘要、开关、编辑、复制、上移下移、删除；被同规则静态 Mock 完全覆盖时给出文字提示 |
| 请求方案编辑器（新 `RequestSchemeModal.vue`） | 单页：常驻目标规则与执行分支（仅从捕获创建时）、匹配范围（追加时只读）、折叠的条件/URL/Query/Header/Body/脚本、折叠的样本试算；校验提示在解决前保持可见并定位字段 |
| 响应方案列表（`VariantList.vue`） | 去掉兜底语义；每行标“静态 Mock / JS 转换”；条件字段按阶段区分（JS 才有 status）；全空行显示“未配置” |
| 响应方案编辑器（`VariantEditorModal.vue`） | 统一入口：内容形态决定执行方式并常驻显示；静态 Mock 对非 GET/HEAD 提示副作用；JS 可选“只改状态码与响应头” |
| 规则设置弹窗（`ModifyDataModal.vue`） | 只保留匹配范围，移除请求头覆写与请求改写（已迁到方案） |
| U-Network 请求详情（`RequestDrawer.vue`） | “添加规则”菜单：请求改写 / 响应；列表加号进入响应流程 |
| 捕获添加响应（`CapturedAddModal.vue` 及其计划函数） | 去掉兜底冲突类提示；新建规则不自动补兜底；按新模型预检 |

## 5. 旧结构处理

- 读取：`normalizeAjaxDataList` 之后过滤掉没有 `lanes` 的规则；首次发现时写入 `ajaxToolsLegacyNotice`，主面板提示一次“旧版规则不再支持（已忽略 N 条）”。
- 页面引擎：`getFlatRules()` 同样过滤，避免页面侧拿到未过滤的数据。
- 导入：导入数据里的旧结构规则同样被忽略，结果里给出忽略数量。

## 6. 实现顺序

1. 文档：PRD 对齐、计划、用例。
2. 模型与纯逻辑：类型、`lanes`、`requestActions`、`select`、`variant`、`simulate`。
3. 引擎：`pageScript` 三阶段、XHR 请求头移除、Mock 上报、失败上报。
4. 纯逻辑用例 `mock/verify-request-rewrite.mjs`，跑通。
5. 侧栏：规则行两分区、请求方案列表与编辑器、响应方案列表与编辑器、规则设置弹窗瘦身。
6. 捕获创建：U-Network 菜单、请求改写编辑器接入样本与预检、响应添加流程适配。
7. 存量套件的夹具改到新模型；逐套修复。
8. 新增浏览器端用例：引擎行为 `verify-request-rewrite-e2e.mjs`、界面 `verify-request-rewrite-ui.mjs`。
9. 全量回归、文档与 CHANGELOG、提交。

## 7. 验证

- `pnpm compile`、`pnpm lint`、`pnpm build` 通过。
- `pnpm test:all` 全绿（含新增套件，已登记到 `mock/run-all.mjs`）。
- 用例清单见 [request-rewrite-test-cases.md](request-rewrite-test-cases.md)。

## 8. 取舍记录

- 响应方案数组沿用 `responses` 字段名：约 35 处源码引用和 20 多个测试套件直接读写它，改名收益低、回归风险高；概念上它就是“响应区方案”，PRD 允许研发命名与用户术语不同。
- 响应侧规则级扁平字段本期保留为空占位：不影响行为，清理放到单独一次改动，避免和本次行为变化混在一起。
- 静态 Mock 短路复用拦截库已有的 `text` 类型 mock：fetch 与 XHR 两条链路都已支持，不新开 mock 通路。

## 9. 最终实现补充（2026-12-12）

实现与联调阶段又收敛了几处口径，均已在回归里锁定：

- **执行阶段只由内容形态决定**：`executionModeOf` 不再读取数据里的 `executionMode`；外部 JSON 把它写反也不会让同一段 JSON 变成“发网络 / 不发网络”两种行为。`language = 'binary'` 现在也归为二进制形态（编辑器据此显示上传区）。
- **请求动作边界**：URL 带 hash 时 query 拼在 hash 之前；GET / HEAD 对空字符串请求体同样移除并清理大小写不同的 `Content-Type` / `Content-Length`；JSON 字段路径拒绝 `__proto__` / `constructor` / `prototype`；`FormData` / `URLSearchParams` / 未捕获或不可读的请求体不再被当作空 JSON 对象改写；脚本模式在可变正文的副本上执行，失败回滚不会留下半改的 FormData；脚本把方法改成 GET / HEAD 后统一走同一套请求体清理。
- **Mock 的网络语义**：合成响应按同源 `basic`、跨域 `cors`、`no-cors` `opaque` 呈现；Mock 响应正文读取接入 `AbortSignal`，中止后得到 `AbortError`（浏览器的自定义流只会给 `TypeError: Failed to fetch`，因此在响应代理层补齐）。
- **脚本预编译与 CSP**：扩展页 CSP 禁止 `eval` 时，响应编辑器无法用 `new Function` 预检脚本；这只说明环境不允许预编译，不说明脚本有语法错误，因此放行保存，由页面运行时失败上报兜底。页面侧引擎仍使用 `new Function`，站点自身 CSP 禁止 eval 时 JS 转换会按失败策略回滚并上报（已知限制）。
- **捕获创建**：候选父规则使用完整活动规则集（不只看目标分组），追加已有规则时 method / URL 只读展示、目标分组固定；捕获详情的“响应”沿用捕获响应创建流程（与列表批量添加同一个弹窗，含目标规则与冲突预检），侧栏加号进入规则内响应方案编辑器——两者都不要求用户先选 Mock / 转换模式。
- **请求方案行操作**：复制 / 删除 / 上下移 / 行内更新的事件参数在组件链路上补齐（此前 `item` 被当成 `id`，操作静默失效）。
