# 目录结构与组件划分约定

> 配合 `docs/sidebar-network-redesign.md`（需求）与 `docs/sidebar-visual-interaction.md`（视觉）。
> 本文只回答一个问题：**新代码该放哪，旧代码为什么这样分**。

## 0. 工作区包

仓库是 pnpm workspace，拦截内核与规则语义已经独立成包：

```
packages/interceptor-core/   fetch / XHR / SSE / WS 拦截、声明式 Mock 物化、协议工具（无 WXT/Vue/chrome 依赖）
packages/rule-engine/        两分区模型、父规则选择、请求动作、样本推演（纯函数）
src/                         扩展应用：WXT 入口、面板 UI、storage、捕获协议、宿主适配
```

两个包都以 TS 源码被消费（`exports` 指向 `src/index.ts`），由 Vite / vue-tsc / 测试加载器直接编译。公开 API 是显式导出（不是 `export *`），类型契约在各包的 `test/api.types.ts`（由 `compile:packages` 校验），运行期导出由 `mock/verify-package-api.mjs` 校验。扩展侧通过 `@ajax-tools/interceptor-core`、`@ajax-tools/rule-engine` 引用；独立发布前再补 ESM + d.ts 构建（MV3 禁止运行时加载远程代码，必须打进 bundle）。

## 1. 分层

```
src/
  entrypoints/        入口（WXT 约定，不可挪动）
    main/ unetwork/ dnr/ devtools/   ← 每个入口一个目录：index.html + index.ts
    background.ts content.ts pageScript.ts   ← 无 UI 的注入脚本
  components/         UI（按「谁在用」分目录）
    main/             主面板：App + TopBar + GroupCard + PanelBanners / PanelEmptyState +
                      useRulePersistence / useRuleSearch / useRuleFailures / usePanelShortcuts / useRuleDrag
    unetwork/         U-Network：App + CaptureToolbar + NetworkCharts + RequestDrawer + RequestRewriteModal +
                      useCapture + useRuleBuilder
    rules/            规则领域组件（规则模型由 @ajax-tools/rule-engine 提供；子组件通过
                      ruleMutation.ts 的 mutate 契约改数据，App 负责持久化）：RuleItem / VariantList / RequestSchemeList / RequestSchemeEditor /
                      RequestSchemeModal / FilterListEditor / RuleFiltersModal / StreamFrames / BinaryRuleEditor
    modals/           跨面板共用的弹窗：ModifyData / ImportJson / ImportHar / ExportBackup
    editor/           代码编辑器：CodeEditor（轻量高亮）+ MonacoEditor（完整 Monaco）
    ui/               无业务语义的通用件：AppIcon / ToastHost / GroupPicker
    content/ dnr/     其余入口的页面组件
  utils/             纯逻辑（无 Vue 组件，可被测试直接 import）
    storage/          持久化：storage 门面 / IDB 缓存 / 导入导出 / 备份 / zip
    rules/            应用侧规则逻辑：textKind / binaryKind / har / captured* / responsePlan / ruleCopyPlan /
                      ruleImportPlan / requestSummary / ruleFailures / search / ruleEdits（模型与选择在 packages/rule-engine）
    capture/          捕获链路：bus / types / netObserver / capabilities
    ui/               UI 支撑：skin / theme / toast / sidePanel / pictureInPicture
    i18n.ts           入口；文案在 i18n/en.ts 与 i18n/zh.ts
  styles/
    global.scss       入口（SCSS），只做 @use 汇总，新增分片要同步加一行
    parts/01..16.scss 按域拆分的样式（tokens / main-panel / rules / binary / request-rewrite / ...）
  lib/ajaxInterceptor/  注入页面的拦截引擎（与扩展 UI 无关，保持独立）
```

## 2. 四条规则

**① 按消费者分目录，不按类型分。**
`components/` 顶层原本散落 9 个 `.vue`，看不出谁属于谁。现在 `ui/` 是通用件、`modals/` 是跨面板弹窗、`main/` 与 `unetwork/` 各自成套。新增组件时先问「谁会 import 它」，再决定放哪。

**② 组件自治：一个目录能整体搬走。**
`main/` 与 `unetwork/` 下的组件只依赖 `ui/`、`rules/`、`utils/`，不互相 import。`GroupCard` 不读 storage，只接收 `group` 与只读态、把写操作以事件上抛——这样它可以在别处复用，也容易单独渲染测试。

**③ 纯逻辑进 `utils/` 或同目录 `.ts`，不留在组件里。**
判定标准：**能不能脱离 Vue 独立验证**。
- `utils/rules/filter.ts`、`textKind.ts` 等被 `mock/verify-filters.mjs` 直接 import，80+ 条断言不需要浏览器；
- `unetwork/useRuleBuilder.ts` 是「捕获记录 → 规则」的转换，抽出来后可单测；
- `main/useRuleDrag.ts` 是拖拽状态机（6 个入口函数围绕 2 个 ref），和 App 其余逻辑无耦合。

**④ `.vue` 顶层块顺序：`<template>` → `<script>` → `<style>`。**
同一文件里有多个 `<script>`（如 `<script setup>` + 普通 `<script>`）或多个 `<style>` 时，同类块保持原有相对顺序；块内代码一字不改，块间恰好一个空行。这条由 ESLint 的 `vue/block-order` 强制（`pnpm lint` 报错、`--fix` 自动搬块）；独立工具 `pnpm fmt:sfc` / `pnpm fmt:sfc:check`（`scripts/sort-sfc-blocks.mjs`）结果与此完全一致。

## 2.5 代码风格与保存自动格式化

- **按文件类型分工，互不重叠**：JS / TS / Vue 的唯一格式化器是 **ESLint 9**（flat config：`eslint.config.mjs`，排版规则来自 `@stylistic/eslint-plugin` + `eslint-plugin-vue`）；CSS / SCSS 的唯一格式化器是 **Prettier**（只喂 `src/**/*.scss`，见 `.prettierignore` 与 `pnpm fmt:style`）。两边永远不碰同一类文件，不会打架。
- **样式语言是 SCSS**（`sass` 包，Vite 原生支持）：全局样式在 `src/styles/**/*.scss`（入口 `global.scss` 用 `@use` 汇总，sass 已弃用 `@import`）；组件内样式块必须写 `<style scoped lang="scss">`（`vue/block-lang` 强制，`pnpm lint` 把关）。新样式可直接用嵌套、`&`、变量等 SCSS 语法；已有 CSS 原样合法。
- 核心约定：2 空格缩进、单引号、语句加分号、多行结构带尾逗号、箭头函数单参数也加括号、interface 成员分号结尾、模板缩进 2。
- `src/lib/ajaxInterceptor/` 是 vendored 拦截引擎，ESLint 只跑正确性规则，不套本项目排版风格。
- 命令：`pnpm lint`（检查）/ `pnpm lint:fix`（自动修复）。
- 编辑器：`.vscode/settings.json` 已配好保存时自动 `eslint --fix` + ESLint 作为默认格式化器（需装 `dbaeumer.vscode-eslint` 扩展，`.vscode/extensions.json` 会提示）；非 VS Code 编辑器由 `.editorconfig` 兜底基础风格。
- 现状：存量代码里还有 `no-unused-vars` 与 `no-explicit-any` 警告（组件拆分遗留的死代码 + 拦截器的 `any`），均为 **warn 级，不阻塞 lint 通过**，清理时从 `pnpm lint` 输出倒着删即可。

## 3. 大文件拆分记录

| 原文件 | 行数 | 拆分结果 |
| --- | --- | --- |
| `styles/global.css` | 2228 | → `styles/parts/01..15`（tokens / 主面板 / 编辑器 / 弹窗 / DNR / U-Network / 导入导出 / 滚动条 / 规则行 / 筛选 / 二进制 / 分组选择器 / 代码 token / 窄屏 / 打磨），入口只剩 `@import`。拆分后用脚本比对去注释去空白的字符数：62104 = 62104，零差异 |
| `components/main/App.vue` | 1242 | → 924 + `TopBar.vue`(213) + `GroupCard.vue`(256) + `useRuleDrag.ts`(190) |
| `components/unetwork/App.vue` | 1080 | → 866 + `CaptureToolbar.vue`(150) + `useRuleBuilder.ts`(212) |
| `utils/i18n.ts` | 849 | → 入口 40 行 + `i18n/en.ts`(405) + `i18n/zh.ts`(405)；两侧 key 数量与集合完全一致（399/399），类型检查保证新增文案不会只写一边 |
| `utils/` 26 个平铺文件 | — | → `storage/`(8) + `rules/`(10) + `capture/`(4) + `ui/`(5) + `i18n.ts` |

## 4. 拆分的边界：什么**不**拆

拆太碎同样是负担。以下保持原样：

- `lib/ajaxInterceptor/` 不动：它是注入页面的独立引擎，有自己的 core / interceptors / utils 分层，与扩展 UI 无耦合，按自身职责组织更合理。
- `entrypoints/pageScript.ts`(579) / `content.ts`(462) 不拆：单个注入脚本的生命周期是一体的（安装 hook → 监听消息 → 清理），拆成多文件反而要在模块间传一堆状态。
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
| 最大源文件 | 2228 行（global.css） | 924 行（main/App.vue） |
| 超 800 行的文件 | 4 个 | 0 个 |
| `components/` 顶层散落文件 | 9 个 | 0 个 |
| `utils/` 顶层平铺文件 | 26 个 | 1 个（i18n 入口） |
| 回归 | 10 套件通过 | 全量 runner（纯逻辑 + 浏览器）通过 |
