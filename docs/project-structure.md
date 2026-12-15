# 目录结构与组件划分约定

> 配合 `docs/sidebar-network-redesign.md`（需求）与 `docs/sidebar-visual-interaction.md`（视觉）。
> 本文只回答一个问题：**新代码该放哪，旧代码为什么这样分**。

## 0. 工作区包

仓库是 pnpm workspace，拦截内核与规则语义已经独立成包：

```
packages/interceptor-core/   fetch / XHR / SSE / WS 拦截、声明式 Mock 物化、协议工具（无 WXT/Vue/chrome 依赖）
packages/rule-engine/        两分区模型、父规则选择、请求动作、样本推演（纯函数）
packages/common-utils/       跨包共享的底层纯函数，当前包含统一 URL/query 解析
src/                         扩展应用：WXT 入口、面板 UI、storage、捕获协议、宿主适配
```

三个包都以 TS 源码被消费（`exports` 指向 `src/index.ts`），由 Vite / vue-tsc / 测试加载器直接编译。公开 API 采用显式成员导出，类型契约在各包的 `test/api.types.ts`（由 `compile:packages` 校验），运行期导出由 `mock/verify-package-api.mjs` 校验。扩展侧通过 `@ajax-tools/interceptor-core`、`@ajax-tools/rule-engine`、`@ajax-tools/common-utils` 引用；独立发布前再补 ESM + d.ts 构建（MV3 禁止运行时加载远程代码，必须打进 bundle）。

## 1. 分层

```
src/
  entrypoints/        入口（WXT 约定，不可挪动）
    main/ unetwork/ dnr/ devtools/   ← 每个入口一个目录：index.html + index.ts
    background.ts content.ts pageScript.ts                    ← 无 UI 的注入脚本
  utils/contentStyles.ts                                     ← 宿主页面运行时注入样式
  views/              页面级视图：每个入口一套，入口私有的组件 / 弹窗 / composable / 视图模型分目录放
    main/             App.vue + components/（TopBar / GroupCard / PanelBanners / PanelEmptyState /
                      RuleItem / VariantList / RequestSchemeList / BinaryRuleEditor / CodeEditor / ToastHost）
                      + modals/（规则设置 / 响应方案 / 请求方案 / 筛选 / 复制 / 导入导出）
                      + composables/（useRulePersistence / useRuleSearch / useRuleFailures / usePanelShortcuts / useRuleDrag / useMainImportFlows / useMainGroupActions）
                      + lib/（ruleMutation 契约）
    unetwork/         App.vue + components/（CaptureToolbar / NetworkCharts / RequestDrawer / 三个 TabPane）
                      + modals/（CapturedAdd / RequestRewrite / SseConcat）+ composables/（useCapture / useDevtoolsCapture）
                      + lib/（ruleBuilder / networkRows / captureReadiness）
    dnr/              DNR 页面：App
    content/          内容脚本浮层：ActionBar
  components/         跨视图复用的组件（只有这里放共享件，单入口用的一律进 views）
    rules/            跨入口规则组件：FilterListEditor / RequestSchemeEditor / RuleOperationHistory
    editor/           完整 Monaco 编辑器（主面板 + DNR 共用）：MonacoEditor
    ui/               无业务语义的通用件：AppIcon / GroupPicker
  utils/             纯逻辑（无 Vue 组件，可被测试直接 import）
    storage/          持久化：storage 门面 / IDB 缓存 / 导入导出 / 备份 / zip
    rules/            应用侧规则逻辑：textKind / binaryKind / har / captured* / responsePlan / ruleCopyPlan /
                      ruleImportPlan / requestSummary / requestSchemeTrial / ruleFailures / search / ruleEdits（模型与选择在 packages/rule-engine）
    capture/          捕获链路：bus / types（含 devtools NetworkRecord）/ capturedExchange / networkCapture / netObserver / capabilities
    ui/               UI 支撑：skin / theme / toast / sidePanel / pictureInPicture / legacyNotice
    pageMessaging.ts  content ↔ pageScript 的状态与录制消息
    runtime.ts        扩展运行期 URL（assetUrl）
    i18n.ts           入口；文案在 i18n/en.ts 与 i18n/zh.ts
  styles/
    global.scss       入口（SCSS），只做 @use 汇总，新增分片要同步加一行
    parts/01..17.scss 按域拆分的样式（rules 与 rule-schemes、request-rewrite 与 capture-workflows 分开）
```

## 2. 四条规则

**① 按消费者分目录，不按类型分。**
`views/` 放页面级视图（入口私有），`components/` 只放跨视图复用的共享件：`ui/` 通用件、`rules/` 跨入口规则组件、`editor/` 编辑器。弹窗属于哪个入口就放该入口的 `views/<入口>/modals/`。新增文件时先问「谁会 import 它」：只有一个入口用就进 `views/<入口>/`，多个入口用才进 `components/`。

**② 组件自治：一个视图目录能整体搬走。**
`views/main/` 与 `views/unetwork/` 只依赖 `components/` 共享件与 `utils/`，彼此不 import。`GroupCard` 不读 storage，只接收 `group` 与只读态、把写操作以事件上抛——这样它可以在别处复用，也容易单独渲染测试。

**③ 纯逻辑进 `utils/` 或同目录 `.ts`，不留在组件里。**
判定标准：**能不能脱离 Vue 独立验证**。
- `utils/rules/textKind.ts` 与 `@ajax-tools/rule-engine` 的匹配纯函数被 `mock/verify-filters.mjs` 等直接 import，断言不需要浏览器；
- `views/unetwork/lib/ruleBuilder.ts` 是「捕获记录 → 规则」的转换，抽出来后可单测；
- `views/main/composables/useRuleDrag.ts` 是拖拽状态机（6 个入口函数围绕 2 个 ref），和 App 其余逻辑无耦合；
- 被 `utils/` 反向使用的捕获快照逻辑（`capturedExchange` / `NetworkRecord`）放 `utils/capture/`，不能留在 `views/`。

**④ `.vue` 顶层块顺序：`<template>` → `<script>` → `<style>`。**
同一文件里有多个 `<script>`（如 `<script setup>` + 普通 `<script>`）或多个 `<style>` 时，同类块保持原有相对顺序；块内代码一字不改，块间恰好一个空行。这条由 ESLint 的 `vue/block-order` 强制（`pnpm lint` 报错、`--fix` 自动搬块）；独立工具 `pnpm fmt:sfc` / `pnpm fmt:sfc:check`（`scripts/sort-sfc-blocks.mjs`）结果与此完全一致。

## 2.5 代码风格与保存自动格式化

- **Prettier 是唯一排版来源**：`.prettierrc.json` 统一 JS / TS / Vue / SCSS 的缩进、引号、分号、换行与尾逗号；ESLint 通过 `eslint-plugin-prettier` 把格式差异报成 lint error，并用 `eslint-config-prettier` 关闭冲突规则。`packages/interceptor-core/` 是 vendored 内核，不参与 Prettier 重排。
- **样式语言是 SCSS**（`sass` 包，Vite 原生支持）：全局样式在 `src/styles/**/*.scss`（入口 `global.scss` 用 `@use` 汇总，sass 已弃用 `@import`）；组件内样式块必须写 `<style scoped lang="scss">`（`vue/block-lang` 强制，`pnpm lint` 把关）。新样式可直接用嵌套、`&`、变量等 SCSS 语法；已有 CSS 原样合法。
- 核心约定：2 空格缩进、单引号、语句加分号、多行结构带尾逗号、箭头函数单参数加括号、interface 成员分号结尾。
- 控制流：单行 `if/else` 只允许 `return/throw/break/continue`；body 折行（例如条件太长）必须补大括号；赋值、调用等非简单语句必须用块或改成三元表达式。由 `curly: multi-line` + `scripts/eslint-local-rules.mjs` 的本地规则强制，`pnpm lint:fix` 可自动修复。
- `packages/interceptor-core/` 是 vendored 拦截引擎（工作区包），ESLint 只跑正确性规则，不参与自动排版。
- 命令：`pnpm lint`（正确性 + 格式检查）/ `pnpm lint:fix`（自动修复）/ `pnpm fmt`（代码 + SCSS 一起格式化）/ `pnpm fmt:check`（一起检查）。
- 编辑器：`.vscode/settings.json` 已配好保存时自动 `eslint --fix` + ESLint 作为 JS/TS/Vue 默认格式化器；ESLint 内部调用 Prettier，所以保存后的结果与 `pnpm fmt` 一致（需装 `dbaeumer.vscode-eslint` 扩展，`.vscode/extensions.json` 会提示）。

## 3. 大文件拆分记录

| 原文件 | 行数 | 拆分结果 |
| --- | --- | --- |
| `styles/global.css` | 2228 | → `styles/parts/01..15`（tokens / 主面板 / 编辑器 / 弹窗 / DNR / U-Network / 导入导出 / 滚动条 / 规则行 / 筛选 / 二进制 / 分组选择器 / 代码 token / 窄屏 / 打磨），入口只剩 `@import`。拆分后用脚本比对去注释去空白的字符数：62104 = 62104，零差异 |
| `views/main/App.vue` | 1242 | → 后续拆分为 `TopBar.vue`、`GroupCard.vue`、`useRuleDrag.ts`、`useMainImportFlows.ts` 与 `useMainGroupActions.ts`；导入、备份恢复、设置导出和分组操作移入组合式函数 |
| `views/unetwork/App.vue` | 1080 | → 787 + `CaptureToolbar.vue` + `ruleBuilder.ts` + `useDevtoolsCapture.ts`(178)；DevTools 记录合批、响应体预取与淘汰集中管理 |
| `entrypoints/content.ts` | 697 | 页面注入、浮层与消息转发仍由同一入口编排；pagehide disposer 卸载 observer、动作条应用、窗口和扩展监听器、计时器，并恢复 SPA history 包装。扩展重载期间的 storage 访问有异常保护 |
| `utils/i18n.ts` | 849 | → 入口 40 行 + `i18n/en.ts`(405) + `i18n/zh.ts`(405)；两侧 key 数量与集合完全一致（399/399），类型检查保证新增文案不会只写一边 |
| `utils/` 26 个平铺文件 | — | → `storage/`(8) + `rules/`(10) + `capture/`(4) + `ui/`(5) + `i18n.ts` |

## 4. 拆分的边界：什么**不**拆

拆太碎同样是负担。以下保持原样：

- `packages/interceptor-core/` 不动：它是注入页面的独立引擎，有自己的 core / interceptors / utils 分层，与扩展 UI 无耦合，按自身职责组织更合理。
- `entrypoints/pageScript.ts`(895) 与 `content.ts`(770) 保持入口内编排：各自集中管理注入脚本和宿主浮层的生命周期。`content.ts` 通过 disposer 明确回收资源；进一步拆分前应有独立可测的宿主功能边界。
- `xhrInterceptor.ts`(458) / `streamInterceptor.ts`(378) 不拆：拦截器各自处理一种请求类型，内部是线性的 patch 流程。
- `utils/rules/filter.ts`(278) 不拆：筛选条件解析、取值、匹配是一个整体概念。

## 5. 验证

拆分期间每完成一步就跑一次完整回归（`pnpm test:all`，所有套件串行），而不是最后一次性跑。原因：拆组件最容易出的错是**事件参数丢失**与**作用域失效**，这两种都只在真实渲染时暴露——本次就踩到两个：

1. `GroupCard` 里用了 `n-collapse` / `n-input` / `n-popover`，但忘了 import naive-ui 组件（`createApp().use(naive)` 只在 App 的作用域注册全局组件），整块渲染成未知元素 `<topbar>`。
2. `RuleItem` 的 `open-editor` 事件不带参数，`GroupCard` 却按 `item` 转发，导致 `indexOf(undefined) === -1`，编辑器打不开。

两次都是 `vue-tsc` 干净、构建成功，但浏览器里是空的。**所以拆分后的验收必须包含真实渲染断言，不能只靠类型检查和构建。**

## 6. 现状

| 指标 | 拆分前 | 拆分后 |
| --- | --- | --- |
| 最大源文件 | 2228 行（global.css） | 895 行（entrypoints/pageScript.ts，独立页面拦截生命周期） |
| 超 800 行的文件 | 4 个 | 2 个 |
| 页面私有组件位置 | 混在 `components/` | `views/<入口>/` |
| `components/` 顶层散落文件 | 9 个 | 0 个（只留共享子目录） |
| `utils/` 顶层平铺文件 | 26 个 | 1 个（i18n 入口） |
| 回归 | 10 套件通过 | 捕获正文预算、SSE/WS 裁剪计数、面板卸载、标签页关闭、扩展重载与备份恢复定向浏览器回归通过；全量 runner 未重跑 |
