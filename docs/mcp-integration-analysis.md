# 把 Ajax Interceptor Tools 接成 MCP · 可行性分析

> 范围：Chrome 浏览器侧 MCP（官方 Chrome DevTools MCP）与扩展侧 MCP（自建本地桥）两条线。
> 方法：仓库静态代码走查 + 本机环境只读检查；未改代码、未启动浏览器或服务。
> 日期：2026-12-02 · 基线版本：0.0.11 · 状态：分析完成，暂不实施。

## 摘要

- **扩展本身不能直接成为 MCP server**：MV3 扩展没有 stdin/stdout，Service Worker 也不能监听 TCP 端口；而 DSH 的 MCP client 只支持 `stdio` 与 `streamable-http` 两种传输。
- **可行形态是加一层本地桥**：`MCP server（stdio）↔ 127.0.0.1 WebSocket ↔ 扩展 Service Worker`。扩展是 WS 客户端，桥才是 MCP server。拦截引擎、规则语义、页面注入链路都不需要重写。
- **浏览器侧是另一件事**：官方 Chrome DevTools MCP 可以直接接进 DSH，但它给的是页面/网络/性能工具，不认识本扩展的规则模型；本机目前也没有安装 Google Chrome。
- **建议**：如果目标只是“让 AI 操作浏览器”，先用官方 MCP，不改插件；如果目标是“让 AI 管理拦截规则、读取捕获”，再做 WS 桥，先只读后写，且桥不要进商店包。

---

## 一、结论

### 1.1 两种理解，两个结论

| 目标 | 是否可行 | 成本 | 主要限制 |
| --- | --- | --- | --- |
| 把 Chrome 浏览器接进 DSH 当 MCP | **可以，现成方案** | 低（装 Chrome + 一条 mcp-client 配置） | 不管理本扩展规则；默认独立 profile 不含扩展；官方只保证 Chrome / Chrome for Testing |
| 把本扩展接成 MCP | **不能直接接，但可以桥接** | 中（本地桥 + 扩展侧 WS 客户端） | MV3 生命周期、localhost 控制面安全、Chrome Web Store 审核风险 |
| 两者都要 | 可行，两个 server 并存 | 中 | 工具命名空间分开：`mcp__chrome__*` / `mcp__ajax__*` |

### 1.2 一句话结论

> 扩展不能“注册为 MCP server”，只能作为 MCP 桥的**被控端**；真正要设计的是“传输 + 生命周期 + 安全”，不是拦截逻辑。

### 1.3 推荐决策

1. **目标 A：AI 操作浏览器/调试页面** → 装 Chrome，接官方 Chrome DevTools MCP；不要为此改插件。
2. **目标 B：AI 管理拦截规则/读捕获** → 做 WS 桥；先只读 + `match_test`，验证通过后再加写工具。
3. **目标 C：两者都要** → 两个 MCP server 并存，互不影响；插件桥保持独立命名空间。

---

## 二、现状与约束

### 2.1 扩展侧事实

| 事实 | 证据 | 对接 MCP 的含义 |
| --- | --- | --- |
| MV3 Service Worker 后台 | `wxt.config.ts` 的 `background.service_worker`；构建产物 `manifest.json` | SW 会被回收，长连接要心跳/重连 |
| 无 stdio、无监听端口能力 | 扩展运行在浏览器内；无 Node 进程 | 不能直接当 MCP server |
| 没有 `nativeMessaging` / `externally_connectable` | `wxt.config.ts` 的 manifest 权限与字段 | 目前没有任何对外控制通道，需要新增 |
| background 只处理 blob 读取消息 | `src/entrypoints/background.ts` 的 `runtime.onMessage` | 现有消息面很窄，适合加一个独立 RPC 层 |
| 规则统一存 `chrome.storage.local.ajaxDataList` | `src/utils/storage.ts`、`src/types.ts` | 工具读写规则有唯一入口，不需要碰页面 |
| 规则写入会即时下发到页面 | `src/entrypoints/content.ts` 监听 `storage.onChanged` 并 `postMessage` 给 pageScript | **写入后无需刷新页面即可生效**，这是最有利的条件 |
| 拦截引擎在 MAIN world | `src/entrypoints/pageScript.ts` 由 content 以 `<script src>` 注入 | MCP 不能直接调 pageScript，必须经 content 转发 |
| 捕获链路只面向 DevTools 面板 | `src/utils/captureBus.ts` 的 `panelPorts`；`src/utils/netObserver.ts` | MCP 要读捕获，需要新增常驻订阅者/环形缓冲 |
| 捕获有“面板在线 + 用户开启录制”门闩 | `captureBus.isObserving()` | 不注册订阅者的话，webRequest 根本不会收集数据 |
| 已有匹配/HAR/备份/DNR 模块 | `src/utils/match.ts`、`src/utils/har.ts`、`src/utils/backup.ts`、`src/components/dnr/App.vue` | 桥可以复用语义，避免 Node 侧重写一套 |
| 构建与 e2e 使用 Brave | `mock/e2e.mjs` 的 `BROWSER_BIN` 默认指向 Brave | 本地验证不依赖 Google Chrome |

### 2.2 MCP / DSH 侧事实

- DSH 通过 `@deepseek-ai/dsh-mcp-client` 接外部 MCP server；`transport` 只支持 `stdio` 和 `streamable-http`。
- 工具以 `mcp__<serverName>__<rawName>` 注册；`serverName` 只能是 `[A-Za-z0-9_-]{1,32}`，同一作用域内唯一。
- 单次工具调用默认 60 秒超时（`toolCallTimeoutMs`），连接断开有自动重连（默认 10 次退避）。
- stdio 模式启动时会先跑一个临时 probe 进程，再起正式进程；桥要能承受“被启动两次”。
- 当前本机 DSH profile 里**没有配置任何 MCP server**；接入需要新增 configuration-only bundle 或等价的 mcp-client 配置。

### 2.3 为什么不能“直接加”

MCP server 必须是以下之一：

1. 可被客户端 `spawn` 的进程（stdio）；
2. 可被客户端连接的 HTTP 服务（Streamable HTTP）。

扩展两者都不满足：

- 没有 stdin/stdout；
- Service Worker 不能监听端口；
- `WebSocket` 只能作为客户端往外连。

所以扩展只能做“被控端”，由本地进程做协议翻译。

---

## 三、推荐方案

### 3.1 单客户端：stdio 桥 + localhost WebSocket

```text
DSH Agent
  │  mcp__ajax__*（stdio JSON-RPC）
  ▼
ajax-mcp-bridge（Node，由 DSH 拉起）
  │  ws://127.0.0.1:8787（token + requestId + 20s 心跳）
  ▼
Extension Service Worker ── chrome.storage.local（规则/设置）
  │  tabs.sendMessage
  ▼
content script ── postMessage ── pageScript（MAIN world，拦截引擎）
```

组件职责：

| 组件 | 职责 |
| --- | --- |
| `ajax-mcp-bridge` | 注册 MCP 工具；维护 WS 服务端；请求路由、超时、重连；把扩展返回转成 MCP 结果 |
| Extension SW | WS 客户端；RPC 分发；规则读写串行化；捕获环形缓冲；设置项（启用/端口/token） |
| content script | 现有注入与消息桥；不新增业务 |
| pageScript | 现有拦截引擎；不新增业务 |

一次写规则的调用链（示例）：

1. DSH 调 `mcp__ajax__upsert_rule`。
2. 桥校验信封，生成 `requestId`，经 WS 发给扩展。
3. SW 串行化处理：读 `ajaxDataList` → 用扩展侧 `normalizeAjaxDataList` 校验 → 写回 storage → 返回规范化结果。
4. content 的 `storage.onChanged` 把新状态 `postMessage` 给 pageScript。
5. 桥把结果转成 MCP 文本/结构化结果返回。

关键设计原则：

- **桥要薄**：业务校验、默认值、匹配语义都留在扩展侧，避免 Node 与浏览器两套实现漂移。
- **扩展侧权威**：工具返回“扩展实际写入后的规范化数据”，而不是桥自己猜的结果。
- **失败要可见**：扩展离线、超时、校验失败都返回明确错误，不返回伪成功。

### 3.2 多客户端：常驻 daemon + Streamable HTTP

如果以后要同时给 DSH、Claude Code、Cursor 用：

- MCP 客户端通常各自 `spawn` 一个 stdio server；固定端口会互相抢。
- 更稳的形态是常驻 daemon：
  - 扩展只连 daemon 的 WS（`127.0.0.1:8787`）；
  - daemon 暴露 Streamable HTTP（`http://127.0.0.1:8788/mcp`）；
  - 各 MCP 客户端用 `transport: streamable-http` 连同一个 daemon。
- 代价：需要守护进程/开机启动、HTTP 端点鉴权、端口管理；比 stdio 多一层运维。

**建议**：只给 DSH 用，stdio 足够；明确要多客户端复用，再上 daemon。

### 3.3 备选方案对比

| 方案 | 拓扑 | 能做什么 | 主要问题 | 结论 |
| --- | --- | --- | --- | --- |
| 官方 Chrome DevTools MCP | DSH → stdio → Puppeteer/CDP → Chrome | 页面导航、截图、网络、性能、控制台 | 不认插件规则；默认 profile 不含扩展；本机无 Chrome | 浏览器自动化可用 |
| 自建 WS 桥 | DSH → stdio MCP → WS → 扩展 SW | 规则 CRUD、开关、捕获、HAR、DNR、面板控制 | 需要开发；生命周期/安全/审核 | **推荐（插件侧）** |
| Native Messaging | Chrome 拉起 native host，host 再暴露 MCP | 同 WS 桥 | 要装 native host manifest；host 由 Chrome 拉起，与 DSH 的 stdio 生命周期不匹配；跨平台安装/审核更麻烦 | 不推荐 |
| CDP 直连扩展 SW | MCP/脚本 attach 到扩展 service worker | 直接 eval `chrome.storage` 等 | 目标发现、版本/权限限制多；官方只保证页面级 | 仅调试，不作主方案 |
| 官方 MCP 点插件 UI | 页面自动化点 `main.html` | 勉强能改规则 | 脆弱、慢、选择器一变就坏 | 不推荐 |

---

## 四、可暴露的工具面

### 4.1 P0 · 只读

| 工具 | 说明 |
| --- | --- |
| `get_status` | 扩展版本、开关状态、桥连接状态、当前 tab |
| `list_tabs` | 可操作的 tab（id、url、title；注意 `tabs`/host 权限） |
| `list_rule_groups` | 组 + 规则摘要，不含大响应体 |
| `get_rule` | 单条规则详情（响应体可截断/分页） |
| `list_captures` | 按 tab、URL、方法、状态过滤；默认只元数据 |
| `get_capture` | 单条捕获详情；响应体按需取，限制字节数 |
| `match_test` | 给请求 URL + 页面 URL，返回命中的组/规则；**写规则前先验证** |
| `get_dnr_rules` | 当前动态 DNR 规则 |

### 4.2 P1 · 写

| 工具 | 说明 |
| --- | --- |
| `upsert_rule` | 新建/更新规则；服务端校验 matchType/regex/method/language |
| `delete_rule` | 删除单条规则 |
| `move_rule` | 调整组内/组间顺序 |
| `set_group_filter` | 设置组级页面 URL 正则 |
| `set_switches` | 总开关、非 200 拦截、捕获、仅顶层注入 |
| `open_panel` | 在当前 tab 展开右侧面板 |
| `reload_tab` | 刷新指定 tab |
| `update_dnr_rules` | 写入动态 DNR 规则 |
| `import_rules_json` | 导入规则 JSON（复用现有规范化） |
| `export_backup` | 导出 zip 备份；大结果落文件，只返回路径/摘要 |

### 4.3 P2 · 进阶

- `mock_ws`：list/send/push/close，控制 mock 的 WebSocket 连接。
- `wait_for_request`：等待某请求出现；必须短轮询，不能长阻塞（DSH 单次 60 秒）。
- `export_har`：HAR 导出；大文件落盘。

### 4.4 命名与结果约束

- 工具名：`mcp__ajax__<tool>`。
- 单次结果建议上限：文本 32KB；超出截断并给 `offset`/分页参数。
- 大响应体、HAR、备份包：写文件，返回路径 + 摘要，避免撑爆上下文。

---

## 五、风险与难点

### P0 · 不解决就不能上线

| # | 问题 | 说明 | 缓解 |
| --- | --- | --- | --- |
| 1 | MV3 SW 生命周期 | SW 空闲约 30 秒回收；WS 断开后工具调用会失败 | 20 秒心跳（Chrome 116+ WS 活动可续命）；`alarms` 兜底；桥侧标记离线并快速失败 |
| 2 | 捕获门闩 | 现有 `isObserving()` 要求面板在线 + 用户开启录制；MCP 不注册订阅者就收不到数据 | 在 background 注册常驻订阅者；`isObserving` 认可 MCP 会话；按 tab 开关 |
| 3 | localhost 控制面安全 | 任何本机进程连上 WS 就能改所有站点响应、读捕获、注入 JS 规则 | 只绑 `127.0.0.1`；随机 token + 配对；拒绝 http(s) Origin；默认关闭；写操作审批；审计日志 |
| 4 | 商店合规 | 远程可控 + 可执行用户 JS 规则，审核风险上升 | 桥只进开发版/独立分发；商店包保持现状；如坚持进商店，默认关闭 + 明确告知 + 更新隐私政策 |

### P1 · 影响可用性/数据正确性

| # | 问题 | 说明 | 缓解 |
| --- | --- | --- | --- |
| 5 | 并发写丢更新 | `storage.local` 无事务；两个工具同时改 `ajaxDataList` 会互相覆盖 | SW 侧串行化规则写；加 revision/乐观锁 |
| 6 | 路由与超时 | 页面级操作都要 `tabId`；pageScript 只能经 content 转发 | 请求带 `requestId`；桥侧超时 < 60 秒；长操作拆轮询 |
| 7 | 数据量与隐私 | webRequest 记录含请求头（可能带 Cookie/Authorization），响应体可能很大 | 默认脱敏；默认只给元数据；body 按需取 + 截断 + 分页 |
| 8 | 多客户端端口冲突 | 每个 MCP 客户端各起一个 stdio server，固定端口会抢 | 单客户端用 stdio；多客户端用 daemon + Streamable HTTP |
| 9 | DSH probe | stdio 启动会先跑临时 probe 进程 | 桥被启动两次要能干净退出，不留下端口/子进程 |
| 10 | 同机假设 | 扩展只能连本机 loopback | DSH 与浏览器必须同机；跨机需 SSH 隧道，不建议 |

### P2 · 后续打磨

| # | 问题 | 说明 |
| --- | --- | --- |
| 11 | 权限增量 | 列 tab 的 url/title 可能需要 `tabs` 或匹配的 host 权限；`alarms` 用于兜底；`nativeMessaging` 仅方案 C 需要 |
| 12 | 协议版本 | 扩展升级后桥可能不兼容；握手带 `protocolVersion`，不匹配时明确报错 |
| 13 | 多浏览器/多 profile | 每个实例上报 `instanceName`；工具参数带实例路由 |
| 14 | Firefox | WXT 可构建 Firefox；先只做 Chrome，避免范围膨胀 |

---

## 六、工作量与里程碑（粗估）

| 阶段 | 内容 | 估时 | 验收标准 |
| --- | --- | --- | --- |
| M0 只读 MVP | status/tabs/rules list/capture list/match_test | 2–3 天 | DSH 能查规则、查捕获、验证匹配；SW 长连接稳定 24 小时 |
| M1 写工具 | upsert/delete/move/set_switches/open_panel | 3–5 天 | 写入后页面即时生效；并发写不丢数据；失败有明确错误 |
| M2 安全与分发 | token/配对/脱敏/审批；开发版构建分离；文档 | 2–3 天 | 商店包不含桥；未授权进程连不上；敏感字段默认不返回 |
| M3 进阶 | mock WS、HAR、DNR、备份 | 按需 | 每项单独验收，不阻塞 M1 |

合计约 1–2 周可到“日常可用”；不建议一上来做全量工具。

---

## 七、启动前要定的问题

真要做时，先回答这些，避免返工：

- [ ] 只给 DSH 用，还是也要给 Claude Code / Cursor 用？→ stdio vs daemon。
- [ ] 商店版是否带桥？→ 建议不带；用开发版/独立分发。
- [ ] 捕获默认给不给 body？→ 建议默认只元数据，按需取。
- [ ] 写操作是否要人工审批？→ 建议要；至少全局开关、删除、导入要审批。
- [ ] 是否需要 mock WS / HAR / DNR？→ 先不做，P2。
- [ ] 端口与 token 如何配对？→ 扩展生成 token，用户粘贴到桥配置；或桥打印一次性配对码。
- [ ] 是否需要 Firefox？→ 先不做。
- [ ] 多浏览器实例如何路由？→ 先单实例，工具参数预留 `instance`。

---

## 八、环境事实（2026-12-02）

- 本机 `/Applications` 与 `~/Applications` 未找到 Google Chrome；可用的是 Brave 158（Chromium 内核）。
- 项目 e2e 默认用 Brave：`mock/e2e.mjs` 的 `BROWSER_BIN` 指向 `/Applications/Brave Browser.app/...`。
- Chrome DevTools MCP 官方只支持 Chrome / Chrome for Testing；Brave 属于“可能能用但不保证”。
- 若走浏览器 MCP：`--autoConnect` 需要 Chrome 144+；`--browser-url` 需要 Chrome 以远程调试端口 + **非默认 user-data-dir** 启动。
- DSH 当前 profile 没有配置任何 MCP server；后续接入用 `@deepseek-ai/dsh-mcp-client` 的 configuration-only bundle。
- DSH 版本基线：0.2.2-rc.5。

---

## 九、参考资料

- Chrome DevTools 组织（官方 Chrome DevTools MCP 仓库入口）：https://github.com/ChromeDevTools
- Model Context Protocol 规范：https://modelcontextprotocol.io
- DSH MCP client 包：`@deepseek-ai/dsh-mcp-client`（本机 profile 的依赖目录内可查 README）
- 项目内相关实现：
  - [`wxt.config.ts`](../wxt.config.ts)
  - [`src/entrypoints/background.ts`](../src/entrypoints/background.ts)
  - [`src/entrypoints/content.ts`](../src/entrypoints/content.ts)
  - [`src/entrypoints/pageScript.ts`](../src/entrypoints/pageScript.ts)
  - [`src/utils/captureBus.ts`](../src/utils/captureBus.ts)
  - [`src/utils/netObserver.ts`](../src/utils/netObserver.ts)
  - [`src/utils/storage.ts`](../src/utils/storage.ts)
  - [`src/utils/match.ts`](../src/utils/match.ts)
  - [`src/utils/har.ts`](../src/utils/har.ts)
  - [`src/utils/backup.ts`](../src/utils/backup.ts)
  - [`src/components/dnr/App.vue`](../src/components/dnr/App.vue)
  - [`mock/e2e.mjs`](../mock/e2e.mjs)

---

## 十、变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-02 | 初稿：完成可行性、拓扑、工具面、风险与工作量分析；未实施 |
