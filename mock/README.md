# Mock 测试台

主 E2E 测试台包含 **85 个场景、52 条规则**。按各场景支持的传输方式展开，共 142 项检查。默认使用 Fetch 和 XHR，部分场景指定单一传输方式或使用 EventSource、WebSocket。

| 规则配置 | 场景数 | 按传输方式展开 |
| --- | ---: | ---: |
| 仅请求改写 | 6 | 11 |
| 仅响应处理 | 45 | 74 |
| 请求改写与真实响应转换 | 1 | 2 |
| 无规则的真实链路 | 33 | 55 |

`pnpm test:e2e --only rewrite-request-and-response` 可单独验证高级联合改写。规则依次替换 URL 与重复查询参数、删除调试参数、设置请求头、移除另一个请求头、改写请求方法，并设置、删除嵌套 JSON 字段。响应脚本读取 `/api/echo` 回显并生成带标记的新响应，页面同时核对服务端实际收到的请求和转换结果。Fetch、XHR 各执行一遍。静态 Mock 命中时跳过真实请求，专项套件 [C14](verify-request-rewrite-e2e.mjs#L487) 用服务端日志核对这条路径。

## 快速开始

```bash
pnpm mock                 # 起服务：http://localhost:5178
pnpm build                # 构建扩展
pnpm test:e2e             # 自动化全量回归（真实浏览器 + 真实扩展）
```

手动测试：打开 <http://localhost:5178> → 点「复制规则 JSON」→ 扩展主面板 → 导入配置 → 粘贴 → 再点各用例的 `Fetch` / `XHR` 按钮。

## 组成

| 文件 | 作用 |
| --- | --- |
| `server.mjs` | 零依赖 mock 服务：静态托管测试页 + 各类接口 + 请求日志（`/__log`） |
| `cases.mjs` | 用例的唯一来源：请求路径、规则、断言都在这里，页面与自动化脚本共用（规则经 `makeRule` 升级到当前模型） |
| `public/index.html` `app.css` `app.js` | 测试页：每个用例一组按钮，点完即时判定「通过 / 失败 / 未命中」 |
| `public/streams.html` `streams.css` `streams.js` | SSE / WebSocket 独立测试页：EventSource、Fetch SSE、XHR SSE、WebSocket 可分别启停 |
| `e2e.mjs` | 端到端脚本：加载扩展 → 写入规则 → 逐个点按钮 → 汇总（`mock/report.json`） |
| `ruleFixture.mjs` | 存量套件的夹具适配器：把旧形状规则升级成当前模型（请求方案 + 响应方案）后再写入 storage |
| `verify-request-rewrite*.mjs` | 请求改写专项：纯逻辑（模型/三阶段/请求动作/样本推演）、引擎端到端、界面回归 |

## 判定原理

命中规则的响应体带上 `"__mock":"<用例 id>"`，服务端永远不会返回这个标记：

- body 里有标记 → 规则确实生效；
- 没有标记 → 判「未命中」（该用例有规则时就是真问题）；
- 额外再用 `verify` 断言状态码、编码、二进制长度、帧内容等。

服务端提供 `/__log`，因此还能断言「声明式 mock（SSE/WS/二进制）命中后没有打真实网络」。

## 接口一览

| 分类 | 路径 |
| --- | --- |
| JSON | `/api/json/{simple,array,nested,big,empty,null,unicode,invalid,bom}` |
| 文本 | `/api/text/{plain,html}`、`/api/{xml,csv,js,empty-body}`、`/api/charset/gbk` |
| 状态码 | `/api/status/{code}`、`/api/redirect` |
| 方法/回显 | `/api/echo/*`（回显 method / query / headers / body 类型与字节数） |
| 参数 | `/api/query`、`/api/path/*`、`/api/slow?ms=`、`/api/hang`、`/api/reset` |
| 响应头/编码 | `/api/headers/{custom,cookie}`、`/api/gzip`、`/api/binary/png`、`/api/download/file` |
| 流式 | `/api/sse`、`/api/ndjson`、`/api/chunked`、`ws://…/ws/echo` |
| 跨域 | `http://127.0.0.1:PORT/api/cors/*`（页面在 `localhost`，天然跨域） |

## 用例分组

基础 JSON · 内容类型 · 状态码与重定向 · 请求方法与请求体 · 查询参数与路径 · 请求改写 · 响应对象行为 · 特殊调用方式 · 流式与长连接 · 异常链路。

## 加一个用例

在 `cases.mjs` 的 `CASES` 里追加一项即可，页面与 e2e 会自动带上：

```js
{
  id: 'my-case',                 // 同时用作 ?case=my-case 标记，保证规则不串味
  group: 'json',
  title: '标题',
  desc: '说明',
  method: 'GET',
  path: '/api/json/simple?case=my-case',
  rule: makeRule('my-case', '/api/json/simple?case=my-case', { __mock: 'my-case' }),
  verify: expectMock('my-case'),
}
```

## U-Network 分组测试

```bash
pnpm build && pnpm test:unetwork
```

专门查两件事：**SSE 有没有混进 HTTP 表格**、**SSE 有没有丢失**。

做法：真实浏览器里打开 U-Network 面板（`unetwork.html?tabId=`），对它依赖的
`chrome.devtools.network` 打桩，把「devtools 会回报的网络记录」按真实 `resourceType` /
请求和响应头喂进去；同时在测试页里真实触发 EventSource、Fetch SSE、XHR SSE、
无 Content-Type 但 Accept 为 SSE、POST SSE、500 SSE、大小写不同的 Content-Type、
自定义事件名、NDJSON、SSE 样式 JSON 等场景。另有 `pnpm test:streams` 验证独立流量台的四种开关和消息路径。

`pnpm test:stream-tabs` 验证停止后的 SSE / WebSocket / HTTP 标签切换、折叠状态和各面板筛选。

判定四件事：落点是否唯一（要么 HTTP 要么 SSE）、SSE 分组里的帧数是否 > 0、
页面自己读到的字节数是否 > 0（证明捕获的 `clone` 没截走页面的流）、
以及**同一个请求是否只有一行**（HTTP 表格有三源：devtools 记录、webRequest 观察、页面捕获）。

`fetch-json` / `xhr-json` 故意不喂 devtools 记录，且喂入的 devtools 记录不带耗时——
所以表格里出现的耗时只可能来自 webRequest，用来验证「面板不在 DevTools 时也有元数据」。

最后还会验证设置与降级（结果见报告里的 `settingsChecks`）：

- 把元数据来源切到「仅页面注入」：行仍在，徽标不再显示 webRequest，且耗时变为 0；
- 合并时间窗 0.5s：1 秒后才到的 devtools 记录不合并（2 行）；1.5s：合并为 1 行；
- 工具栏的「打开规则侧栏」按钮：点击后被检查页出现侧栏（`translateX=0`），且 `iframeVisible` 落库。
### 流式连接的两种收尾方式（SSE / WS）

测试页「流式与长连接」组里的 4 条用例，除了「收到几帧」，还会断言**连接生命周期**：

| 用例 | 规则 | 断言 |
|---|---|---|
| `stream-sse-keep-open` | `sseKeepOpen: true` | 建连 1 次、无 error、600/1200/2000/2600ms 四个采样点 `readyState` 全为 1（OPEN） |
| `stream-sse-close-after-send` | `sseKeepOpen: false`（默认） | 帧收完后 `readyState` 离开 OPEN（实测直接 `2=CLOSED`，不产生 error） |
| `stream-ws` | 真实连接 | 建连 1 次、400/900/1500ms 采样全为 1、页面 `close()` 后落到 `3=CLOSED` |
| `stream-ws-mock` | 声明式 mock | 同上，且 `networkHit=false`（没打真实网络） |

判据写在 `mock/cases.mjs` 的 `verify` 里，数据来自 `mock/public/app.js` 的运行器：
EventSource 记录 `openCount / errorCount / readyStates`，WebSocket 记录
`openCount / readyStates / closeInfo / finalReadyState`。

注意 WS 目前**没有**「发完即断」选项：`buildStreamMock` 里 `keepOpen` 对 ws 恒为 true。

另外单独验证：

- 「同一 URL 连两次 SSE」必须分成两个分组（#1 / #2），不能被合并；
- HTTP 表格的两个来源：`fetch-json` / `xhr-json` 故意**不喂 devtools 记录**，必须仍能出行（证明面板不在 DevTools 时可用）；`fetch-ndjson` 两源都有，必须合并成 1 行。

## 视觉截图台

```bash
pnpm build
pnpm capture:ui                 # 全部界面
pnpm capture:ui --only main     # main | unetwork | dnr | side | modal
HEADLESS=0 pnpm capture:ui      # 有头浏览器
```

用真实扩展 + 真实 Chromium 打开各界面，产出到 `.shots/`（已 gitignore）：

| 文件 | 内容 |
| --- | --- |
| `main-light-580/1280/420.png` | 主面板三档宽度（浅色） |
| `main-dark-580/1280.png` | 主面板深色 |
| `main-settings.png` / `main-scope.png` / `main-search.png` | 设置弹层 / 页面范围弹层 / 搜索命中态 |
| `main-modal.png` | 编辑规则弹窗（Monaco） |
| `side-light.png` / `side-dark.png` | 真实网页右侧拦截面板（浅色 / 深色） |
| `unetwork-empty(-dark).png` | U-Network 空态 |
| `unetwork-data.png` / `unetwork-drawer.png` | U-Network 有数据 / 请求抽屉（stub devtools 记录） |
| `dnr.png` | DNR 编辑页 |

`side` 需要 mock 服务在跑（`pnpm mock`）；其余界面直接开扩展页。

## 自动化脚本参数

```bash
node mock/e2e.mjs --group status           # 只跑某组
node mock/e2e.mjs --only json-simple,xhr-sync
HEADLESS=0 node mock/e2e.mjs               # 有头浏览器（默认优先无头）
BROWSER_BIN=/path/to/chrome node mock/e2e.mjs
PORT=6000 node mock/e2e.mjs
```

脚本会自动起服务、加载 `.output/chrome-mv3`、把 `buildRuleConfig()` 直接写进 `chrome.storage`，等 pageScript 就绪后逐条执行。断言失败、异常、配置规则未命中或页面未捕获异常都会返回非零退出码。没有配置规则的 `miss` 仍单独报告，不会被误判为规则错误。明细见 `mock/report.json`。

`pnpm test:all` 会串行运行纯逻辑与 Chromium 扩展浏览器套件。GitHub Actions 在每次 push 和 pull request 上运行 lint、TypeScript 编译、Chrome/Firefox 构建和全量 Chromium 回归。浏览器回归使用当前 Playwright Chromium，最低 Chrome 版本和 Firefox 运行时仍需另行验证。
