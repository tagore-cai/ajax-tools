# 双通道规则测试用例

> 对应设计 [dual-channel-rules.md](dual-channel-rules.md) 与计划 [dual-channel-rules-plan.md](dual-channel-rules-plan.md)。
> 自动化脚本：`mock/verify-dual-channel.mjs`（阶段 5 实现）。术语：请求通道 / 响应通道 / 请求变体 / 响应变体 / 三档策略（static / script / script-real）。

## A. 通道开关与透传

| 编号 | 场景 | 输入 | 预期 |
|---|---|---|---|
| A1 | 两通道都关 | 规则 open，requestModifyOn=false，responseModifyOn=false | 真实请求发出，真实响应原样返回；非 200 不被强制改 200 |
| A2 | 只开请求通道 | 请求变体改 body 的 page=2，响应通道关 | 发出的请求 body 带 page=2；响应零触碰（body/status/headers 与服务端一致） |
| A3 | 只开响应通道 | 请求通道关，响应变体 static | 不发真实请求；返回 mock 数据 |
| A4 | 两通道都开 | 请求变体改 userId，响应变体 script-real | 真实请求带新 userId；脚本读到的是改后请求的真实响应并加工 |
| A5 | 通道开但变体列表空 | requestModifyOn=true，requestVariants=[] | 请求原样发出（等价于通道不生效） |
| A6 | 通道开但变体全关 | 所有变体 open=false | 对应侧透传；行头徽标显示"不修改"/"走真实" |

## B. 请求变体

| 编号 | 场景 | 输入 | 预期 |
|---|---|---|---|
| B1 | 请求变体条件分流 | 两个请求变体：query.role=vip 改 body、user 改 url | vip 请求体被改；user 请求 URL 被改；互不串 |
| B2 | 请求变体没匹配 | 变体条件 query.debug=1，请求无此参数 | 请求原样发出 |
| B3 | 请求变体按原始请求选 | 变体1 改 method POST→GET，变体2 条件 method=POST | 变体2 命中（基于改前的 POST），证明选变体用原始请求 |
| B4 | 请求头改写 | 变体 headers=`{"X-Token":"abc"}` | 真实请求带 X-Token: abc |
| B5 | query 改写 | GET 请求的 requestPayloadText 返回新 URL | 请求 URL 按函数返回值替换 |

## C. 响应变体三档策略

| 编号 | 场景 | 输入 | 预期 |
|---|---|---|---|
| C1 | static 短路 | responseText 合法 JSON，strategy=static | 抓包面板看不到真实请求；返回 JSON |
| C2 | script 短路 | responseText 为 `return {...}`，strategy=script | 不发真实请求；返回脚本生成数据 |
| C3 | script-real 加工 | responseText 读 args.originalResponse，strategy=script-real | 真实请求发出；脚本基于真实 body 加工 |
| C4 | 老数据默认 strategy | 老规则 responseText 为 JSON（无 strategy 字段） | 归一化后 strategy=static，行为走短路 |
| C5 | 老脚本默认 strategy | 老规则 responseText 为函数体（无 strategy） | 归一化后 strategy=script-real，保持能读 originalResponse |
| C6 | SSE/WS/二进制 | 流/二进制规则 | 锁定短路，UI 隐藏 script-real 选项；行为与现状一致 |

## D. 条件求值与 status

| 编号 | 场景 | 输入 | 预期 |
|---|---|---|---|
| D1 | 响应变体按改后请求选 | 请求变体改 userId=2，响应变体条件 query.userId=2 | 响应变体命中（证明用改后请求选） |
| D2 | 变体条件不含 status | 响应变体 conditions 里 field=status | 归一化剔除该行；不产生恒命中/恒不命中 |
| D3 | 规则级 status 强制走真实 | 规则 filters 有 status=404，响应变体 strategy=static | 忽略短路，发真实请求；status 条件在响应阶段判 |
| D4 | status 不匹配 | 同上但真实响应 200 | 规则不生效，真实响应放行 |
| D5 | filterMode=any + status | any 模式下请求侧条件不过、status 命中 | 走 deferred 判定，响应阶段救回规则 |

## E. 数据兼容

| 编号 | 场景 | 输入 | 预期 |
|---|---|---|---|
| E1 | 老规则归一化 | 只有扁平请求改写字段 + 响应字段 | 生成 1 条请求变体；strategy 填充；行为等价现状 |
| E2 | 复制规则 | 含双通道字段的规则跨组复制 | 新字段完整复制，strategy 不丢 |
| E3 | 导出 JSON | 含双通道字段的规则导出 | JSON 含 requestModifyOn / responseModifyOn / requestVariants / strategy |
| E4 | 导入 JSON | 导入上述 JSON | 字段生效，行为与导出前一致 |
| E5 | 备份恢复 | 备份后恢复 | 双通道字段完整还原 |
| E6 | 撤销/重做 | 切换通道开关后撤销 | diff/patch 正确回滚新布尔字段 |

## F. UI 交互

| 编号 | 场景 | 预期 |
|---|---|---|
| F1 | 两通道独立折叠 | 点请求通道标题只折叠请求区，响应区不动 |
| F2 | 通道总开关 | 关掉后该区变体显示"关闭"但仍可见（不隐藏配置） |
| F3 | 三档策略标签 | 点击在 static/script/script-real 间循环；颜色区分 |
| F4 | 全关提示 | 两通道全关时底部显示"等于规则关闭" |
| F5 | 行头徽标 | 汇总显示"改请求 / 改响应 / 两通道" |
| F6 | 中英切换 | 新增文案无缺 key |

## 执行顺序建议

1. 先跑 A、C、D 组（引擎语义正确性是根基）。
2. 再跑 B、E 组（变体分流与数据兼容）。
3. 最后跑 F 组（UI，可用 Playwright 复用现有 `verify-*.mjs` 的模式）。

## G. 落地对齐（2026-12 实现后回填）

实现与本清单的三处偏差，以实现为准：

| 编号 | 原计划 | 实际实现 |
|---|---|---|
| F2 | 关掉通道后变体"显示关闭但仍可见" | 通道关闭时**不渲染**变体区（配置仍保留在数据里），折叠头显示「关闭 · 请求原样发出 / 响应原样返回」 |
| F3 | 策略标签三档循环 | 只有脚本变体可点，在 `script` ↔ `script-real` 互切；静态只展示（静态发真实无意义），流 / 二进制锁定（声明式生成） |
| F5 | 行头汇总徽标 | 行头显示 `REQ`（改请求）与「响应未改写」（响应通道关闭）两枚，其余不标，避免标签墙 |

自动化覆盖（`mock/verify-dual-channel.mjs`，37 项，`pnpm test:dual`）：

- 归一化零迁移：老扁平字段 → 1 条请求变体、静态 → `static`、脚本 → `script-real`、开关补齐并落库
- UI：两通道折叠头 / 总开关落库、开请求通道自动补变体、策略标签互切落库
- 端到端（真实浏览器 + `/__log` 断言）：
  - 静态短路 → 响应体是 mock 且**服务端 0 命中**
  - 脚本短路（显式 `strategy`）→ 响应由脚本生成且**服务端 0 命中**（曾因 `applyVariant` 漏带 `strategy` 退化成 script-real，本用例守此回归）
  - 脚本基于真实 → 服务端 1 命中，脚本读到 `originalResponse`
  - 只改请求 → 服务端收到改写后 URL、原 URL 0 命中、响应体与状态码都是真实值
  - 链式 → 改后 URL 命中服务端，且响应变体按**改后 query** 分流（守 `request.params` 未刷新的回归）
  - 全关 → 请求与响应都透传

另：`mock/cases.mjs` 的 `response-props` / `fetch-no-cors` 两条断言按「静态默认短路」更新 —— `Response.type` 变为 `default`，`no-cors` 命中短路变体后返回可读 mock 而非 opaque 空响应。
