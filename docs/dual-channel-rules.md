# 双通道规则：请求修改与响应修改（设计结论）

> 本文是 2026-12-11 产品与设计讨论的定稿结论，描述**要做什么、为什么这么做**。
> 分阶段实施步骤见 [dual-channel-rules-plan.md](dual-channel-rules-plan.md)，测试用例见 [dual-channel-rules-tests.md](dual-channel-rules-tests.md)。
> 现有响应变体机制的背景见 [response-variants.md](response-variants.md)，本文在其之上扩展，不推翻它。

## 1. 问题：req mock 一直没被当成一等公民

现状是"一直在 mock res，req mock 没做"：

- 请求改写字段（`replacementUrl` / `replacementMethod` / `headers` / `requestPayloadText`）确实存在（`pageScript.ts:548-572`），但它们在规则里是一坨**规则级扁平字段**，藏在规则弹窗一个默认收起的折叠块里（`ModifyDataModal.vue:94-145`），不是正经功能。
- 没有"只改请求、返回真实"的开关。想放行真实响应，只能把响应字段全留空，而且全局"非 200 强制改 200"（`pageScript.ts:616-618`）仍会污染真实响应。
- 一条规则无法按条件改写请求——请求改写对所有命中的请求一视同仁，而响应侧早就有变体分流。

## 2. 结论：一条规则 = 两个独立的修改通道

一条规则命中 URL 之后，下面挂**两个互相独立的通道**：

```
DefaultInterfaceObject
  request / matchMethod / pageUrlFilter / filters   ← 规则级匹配条件（什么时候管）
  ┌─ 请求修改通道 ────────────────────────────────┐
  │  requestModifyOn: boolean                     │  通道总开关
  │  requestVariants: RequestVariant[]            │  请求变体列表
  │    conditions / open / 改写内容                │
  └───────────────────────────────────────────────┘
  ┌─ 响应修改通道 ────────────────────────────────┐
  │  responseModifyOn: boolean                    │  通道总开关
  │  responses: ResponseVariant[]                 │  现有响应变体表，每个变体加策略
  │    strategy: 'static' | 'script' | 'script-real'
  └───────────────────────────────────────────────┘
```

两个通道**各自可折叠、各自有总开关、各自带变体列表**。对称性是关键：学会一个就会另一个。

### 2.1 通道的三态语义

每个通道的生效判定一致：

- 总开关关 → 该通道不生效
- 变体列表空，或所有变体都关 → 该通道不生效
- 变体有条件但没匹配到 → 该通道这次不生效

不生效时**透传**：请求通道不生效 = 请求原样发出；响应通道不生效 = 响应原样返回（真实响应，一个字节不碰）。

> 两个通道都不生效 ≈ 这条规则关闭，但规则本身仍 open——语义上等价于"命中了但什么都不改"。

### 2.2 请求变体（新）

把原来规则级的请求改写字段下沉成**变体列表**，每条请求变体：

- `conditions`：`RuleFilter[]`，请求阶段求值（url / method / header / query / body / protocol），**不含 status**
- `open`：单条开关
- 改写内容：`replacementUrl` / `replacementMethod` / `headers` / `requestPayloadText`

这让"同一个接口按条件改出不同请求"成为可能（VIP 改 body、测试环境改 URL），是原字段结构做不到的。

### 2.3 响应变体（扩展现有）

沿用 `ResponseVariant`，只新增一个字段：

- `strategy: 'static' | 'script' | 'script-real'`
  - `static`（静态短路）：响应体是合法数据，声明 `request.mock`，**不发真实请求**，直接物化返回
  - `script`（脚本短路）：响应体是函数体，**不发真实请求**，执行脚本生成数据返回
  - `script-real`（脚本基于真实）：**发真实请求**，脚本读 `originalResponse`，加工后替换

判定默认的规则（零迁移）：
- 能 `JSON.parse` 的 `responseText` → `static`
- 非 JSON 的脚本 → `script-real`（保持现状，脚本一直能读 `originalResponse`）

> `static` 默认短路会改变现有行为：以前配静态 JSON 的规则仍会打一次真实请求再覆盖，现在不打。这是有意为之——静态数据发真实请求没有意义（见 §4）。

## 3. 执行模型

### 3.1 条件求值时机（关键）

- **请求变体按原始请求选**：请求改写只有一次机会，且第一条改写会影响后面的判定，所以它必须基于未被改动的请求求值。
- **响应变体按改后请求选**：链式语义成立——"把 userId 改成测试账号 → 按测试账号返回对应 mock"。改完请求后，用改后的 request 重建 subject 再选响应变体。
- **变体条件都不含 status**（`VARIANT_FILTER_FIELDS` 已摘掉，`filter.ts:28`）：变体在请求阶段选，那时没有状态码。

### 3.2 一次命中的完整流程

```
规则命中（规则级匹配：URL / 方法 / 页面范围 / filters）
  │
  ├─ 请求修改通道生效？
  │    是 → 按原始请求选一条请求变体 → 改写 url/method/头/body
  │    否 → 请求原样
  │
  ├─ 发真实请求？（由响应变体策略决定）
  │    响应通道选中的变体是 static / script → 不发，声明 request.mock 短路
  │    是 script-real，或响应通道不生效 → 发真实请求
  │
  └─ 响应阶段
       响应通道生效且 script-real → 脚本读 originalResponse 加工替换
       响应通道不生效 → 零触碰（含豁免全局非 200 强制改 200）
       短路变体 → mock 已是最终结果，放行
```

### 3.3 组合矩阵

| 请求通道 | 响应通道 | 结果 |
|---|---|---|
| 关 | 关 | 等于规则关闭，请求与响应都原样 |
| 开 | 关 | 改参数 → 真实请求 → 响应零触碰（形态 B） |
| 关 | 开 | 按响应变体：静态/脚本短路，或脚本基于真实加工（形态 A） |
| 开 | 开 | 先改参数，再按响应变体决定短路或加工（链式） |

## 4. 明确不做的两件事

- **不做"发送请求做测试"功能**：曾考虑在请求修改区加测试发送按钮，但它必须绕过自身响应 mock 才能看到真实结果（否则看到的还是假数据），复杂度换来的价值有限，砍掉。
- **不做无意义组合的禁用校验**："改请求 + 静态短路"允许配（参数是白改，但不拦截）。不帮用户做约束判断，保持引擎简单。

唯一保留的强制行为：**规则级 status 条件存在时，所有响应变体强制走真实**。因为 status 在响应阶段判，短路变体永远拿不到真实状态码，不强制就会让 status 条件形同虚设。

## 5. 零迁移与数据兼容

- 老规则没有 `requestVariants` / 两个 `On` 开关 / `strategy` 字段。
- 读时归一化：老规则的请求改写扁平字段包装成一条请求变体；响应变体按 §2.3 规则补 `strategy`。
- 存储层是泛化 diff/patch（`ruleMutations.ts`），新字段自动携带，无需改表结构。
- 复制 / 导入 / 导出 / 备份整条 JSON 序列化，新字段自动跟随；需检查白名单解构处（`ruleCopyPlan.ts:40`）不丢字段。
- 默认语义对齐现状：老规则等价于"响应通道开、请求通道按是否有请求改写字段决定"，行为不变（除了静态默认短路这一处有意变更）。

## 6. 实现落点（2026-12 已落地）

| 层 | 文件 | 关键点 |
|---|---|---|
| 数据模型 | `src/types.ts` | `RequestVariant`；`DefaultInterfaceObject.requestModifyOn / responseModifyOn / requestVariants`；`ResponseVariant.strategy` |
| 归一化 | `src/utils/rules/variant.ts` | `normalizeRule` 补通道开关与请求变体、按内容推断 `strategy`；**幂等、不重建数组**（否则 computed 死循环） |
| 变体选择 | `src/utils/rules/variantPick.ts` | `pickRequestVariant` 与 `pickVariant` 共用条件求值；请求侧无兜底概念 |
| 规则选择 | `src/utils/rules/select.ts` | `affectsRequest` 按通道开关与请求变体判定；`canAffectResponse` 在响应通道关闭时返回 false |
| 引擎 | `src/entrypoints/pageScript.ts` | 请求阶段：选请求变体 → 改写 → 再选响应变体 → `static/script` 声明 `request.mock` 短路；`response()` 开头响应通道关闭即零触碰；短路物化补 `content-type` |
| 面板 UI | `src/components/rules/RuleItem.vue` | 两条通道折叠头 + 总开关；行头 `REQ` / 「响应未改写」徽标 |
| 请求变体 UI | `src/components/rules/RequestVariantList.vue` | 条件内联编辑 + URL / 方法 / 请求头 / 请求体改写 |
| 策略标签 | `src/components/rules/VariantList.vue` | 行头可点标签；脚本可互切短路 / 基于真实；流 / 二进制锁定 |
| 弹窗 | `src/components/modals/ModifyDataModal.vue` + `App.vue` | 单变体双向同步、多变体锁定并提示 |
| 测试 | `mock/verify-dual-channel.mjs` | 34 项：归一化 / UI 落库 / 短路不请求 / 链式 |

### 6.1 与原设计的偏差

- **改请求 + 短路响应不禁用，也不再加提示**：流程本身已经表达（两个通道都开、响应体是静态就自然走进短路分支），单独提醒属噪音。
- **静态变体不提供「走真实」选项**：静态数据发真实请求再整个覆盖没有意义，策略标签对静态只展示不可点；需要「发真实再加工」请改用脚本。
- **弹窗不再拥有多变体规则的请求改写**：真相在侧栏变体表，弹窗只对单变体同步，避免两处写同一字段互相覆盖。

### 6.2 已知取舍

- 短路物化的 `Response.type` 是 `default`（引擎构造），不再是网络层的 `basic` / `opaque`；`no-cors` 请求命中静态变体后返回可读 mock 而不是 opaque 空响应。这是短路的必然结果，已写入用例断言。
- 响应体为空 = 放行真实响应（不写 `strategy`），与改造前一致；「明确返回空正文」仍用 `bodyMode: 'replace'` 表达。
