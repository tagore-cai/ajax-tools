# Ajax Interceptor Tools 全量产品 Review

日期：2026-12-13

评审范围：当前扩展源码、主面板与 U-Network 截图、拦截与规则引擎、mock 服务与用例、项目结构及现有文档。本文从当前实现出发复核，旧文档只作为线索。

## 落地状态

| 评审项 | 处理结果 | 验证依据 |
| --- | --- | --- |
| P1 回归退出判定 | 有规则的漏命中、执行失败及页面异常使 E2E 失败，退出时清理临时目录、浏览器和本次启动的服务 | [判定测试](../mock/verify-e2e-result.mjs)、[E2E 入口](../mock/e2e.mjs) |
| P1 产品语义、P2 权限说明 | 中英文说明补齐页面范围、静态 Mock 短路、空正文、请求改写、真实响应转换、录制与 DNR 的开关边界 | [中文](../README-zh.md)、[英文](../README.md) |
| P2 流面板交互 | SSE 和 WebSocket 展开及收起按钮提供键盘操作与展开状态，组内查看和新增改为原生按钮 | [流标签回归](../mock/verify-stream-tabs.mjs) |
| P2 规则身份 | 580px 及以下的路径和别名分行显示，输入框提供完整地址说明 | 复核了 420px 和 580px 主面板新截图，示例中的创建订单与订单详情可直接区分 |
| P2 捕获新增 | 提交旁显示待处理数量和首个原因，提供定位操作，隐藏重复统计 | [U-Network 回归](../mock/e2e-unetwork.mjs#L874) 检查禁用、提示与焦点。最后补充原因并调整滚动位置后复核了 420px 截图 |
| P2 文件职责与生命周期 | 主面板导入/备份流程、U-Network DevTools 捕获移入组合式函数。面板卸载移除 storage/runtime/DevTools listener 并清队列；页面卸载断开 observer、消息与存储监听、计时器、Vue 动作条，并恢复 SPA history 包装 | [项目结构](project-structure.md)、[主面板流程](../src/views/main/composables/useMainImportFlows.ts)、[DevTools 捕获](../src/views/unetwork/composables/useDevtoolsCapture.ts)、[页面入口](../src/entrypoints/content.ts) |
| P2 长时间捕获 | HTTP、webRequest 与 DevTools 行各保留 1000 条；HTTP 和 DevTools 单条响应正文上限 8 Mi 字符，HTTP 捕获正文总预算 32 Mi 字符，DevTools 预取正文总预算 32 Mi 字符；WS 与 SSE 各按 32 Mi 字符正文裁剪。裁剪的正文标记为截断，连接累计计数独立保留 | [捕获队列](../src/views/unetwork/composables/useCapture.ts)、[DevTools 队列](../src/views/unetwork/composables/useDevtoolsCapture.ts) |
| P2 浏览器矩阵 | 增加 CI 配置，修正 Firefox 图标复制目录为 `firefox-mv2`。本地运行覆盖 Brave，Chrome 97 和 Firefox 运行时待验证 | [CI 配置](../.github/workflows/ci.yml) 尚未在远端执行 |
| P2 文档状态 | 标明 U-Network 原始发现所属阶段，评审历史与当前处理结果可分别查阅 | [历史评审](unetwork-visual-logic-review-2026-12-13.md) |

## 回归记录

- 真实浏览器完整执行了 42 个套件，41 个一次通过，包含主 E2E 原有 140 项与请求改写 UI 117 项。唯一失败的 `stream-tabs` 同时匹配了隐藏面板，且假设首次按键前所有组都已折叠。限定可见面板并按初始状态验证切换后，单独复测 16 项全部通过。
- 新增 `rewrite-request-and-response` 后单独执行该场景，Fetch 与 XHR 均通过。主 E2E 合计 142 项，来自原有 140 项和新增 2 项的分次执行。`mock/report.json` 保存最近一次单项运行结果。
- `pnpm lint`、`pnpm compile`、Chrome MV3 与 Firefox MV2 构建通过。最后调整窄屏和待处理原因后，重新核对变动文件 ESLint、Vue 类型、Chrome 构建和截图。Vite 提示部分分块超过 500 kB，Firefox 构建提示需关注数据收集声明与扩展 ID。

## 本轮性能与资源回收复核

- 2026-12-14 抽取 U-Network DevTools 行队列、主面板导入/备份和分组操作。`main/App.vue` 当前 860 行，`unetwork/App.vue` 当前 787 行，`content.ts` 当前 794 行。独立页面拦截脚本 `pageScript.ts` 保持 895 行，仍是最大源文件。
- 长时间捕获的行数和正文预算已在上表记录。正文被裁剪时行状态同步为 `truncated`，避免显示为完整可回放正文。SSE 累计事件数与 WebSocket 方向计数继续表示连接全生命周期数量。
- 面板卸载清除 DevTools listener、浏览器消息/storage listener、捕获 Port、重连和批量 flush 计时器及面板内存队列。content script 在页面离开时统一清理浮层 DOM、MutationObserver、window/runtime/storage 监听、拖拽和 resize 计时器，并还原 history 方法。
- 定向浏览器回归注入 40 Mi 字符 HTTP 正文，验证累计预算会裁剪最旧正文并保留截断状态；另用 33 Mi 字符单帧分别验证 WebSocket 和 SSE 的正文淘汰与累计计数。侧栏回归验证 pagehide 后 DOM/observer/history 清理、关闭标签页清除背景上下文，并执行 Chrome 扩展重载检查。
- `pnpm test:backup` 通过，覆盖主面板导入、备份导出/恢复与坏包拒绝。`pnpm compile`、Chrome MV3 `pnpm build`、全量 `pnpm lint`、`pnpm test:unetwork`、`pnpm test:stream-tabs` 和侧栏生命周期回归通过；没有重跑全量测试套件。

## 初始发现（修复前快照）

以下记录评审时的行为与当时的修正建议。当前状态见文首表格。

### P1 — 端到端回归会把规则漏命中和页面异常报成成功

`mock/e2e.mjs` 将 `miss` 单独列出，并且知道某些 miss 对应有规则的用例，但退出码只依据 `fail` 与 `error` 计算。页面未捕获异常 `pageErrors` 也只写进报告，不参与退出码。因此规则功能整体失效时，只要断言结果是 `miss`，或页面错误未影响当前断言，命令仍可能以 0 退出。这会让 CI 或人工脚本把真实回归当成通过。

修正方向是按用例是否配置规则解释 `miss`。有规则的用例漏命中应失败，无规则的真实链路用例可保留单独状态。任何未捕获页面异常应使套件失败，并在摘要里列出对应 case 与 transport。

证据：[mock/e2e.mjs](../mock/e2e.mjs#L215)、[mock/e2e.mjs](../mock/e2e.mjs#L223)、[mock/e2e.mjs](../mock/e2e.mjs#L236)、[mock/e2e.mjs](../mock/e2e.mjs#L265)

### P1 — 中文 README 描述的响应行为已不符合当前产品

README 仍把产品描述成“修改响应结果”，写明清空响应编辑器会转发原响应，并用旧版 `new Function(responseText)` 示例介绍 JavaScript。当前规则已区分静态内容 Mock 与真实响应转换。静态 Mock 命中会短路真实网络，空正文也可以是有效响应。旧文案会让用户误以为清空内容等于放行，或者以为 JSON Mock 仍会请求真实服务端。

应按当前实际术语重写 README 的功能摘要和教程，分别讲清静态 Mock、JS 真实响应转换、请求改写、空响应、页面范围，以及 Mock 对 POST 等有副作用请求的含义。英文 README 后段已补入新语义说明，但开头的功能摘要和教程仍保留旧行为，两种语言都需要统一。

证据：[README-zh.md](../README-zh.md#L8)、[README-zh.md](../README-zh.md#L33)、[README-zh.md](../README-zh.md#L49)、[request-rewrite-review.md](request-rewrite-review.md#L84)

### P2 — SSE 与 WebSocket 的“展开全部”不能用键盘操作

两个流标签页都用带 `@click` 的 `span` 实现展开/收起全部，没有 button 语义、tab 顺序或键盘激活行为。鼠标用户可以使用，键盘用户和辅助技术用户无法发现或操作该入口。U-Network 的规则新增按钮已采用原生 button，同一产品内的交互契约不一致。

将其改为带可见焦点样式的 `button type="button"`，并确保展开状态通过 `aria-expanded` 或等效状态可感知。顺手审查同文件中包在 `span` 上的新增和查看图标入口。

证据：[SseTabPane.vue](../src/views/unetwork/components/SseTabPane.vue#L9)、[WebSocketTabPane.vue](../src/views/unetwork/components/WebSocketTabPane.vue#L9)

### P2 — 580px 主面板中接口身份信息过度截断

现有 580px 主面板截图里，路径与别名在规则行中都被截成短片段，例如 `/api/order/...`。同一组存在多个相似接口时，用户要展开规则或悬停查看才能区分。规则行同时呈现请求区、响应处理摘要、过滤器、开关和更多菜单，首屏扫描密度较高。

建议窄面板优先保留可区分的路径后缀或关键路径段，别名允许第二行显示。对超长身份字段使用可聚焦的完整值查看方式，不能只依赖鼠标 title。对分区摘要收紧措辞和宽度占用。相关截图是当前工作区已有的 `.shots/main-light-580.png`，截图未纳入版本控制。

### P2 — 添加响应弹窗的待处理状态与提交按钮不够就近

现有新增响应截图中，页面底部摘要显示“1 项待处理”，主按钮同时显示“确认提交 · 0”并处于禁用状态。导致待处理的冲突解决内容位于更深的滚动区，用户首屏容易只看到按钮不可用，无法立刻理解下一步。窄屏下捕获正文、未知页面地址、目标规则和条件区域纵向堆叠，弹窗高度接近整个工作区。

应在禁用按钮旁说明待处理原因，并提供跳到第一个未处理项的操作。单条新增时弱化批量配置与重复说明，将主要目标、条件、响应正文和实际处理方式放在首屏附近。截断正文、页面地址未知等信息应保留，但可收为可展开详情。

参考当前工作区已有 `.shots/audit-add-wide.png` 与 `.shots/audit-add-narrow.png`。这些是本地截图，不是版本化的产品素材。

### P2 — 扩展的全站访问范围在产品说明中不够醒目

扩展声明了所有 HTTP 与 HTTPS 主机权限，并在网页上下文注入请求拦截代码。这与跨站点拦截的核心能力相符，但 README 的安装和功能说明没有清楚解释权限范围、数据处理位置、捕获数据保留方式，以及暂停扩展后哪些功能仍可使用。对开发者工具来说，权限透明度会直接影响安装和启用意愿。

在安装说明或扩展内帮助页增加简明的数据流与权限说明。解释请求正文只用于本地规则匹配和捕获、数据如何保存、清除捕获数据的入口，以及 DNR 与页面拦截分别受哪些开关影响。避免承诺实现无法保证的隐私行为。

证据：[wxt.config.ts](../wxt.config.ts#L55)、[README-zh.md](../README-zh.md#L23)

### P2 — 核心编排和样式分片已达到不利于局部维护的规模

当前 `main/App.vue` 979 行，`unetwork/App.vue` 1007 行，`content.ts` 877 行，`pageScript.ts` 895 行，`RequestSchemeEditor.vue` 1093 行。样式中 `16-request-rewrite.scss` 1140 行、`09-rules.scss` 1118 行。主视图已有 composable 与子组件拆分，说明目录方向合理，但页面根组件仍负责多条工作流的组合和回调，内容脚本还混有大段运行时注入 CSS。请求编辑器也同时承载输入、候选映射、校验、试算和布局。

不要按行数机械拆分。优先抽出有独立状态生命周期和可验证边界的工作流，例如主面板导入/导出与设置、U-Network HTTP 行和图表状态、请求编辑器的动作表单和样本结果、content 注入样式。每次拆分保持公开事件契约稳定，减少把一个状态机分散到多个文件的反向复杂度。

### P2 — 浏览器回归与最低支持版本之间缺少可见矩阵

项目声明最低支持 Chrome 97，也提供 Firefox 构建，但现有浏览器 mock 流程默认跑一个本机 Chromium/Brave 可执行文件。纯逻辑套件覆盖面广，浏览器套件包含真实扩展交互，不过仓库未见 CI 工作流，且没有按 Chrome 最低版本、当前 Chrome 和 Firefox 划分的自动化结果。

建议先确定实际承诺的平台范围，再把最低受支持版本和当前稳定版放入可重复的浏览器回归环境。Firefox 若仍属于产品支持范围，应有安装、权限、DevTools 页面和核心拦截链路的独立验收。不能仅凭 Chromium 构建通过推断 Firefox 行为正确。

证据：[wxt.config.ts](../wxt.config.ts#L43)、[package.json](../package.json#L20)、[mock/run-all.mjs](../mock/run-all.mjs#L9)

### P2 — 现有评审文档记录了已修复项，但没有清晰标记状态

`unetwork-visual-logic-review-2026-12-13.md` 的第二节把 R01–E01 描述为当前已确认问题，后续第七至九节又称对应问题已落地修复并完成回归。读者无法判断表格是历史基线、未修缺陷还是当前问题。`response-variants.md` 已明确标注历史文档，这是较好的方式，其它阶段性评审也应使用同样的状态管理。

为该评审表增加“已修复 / 待处理 / 需复核”状态与对应提交或证据日期，或把已解决发现移动到变更记录。所有产品语义以一个现行 PRD 为准，视觉建议、设计原型和历史评审标注各自状态，避免重复的现行规范相互冲突。

证据：[unetwork-visual-logic-review-2026-12-13.md](unetwork-visual-logic-review-2026-12-13.md#L23)、[unetwork-visual-logic-review-2026-12-13.md](unetwork-visual-logic-review-2026-12-13.md#L178)、[response-variants.md](response-variants.md#L1)

## 当前设计中值得保留的部分

- 请求方案、静态 Mock 与 JS 转换分阶段选择，规则父级与阶段方案的职责清楚。
- 请求和响应条件预检、规则操作历史、并发写保护和备份恢复针对真实数据风险设计，优先级应高于单纯压缩代码。
- 捕获正文区分可用、空正文、截断和未知状态。请求体或响应无法读取时没有伪造可回放内容。
- `rule-engine` 与 `interceptor-core` 独立于 Vue 和扩展 API，适合保持为稳定的纯逻辑边界。

## 当前用例覆盖

主 E2E 的 85 个场景共使用 52 条规则。按互斥类别计，6 个只改请求、45 个只处理响应、1 个同时改写请求与响应、33 个验证无规则的真实链路。新增高级联合场景按顺序替换 URL 与重复查询参数、移除参数和请求头、改写方法、设置与删除 JSON 字段。响应转换读取服务端回显后由页面验证。静态 Mock 提前返回的分支由专项套件 C14 验证。详见 [Mock 测试台](../mock/README.md) 与 [联合场景](../mock/cases.mjs#L919)。

## 待补验证

- 新增规则和响应的首次使用流程，包括空状态、没有捕获数据、捕获正文不可用、冲突待处理和保存失败后的恢复。
- 英文界面的长文案、窄宽度和状态消息，检查中英文语义一致与布局溢出。
- Chrome 97 与目标 Firefox 版本的真实浏览器能力差异，尤其扩展权限、DevTools APIs、Document PiP 和 DNR。
- 回归脚本自身的失败路径，包括服务启动失败、浏览器找不到、扩展未加载、页面异常、超时及资源清理。
