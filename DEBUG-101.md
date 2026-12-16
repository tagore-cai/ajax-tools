# Chrome 101 兼容性问题 — 已定位并修复

## 结论（一句话）

Chrome 101 的 MV3 service worker **不支持用 `return Promise` 的方式响应 `runtime.onMessage`**，导致后台所有异步消息（面板上下文、规则读取、规则添加）都出现 `The message port closed before a response was received.`，表现为"添加未完成"和侧栏打不开。

## 根因排查过程

对照实验（Chrome 101.0.4950.0，真实加载扩展）：

| listener 写法 | 结果 |
|---|---|
| `return Promise.resolve(x)` | ❌ message port closed |
| `return async () => x` | ❌ message port closed |
| `sendResponse(x); return true` | ✅ 正常响应 |

所以后台 5 个 `onMessage` listener 全部改成 `sendResponse` 回调式响应。

### 走过的弯路（如实记录）

- 最初怀疑 `chrome.storage.session` 缺失（Chrome 102+ API）→ 实测本机 Chromium 101 **自带该 API**，假设被推翻。
- 仍保留了 `sessionStorage.ts` 兼容层（原生优先，缺失时回退 `storage.local` + `ajaxToolsSession:` 前缀），对真正的老浏览器 / Firefox 115 以下有用，无害。
- 加了 `debug.ts` 调试日志器（默认关闭，URL `?debug=1` 或 localStorage `AJAX_TOOLS_DEBUG=1` 开启），插桩在添加链路各节点，便于以后排查。

## 修改内容

| 文件 | 改动 |
|---|---|
| `src/utils/messageReply.ts`（新增） | `withReply()` 适配器：把返回 Promise/值的 handler 包成 `sendResponse` 回调式，兼容 Chrome 101 |
| `src/entrypoints/background.ts` | 5 个 `onMessage` listener 全部用 `withReply()` 包裹；panel_context 加异常兜底；资源校验加 debug 日志 |
| `src/utils/storage/sessionStorage.ts`（新增） | storage.session 兼容层 |
| `src/utils/rules/ruleFailures.ts` / `useRuleFailures.ts` | 改用 sessionStorage 兼容层 |
| `src/utils/debug.ts`（新增） | 调试日志器（默认关闭）|
| `src/views/unetwork/App.vue` / `ruleBuilder.ts` / `ruleClient.ts` | 添加链路 debug 插桩 |

## 验证结果（Chrome 101.0.4950.0 实测）

- 面板初始化错误：`[]`（`message port closed` 消失）
- `ajaxTools_panel_context get`：✅ 正常返回 → 侧栏恢复
- `ajaxTools_rules read`：✅ 正常返回
- `ajaxTools_dnr read`：✅ 正常返回
- 规则添加 + 落库全流程：✅ `mutateStatus: committed`、revision 0→1、规则成功写入并读回

类型检查（`vue-tsc --noEmit`）：0 错误。构建：成功。

## 使用

重新构建后用 `.output/chrome-mv3` 目录加载到 Chrome 101 即可。

若要打开调试日志：面板 URL 加 `?debug=1`，或 Console 执行
`localStorage.setItem('AJAX_TOOLS_DEBUG','1')` 后刷新，然后过滤 `[AJAX-DEBUG]`。

## 附注：侧栏"打开失败：此页面不接受注入"

这是另一个独立问题：被检查页里 content script 没注入成功（如 `chrome://` 页面、扩展商店页、PDF 阅读器，或注入时机太早）。代码里 `applySidePanel` 的 `browser.tabs.sendMessage` 失败会给出该提示。这**不是本次消息兼容 bug**，属于目标页面本身不接受注入。换一个普通 http/https 页面测试即可。
