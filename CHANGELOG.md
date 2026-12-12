## 未发布
1、修复主面板组头/规则行被 naive-ui 默认 `width:100%` 覆盖的问题：组名不再被压成 38px，组开关与 `⋯` 菜单不再被挤出卡片；420px 窄面板下 URL 仍可读
2、修复 `global.css` 里 20 余处非法颜色（`var(--at-surface)2e8` 这类把 `#fff` 前缀替换后残留的值）：10 个分组色、SSE/WS/二进制徽标、状态胶囊恢复正确底色
3、重建设计令牌层：表面 / 边框 / 文字 / 语义色 / 圆角 / 阴影 / 等宽字体，明暗两套变量同构；修复深色模式在宿主侧栏「反相两次」的问题，删除 `filter: invert(1)`，宿主动作条随 `data-at-skin` 换色
4、主面板信息架构重做：两行 90px 工具栏收敛为一行（≤56px），全局开关做成状态 pill，搜索常驻（⌘/Ctrl+K、/、Esc、命中计数），「仅顶层注入 / 非 200 改写 / 语言 / 关于」收进设置 popover，主题切换在独立页 / PiP 内可用
5、组头重做：**分组级折叠**（折叠后只保留组头，规则行全部隐藏，组多时能快速找到下一组）、折叠箭头带旋转态、组名可编辑、规则数与启用数、页面范围 chip（popover）、启用开关、`⋯` 菜单；删除分组进菜单；`⋯` 菜单与全局菜单分别提供「展开 / 折叠本组全部规则」「折叠 / 展开全部分组」
6、规则行重做：方法 + URL + 类型徽标为第一行，匹配方式 + 页面范围 chip + 备注为第二行；删除规则进 `⋯`；编辑入口补 aria-label 与键盘焦点；空响应体、二进制、SSE 行为有明确提示
7、搜索会强制展开命中的折叠规则、组头显示「命中数 / 总数」，0 命中显示独立空态；无规则空态改为图标 + 主次操作 + 说明
8、新增统一图标组件 `AppIcon`（内联 SVG，16px / 1.75 描边），替换 iconfont、emoji 与 ▶ ⏸ ⏹ ◧ ⚙ ⋯ − ✎ ≡ ⧉ 💾 ? 等文本符号；删除 iconfont 字体资源与 manifest 里的 3 个字体条目
9、宿主侧栏动作条重做：品牌 + 拦截 pill + 缩放 / 画中画 / 主题 / DNR / 新标签页 / 讨论区 / 关闭；迷你态（180px）自动隐藏次要按钮；宽度改为 `min(580px, 100vw)`
10、U-Network 工具栏 / 筛选栏 / 空态 / 表格 / 请求抽屉统一视觉：录制按钮带文字与状态、筛选可一键清除、表头与抽屉字段全部 i18n、Name 列等宽路径 + host、行高 28、抽屉头部显示方法 / URL / 状态并可一键加为规则
11、U-Network 单条「加为规则」不再用 `window.prompt` 输入分组序号：多个分组时弹出分组选择器；新增 `data-testid` 稳定测试锚点
12、DNR 页头重做：标题 + 说明 + 保存主按钮 + 保存状态点（已保存 / 保存中 / 未保存 / 失败）+ 帮助 + 示例 + 格式化 + 主题 + PiP；Monaco 工具栏图标化
13、编辑弹窗中英混排清理：标题 / 页签 / 状态码 / 文件选择 / SSE 行为 / WS/BIN 提示 / 按钮全部 i18n；接上 ⌘S 保存；关闭 minimap
14、导入弹窗统一 dropzone / 文件名 chip / 警告色；HAR 预览表头 i18n；新增 `AppIcon` 上传图标
15、新增轻量 toast（替代 `window.alert`）与设置文件导出入口；`＋ 添加分组` 改为直接新建，导入 / 导出 / DNR / 新标签页收进 `⋯` 菜单
16、新增 `mock/capture-ui.mjs` + `pnpm capture:ui`：真实扩展、多尺寸、明暗色、侧栏、弹窗、U-Network、DNR 截图；新增 `pnpm test:layout`；测试选择器改用 `data-testid`，适配 i18n
17、新增 `docs/ui-ux-refresh.md`：审计证据、设计原则、分步方案与验收标准
18、修复 Document PiP（独立窗口）把宿主页全部样式表抄进 PiP 的问题：站点自己的 `html/body` 规则（如 `min-width: 980px`）会把 iframe 撑到窗口之外，表现为右对齐的工具栏按钮、组头开关、暂停条「恢复」按钮全部消失、内容区高度异常；现在 PiP 文档只注入「铺满 + 不滚动」几行样式，iframe 严格等于窗口尺寸
19、PiP 形态判定不再依赖 postMessage（iframe 跨文档移动会重新加载，消息必然抢跑）：改为给 URL 带上 `?pip=1`，重载后主面板自己进入独立窗口形态（显示品牌 / 总开关 / 主题）；`verify-layout` 增加 PiP 回归断言（iframe = 窗口尺寸、URL 带 pip=1、没有搬宿主样式）
20、规则行重做：收起态只展示「方法 + 捕获时的完整路径（含查询串）+ 别名」，URL / 备注不再占用输入框；其余匹配信息收进「筛选」大列表（协议 / 方法 / URL / header / query / body / status × 等于 / 不等于 / 包含 / 不包含 / 大于 / 小于 / 正则），支持 jq 风格 `a.b[0].c` 取值与 AND / OR 组合，正则写错时禁止保存
21、组规则：分组支持「页面范围正则 + 组级筛选」，与 pageScript 共用同一份 `groupMatchesPage` 实现；未匹配当前页面的分组默认不显示，顶部按钮可切换显示（只读：组名 / 开关 / 添加 / 菜单全部禁用，虚线样式区分）
22、规则 item 支持拖拽：组内排序、拖到其他分组（含拖到分组空白处追加）、按住 Alt / ⌘ / Ctrl 拖拽复制；只读分组拒绝拖入；`⋯` 菜单补齐上移 / 下移 / 置顶 / 置底 / 复制规则
23、二进制规则与文本规则分流：行头显示圆形「2」标记与 BIN 徽标；展开后是上传区（拖放 / 选择文件）而不是编辑框，按图片 / 视频 / 音频 / PDF / 压缩包给出对应预览，文件存 IndexedDB；复制规则时连 Blob 一起复制，删除前检查是否还有其它规则引用同一 key
24、文本规则按类型区分 SSE / WebSocket / 文本 / JS / JSON（含 HTML / XML / CSS / Markdown）：不同着色与语言模式，SSE / WS 额外提供帧预览与「规范帧」格式化，编辑弹窗里同样按类型切换编辑器或上传区
25、U-Network 录制不再依赖拦截开关：点「开始录制」立即生效（不需要刷新页面），录制意愿写入 `ajaxToolsCaptureOn`，面板重开 / 页面刷新后自动恢复；`pageScript` 在「拦截开关或录制开关任一开启」时保持引擎运行
26、侧栏开关统一：U-Network 工具栏按钮与扩展图标都按「当前是否可见」取反（`utils/sidePanel.ts#nextIframeVisible` 是唯一决策点），提示文案随状态变化；此前图标入口写死 `visible: true`，第二次点击关不掉
27、导入到分组：新增 `GroupPicker`（已有分组下拉 + 「＋ 新建分组」+ 就地命名），规则 JSON / HAR / U-Network 单条与批量添加统一复用；单条添加不再依赖分组数量判断，一律先选目标分组
28、新增回归：`pnpm test:filters`（约 80 条纯逻辑断言：取值 / 关系矩阵 / 组合 / 组范围 / 文本类型 / 二进制类型 / 侧栏开关 / URL 匹配）与 `pnpm test:sidebar`（浏览器端：行头、筛选、类型与格式化、组内与跨组拖拽、Alt 复制、菜单复制、未匹配分组只读、二进制上传与预览、录制即时生效、侧栏二次点击关闭、导入到已有 / 新建分组）；测试里的扩展 ID 改为从 service worker URL 取，不再写死
29、新增 `docs/sidebar-network-redesign.md`：9 条需求到实现的映射、数据模型、视觉与交互规格、测试矩阵与已知取舍

30、规则行视觉重做：收起态单行「方法徽标 · 完整路径（含查询串）· 别名（竖线分隔、最大 26%）· 筛选计数 · 类型胶囊 · 开关 · 菜单」，行高 34px；拖拽把手默认 28% 不透明、行 hover 升到 80%；展开态行背景转 surface-2 + 左侧 2px 强调色内阴影；禁用态整行降饱和
31、未匹配分组视觉重做：从「整体降透明度 + 灰虚线」（组名对比度掉到 3:1 以下、读起来像数据损坏）改为琥珀色语义——组头 amber-soft 底 + 琥珀竖条 + 虚线边框 + 「未匹配 · 只读」徽标，组名保持 text-2 可读，只读开关降到 55% 不透明且禁用
32、二进制规则只保留圆形「2」标记，去掉重复的 BIN 文字徽标；筛选弹窗加宽到 880px 并收紧内边距，条件行（字段 / key / 关系 / 值）不再挤到换行；空态卡片从 1120px 收回到 560px
33、修复 `global.css` 在追加样式时被整文件覆盖截断的问题（113 行样式丢失、文件末尾断在半截规则上，表现为规则行竖排居中、所有徽标无样式）；改为独立文件 + `cat >>` 追加，并在追加后校验花括号配平
34、新增 `docs/sidebar-visual-interaction.md`：设计定位、规则行/未匹配分组/拖拽/类型与二进制/空态的视觉与交互规格、无障碍与动效约定、验收清单，附 8 张实拍截图（明暗两套 + 窄侧栏 + 拖拽 + 只读 + 二进制 + 筛选弹窗 + 空态）
35、新增 `pnpm test:all`（`mock/run-all.mjs`）：10 个套件串行执行并汇总，每套件独立计时与结果；此前并行跑多个浏览器套件会抢同一端口与同一扩展加载目录，表现为「某几个套件莫名崩溃、单独跑又全过」的假失败。各套件端口同时改为可用 `PORT` 环境变量覆盖（默认值不变）
36、runner 摘要输出先剥离 ANSI 颜色码：e2e 用 chalk 打印，带码的正则匹配不到 `pass 140` 这类摘要，汇总行会显示「无摘要」
37、拆分 `styles/global.css`（2228 行）为 `styles/parts/01..15`，按域分为 tokens / 主面板 / 编辑器 / 弹窗 / DNR / U-Network / 导入导出 / 滚动条 / 规则行 / 筛选 / 二进制 / 分组选择器 / 代码 token / 窄屏 / 打磨；`global.css` 只保留 `@import`。拆分后用脚本比对去注释去空白的字符数（62104 = 62104），样式零差异
38、重排 `components/`：顶层 9 个散落文件归入 `ui/`（AppIcon / ToastHost / GroupPicker）、`editor/`（CodeEditor / MonacoEditor）、`modals/`（ModifyData / ImportJson / ImportHar / ExportBackup），顶层不再有散落组件
39、重排 `utils/`：26 个平铺文件按域归入 `storage/`(8) / `rules/`(10) / `capture/`(4) / `ui/`(5)，顶层只留 `i18n.ts` 入口
40、拆分 `main/App.vue`（1242 → 924 行）：抽出 `TopBar.vue`（顶部工具栏，213 行）、`GroupCard.vue`（分组卡片，256 行）、`useRuleDrag.ts`（拖拽状态机，190 行）。`GroupCard` 不读 storage，只接收分组数据与只读态、写操作以事件上抛，可整体搬走复用
41、拆分 `unetwork/App.vue`（1080 → 866 行）：抽出 `CaptureToolbar.vue`（动作栏 + 筛选条，150 行）、`useRuleBuilder.ts`（捕获记录 → 规则的转换与落库，212 行）
42、拆分 `utils/i18n.ts`（849 行）为入口 + `i18n/en.ts` + `i18n/zh.ts`；两侧 key 数量与集合完全一致（399/399），类型检查保证新增文案不会只写一边
43、新增 `docs/project-structure.md`：分层约定、「按消费者分目录 / 组件自治 / 纯逻辑进 utils」三条规则、大文件拆分记录、**什么不该拆**的边界（拦截引擎、注入脚本、拦截器保持原样），以及本次拆分踩到的两个只在真实渲染时暴露的坑
44、修复拆分引入的两处渲染缺陷：`GroupCard` 用了 naive-ui 全局组件却未 import（`createApp().use(naive)` 只在 App 作用域注册），整块渲染成未知元素；`RuleItem` 的 `open-editor` 事件不带参数，`GroupCard` 按 `item` 转发导致 `indexOf(undefined) === -1`，编辑器打不开。两者 `vue-tsc` 与构建均通过，只有真实渲染才暴露
45、修复未匹配分组被整体锁死：`isGroupReadOnly()` 把「当前页不匹配」当成了「无权限」，改名、页面范围、组规则、开关、`⋯` 菜单（含删除）、加规则、拖拽全部被禁用。现在 `GroupCard` 把 `unmatched`（仅视觉标记）与 `readOnly`（真正的锁定）拆成两个独立 prop，未匹配组的所有操作全部放开，琥珀底色 + 「当前页不匹配」徽标只表达状态
46、组匹配收窄为纯 URL 维度：新增 `host` / `path` / `hash` 字段，移除 `method` / `header` / `body` / `status`。原先这几个字段虽然可选，但 `groupMatchesPage` 传入的是写死的 `{ method:'GET', protocol:'http' }`，选了永远不可能命中——属于会误导人的死选项。老数据里的非页面字段读取时由 `sanitizePageFilters` 剔除，不会把整组藏起来
47、新增关系运算「开头是 / 结尾是 / 存在 / 不存在」：`path` 前缀匹配避免「包含」误伤（`/order/` 不会命中 `/my-order/`）；`query` 的存在性判断用于 `?debug` 这类无值参数。存在性关系不渲染值输入框
48、页面范围弹层合并：条件列表为主，整串 URL 正则降级为「高级」折叠项，避免两套语义并存
49、**响应变体**：一条 URL 现在可以有 N 个响应变体，按顺序取第一个条件满足的生效，无条件的变体是兜底。条件从规则级下沉到变体级，同一接口按参数返回不同结果不必再复制多条规则
50、数据模型新增 `ResponseVariant`（条件 / 响应体 / 类型 / 响应头 / 状态码 / 二进制引用 / 启停）。采用**读时归一化**而非一次性迁移：`normalizeRule()` 把老数据的扁平字段包装成 `responses[0]`，老数据零迁移即可用，写回时同步镜像扁平字段供旧路径读取——避免批量改写 storage 带来的不可逆风险
51、引擎侧 `applyVariant()`：命中规则后挑选变体，把变体字段铺回规则对象，下游（流 mock / 二进制 / 响应体 / 状态码）一行未改，避免漏改某条链路
52、新增 `VariantList.vue`：每个变体独立显示名称、条件胶囊、类型下拉、启停开关、`⋯` 菜单（复制 / 上移 / 下移 / 删除），响应头与状态码在变体底部。行头改为「N 响应」胶囊，多变体且类型不同时显示 `MIX`
53、**修复二进制切不回去**：类型下拉过去只在「非二进制」分支渲染，一旦切成二进制就永久卡死，没有任何入口能改回 JSON/SSE。现在类型下拉常驻在每个变体头部，二进制变体也能直接切回；切换时清空二进制引用，并检查 IDB 记录是否还有别处引用才删除，避免孤儿 blob
54、新增 `mock/verify-unmatched-editable.mjs`（16 项）与 `mock/verify-variants.mjs`（14 项）两个回归套件，接入 `pnpm test:all`；全量 12 套件通过
55、**修复 URL 与别名无法修改**：两者原本埋在弹窗的「筛选」标签页里，而弹窗默认停在「响应」页，用户改 URL 得先猜到去筛选页找——实际用起来就是「不能改」。现在行头的路径与别名改为**就地可编辑**（点击即输入，回车/失焦提交，Esc 取消），视觉上仍是文本，聚焦才显出边框
56、弹窗顶部新增标识栏：别名 + 匹配 URL 直接可改，不再需要切标签页；「筛选」页里的重复字段移除，避免两处都能改造成不一致
57、行头路径优先展示 `sourceUrl`（捕获时的完整 URL，带查询串）；用户改过 `request` 后自动清空 `sourceUrl`，回落到手写值——否则改完 URL 行头还显示旧路径，看起来像没生效
58、新增 `mock/verify-inline-edit.mjs`（13 项）与 `mock/verify-identity.mjs`（12 项）：覆盖就地编辑落库、`requestDes` 旧字段同步、Esc 取消不写库、点击输入框不误触折叠。全量 14 套件通过
59、**拆分变体编辑器**：点变体铅笔进入的弹窗只含变体字段（条件 / 响应体 / 响应头 / 状态码 / 类型）。此前复用规则弹窗，URL、别名、匹配方式、页面范围、替换 URL、请求体全堆在里面，同一条 URL 下所有变体共享这些字段，在变体编辑器里改它们是概念错位
60、**响应头改多行自动换行**：单行输入框换成 textarea + `field-sizing: content`，初始渲染即按内容撑高（最多 6 行）。修掉原 `.at-variant-headers` 的固定 `height: 22px`——它会压制自动增高
61、**修复 SSE 捕获不稳定**（三个独立根因）：① 非流式 SSE 事件没带 `connectionId`，分组键退化成纯 URL，与流式路径分成两组；② CRLF 归一化按 chunk 单独做，`\r` 与 `\n` 跨 chunk 时边界找不到导致丢帧/乱序；③ 只有 `open`/`error` 控制事件的连接会建出空组
62、**修复响应头覆写完全不生效**：`getResponseHeader` 直接透传真实 XHR（mock 时真实请求没发出，永远拿 `null`），且 `response()` 阶段从不处理 `matched.headers`。现在 wrapper 上放合成结果，读取时优先用它
63、**修复空状态文字竖排**：`.un-stream-empty` 有重复定义，后一份 `display:flex` 覆盖了前一份；文字块又被 `.un-empty-icon`（`width:44px;height:44px`）命中，长中文被压成一列
64、**修复行头 URL 与别名无法修改**：两者埋在弹窗「筛选」标签页里，而弹窗默认停在「响应」页。现在行头就地可编辑（回车/失焦提交，Esc 取消），弹窗顶部也有标识栏
65、**响应体函数补齐请求上下文**：`args` 新增 `url`（完整含查询串）与 `headers`（归一化小写键，大小写不敏感查找）。此前只有 method / query / body / originalResponse，拿不到 URL 和请求头
66、**修复 `return null` 静默失效**：`if (returnText)` 把 `null`/`0`/`''` 当成「没返回」，回落成函数源码字符串。改用 `!== undefined` 判断
67、新增 `docs/headers-semantics.md`：记录 `rule.headers`（请求头覆写）与 `variant.responseHeaders`（响应头覆写）的语义歧义，按决定只留文档说明、不动存量数据
68、新增 6 个测试套件：`verify-response-headers`（2 项）、`verify-fn-args`（9 项）、`verify-sse`（2 项）、`verify-variant-editor`（15 项）、`verify-identity`（13 项）、`verify-inline-edit`（13 项）。全量 18 套件 210s 通过
69、统一 `.vue` 顶层块顺序为 `<template>` → `<script>` → `<style>`（此前 25 个文件全部是 `<script>` 在前）：新增 `scripts/sort-sfc-blocks.mjs` 与 `pnpm fmt:sfc` / `pnpm fmt:sfc:check`，脚本只搬块不动块内代码，同类块保持相对顺序；约定写入 `docs/project-structure.md`，本次 25 个文件纯位置调整，`vue-tsc` 与 `pnpm build` 均通过

70、接入 ESLint 9（flat config）+ @stylistic + eslint-plugin-vue + @vue/eslint-config-typescript：`pnpm lint` / `pnpm lint:fix`；全量 `--fix` 统一 65 个文件的排版（2 空格 / 单引号 / 分号 / 尾逗号 / 箭头括号），SFC 块顺序由 `vue/block-order` 强制；`.vscode/settings.json` 配好保存自动格式化（ESLint 为唯一格式化器，不引入 Prettier）；顺手清掉拆分遗留的 20 处死导入与 mock 死变量。存量 unused-vars / any 保持 warn 作清理清单，`vue-tsc`、`pnpm build`、`pnpm fmt:sfc:check` 全绿

71、接入 SCSS：`sass` 编译进 Vite（WXT 零配置支持），`src/styles/` 16 个 `.css` 全量改名 `.scss` 并切到 `@use` 汇总（sass 已弃用 `@import`）；`pnpm fmt:style` = Prettier 只管样式，`pnpm lint` = ESLint 9 唯一管脚本与模板

72、**修复变体分流整体失效（P0）**：`normalizeRule` 把老数据的兜底放在 `responses[0]`，而「添加变体」把新行 push 到数组末尾，`pickVariant` 又是「遇到第一个无条件变体就返回」——三者叠加导致**任何规则的第 2..N 号条件变体永远不可达**，分流功能实际是死的（`docs/assets/sidebar-ui/variants-light.png` 那张截图正是这个死局）。现在 `pickVariant` 先扫条件变体、最后才取兜底，`normalizeRule` 把无条件变体稳定分区到末尾，新行插在兜底之前。回归断言：`verify-filters` [10]「兜底在数组开头也不吞掉条件变体」
73、**兜底成为结构约束**：一条规则只有一个兜底 = 响应表最后一行，不可删除、不可移动、不可带条件；UI 用「不渲染该项」表达而不是 disabled 置灰（置灰读起来像 bug）。兜底响应体留空 = 放行真实请求。新建的条件行自带一条恒不命中的占位条件，避免「刚加的行无条件且空」把已有 mock 顶掉
74、**响应表成为唯一真相**：删除 `flattenRule()`（变体→扁平的单向镜像）。它正是「弹窗里改响应体、toast 报保存成功、运行时毫无变化」的成因——显示取自镜像、写入不回流。扁平字段退回「老数据的读取入口」，只读不写
75、**规则弹窗从 4 个页签改成 0 页签「匹配与请求」**：响应页签删除（真相在变体表）、筛选页签拆开（匹配方式跟着 URL 走、条件大列表进 ⚙ 弹层、页面范围降为弹层里的「高级」折叠项）、请求与请求体合并成「▸ 真实请求改写」折叠区。页签存在的根因不是结构而是命名撞车：变体铅笔的 tooltip 也叫「编辑规则」，两个同名入口打开完全不同的界面
76、**修复 `headers` 字段串味**：`rule.headers` 曾被请求阶段与响应阶段同时读，且 `applyVariant` 把变体的 `responseHeaders` 铺进同一个字段——结果是**变体配的响应头会被当作请求头发给真实服务端**，而两边要求的格式互斥（请求头走 `JSON.parse`，响应头按 `k: v` 解析）。现在两条路径彻底分开；老数据按格式判别意图归位（`k: v` → 兜底变体的响应头，JSON → 留在请求头），不写迁移脚本
77、**修复规则级状态码隐形生效**：`variant.statusCode || rule.replacementStatusCode` 让一个没有任何入口能编辑的字段继续参与求值。现在归一化时搬进兜底变体，引擎只认变体
78、**接通行头 ⚙ 筛选入口**：`RuleItem` 声明了 `open-filters` 事件却从未 emit，导致已经写好的 `RuleFiltersModal` 整条链路是死代码、规则级筛选唯一的入口是那个静默失效的页签。现在行头常驻筛选胶囊（有条件时高亮 + 计数），行头与弹窗两个入口打开同一个编辑器
79、**修复 SSE「发完保持连接」全 UI 不可达**：唯一开关在失效的响应页签里；行头那套「点徽标即切」的 5 个函数全部无接线；变体编辑器只有 ref 和保存链路、模板里没放控件。现在开关落在变体行与变体编辑器两处
80、**变体条件去掉 `status` 字段**：变体在请求阶段求值，那时拿不到状态码，配了就是恒不命中或恒命中——是能配出来、但永远错的选项。存量里的这类行由归一化剔除；`status` 只在规则级筛选可用（那里在响应阶段单独判）
81、**侧栏视觉收口**：行头密度兑现 34px（`.ajax-tools-iframe-body .n-collapse-item .n-collapse-item__header` 的特异性 0,3,0 一直压着规则行的 0,2,0，实测 43px）；响应序号去圆圈去绿底、改 1px 左轨 + 末行 6px 横帽（三处绿读起来是 stepper，与「命中即停」相反）；兜底去绿改中性虚线；「否则」连接线；二进制徽标从圆形「2」改成 BIN（两个像计数的徽标并排必混淆）
82、**浅色主题次要文字达标**：`--at-muted` `#8a92a3` → `#6b7484`（白底 3.12:1 → 4.71:1）。它承担别名、所有提示语、计数与 placeholder，此前 `docs/sidebar-visual-interaction.md` 声称的「次要信息 ≥ 4.5:1」在浅色下是假的；深色同位一直合格
83、**禁用态不再用 opacity**：`.at-variant.is-off` 的 `opacity: .62` 会把 4.5:1 的文字拉到 2.7:1，且整块看起来像没加载完；改为文字降档 + 左 2px 灰条 + 色点转灰。输入框描边提到 `--at-border-strong`，让「哪个框能打字」看得出来
84、**命中区扩到 24×24**：18–19px 的筛选胶囊 / 条件编辑 / 类型下拉用伪元素撑开可点区域（视觉尺寸不变）；`n-radio` 的「全部/任一」同理。窄屏下筛选胶囊改为常显——它是被埋掉的正门，不该 hover 才出现
85、**变体内联编辑器 104px → 132px**：104px 满打满算 4.8 行，且格式化按钮压在第一条有效行右端（`rule-modal-tabs.png` 里贴着代码尾部那个红色小方块其实是 Monaco 横向滚动条 thumb，被读成错误标记）
86、清理重构遗留的死代码：`App.vue` 里 9 个无接线函数（`applyBinary` / `clearBinary` / `onRuleTypeChange` / `onRuleResponseFormat` / `ruleKind` 一族）+ `onRuleFieldChangeRaw` / `interfaceDropdownItems` / `onInterfaceSelect` / `mainMenuItems` / `isGroupEnabled` / `onInterfaceMove`、`VariantEditorModal` 的 `onTypeSelect`，以及 `editingVariant` 这个路由 hack（变体编辑器点「取消」不清状态，之后从 ⋯ 保存会命中陈旧分支、把规则弹窗的值写进那个变体的 conditions）
87、`verify-filters` 补齐变体语义断言（兜底重排、幂等、status 清洗、老数据状态码与响应头搬迁）；`verify-sidebar` / `verify-variants` / `verify-identity` / `verify-json` 按新结构更新（响应体编辑入口从规则弹窗改到变体铅笔，兜底行断言从「删除项被禁用」改成「不存在删除项」）
88、**修复归一化把侧栏卡死**：`normalizeRule()` 里 `variant.conditions = sanitizeConditions(...)` 每次都赋**新数组**，而它在 `RuleItem` 的 `variants` computed 内被调用——computed 里写响应式属性 = 触发失效 = 重算 = 再写，主线程死循环，表现为 `main.html` 连 `DOMContentLoaded` 都不触发、除纯逻辑套件外全部浏览器套件统一超时（第一轮全量就是这样炸的）。现在只在「真的剔除了行 / 顺序真的变了」时才写，`verify-filters` 加两条引用同一性断言当回归锁
89、**修复 420 窄栏两处不可用**（截图验收时发现）：① 变体行头部溢出，最右边的 `⋯` 菜单被裁成一个点、点击目标直接消失 —— 兜底标签在窄档收成只剩锁图标（文案进 `title` / `aria-label`），并压缩间距与类型下拉宽度；② `.at-type-chip { display: none }` 把类型整个藏掉，窄栏里完全看不出哪条是 SSE / WS / 二进制，而这些恰恰改变了 mock 行为 —— 改成收字号而不是隐藏
90、**修复变体 foot 标签跑到输入框下方**：`.at-variant-headers-wrap` / `.at-variant-status-wrap` 两个类**根本没有样式**，于是「响应头」标签与多行 textarea 走基线对齐，而多行 textarea 的基线是它的最后一行 —— 标签被顶到框下沿外侧，看起来像漏排版。补成 label 在字段上方的列布局
91、**修掉误导性的变体条件空态文案**：`FilterListEditor` 复用规则级那句「没有附加条件：仅按路径匹配。」，但用在变体上是错的（变体无条件 = 永远命中的兜底，与路径匹配无关）。新增 `emptyText` prop，两个变体入口改传「无条件：这条响应永远命中（兜底）。」
92、**规则选择改成 nginx 式「精确命中优先」**：一个请求命中多条规则时，不再单纯取列表第一条，而是 **URL 匹配方式越精确越优先**（`等于 > 正则 > 包含 > 不等于 > 不包含`），同精确度才回到列表顺序取第一条（与旧的 `find` 行为一致）。判定从 `pageScript` 抽成纯函数 `utils/rules/select.ts`（`ruleMatchesContext` / `ruleSpecificity` / `selectRule`），可在 Node 里测；`verify-filters` 新增 [11] 九条断言覆盖「eq 压过排在它前面的 contains」「ncontains 不抢 contains」「关掉/方法不符的规则不参与选择」等。弹窗里匹配方式下拉**按精确度从高到低排列**，列表本身就在说明这条规则
93、**只在 URL 维度做精确优先，不给条件打「特异性分」**：nginx 的「最长前缀优先」成立是因为所有 location 都在同一个维度（URI 前缀）上，长度是那个维度上的单调量。规则的其余条件是异构维度（`query.id=999` 与 `path starts /order` 谁更具体没有可比答案），拿条件数量当特异性代理会选错——实测反例：3 个弱条件（GET + fetch + header 存在）会压过 1 个精确特例（`query.id=999`）；而 `conditionMode=any` 下条件越多反而越宽，方向是反的。所以变体之间仍是顺序优先，这也是 nginx 自己在正则 location 上做的同一个选择
94、删掉「兜底必须在最后」的 4 项死 UI：`normalizeRule` 现在自动分区 + 归并多兜底，「无条件却不在最后」这个状态恒不成立（4 组存量形态实测 stray 行数 = 0），于是琥珀警告条 `.at-variant-warn`、「移到底部」按钮、`move-end → move-variant-end → rule-move-variant-end` 整条事件链、`unconditionalWarn` 文案全部永远不会触发，一并移除（含对应 SCSS 块）。兜底位置自由这件事引擎早就保证了（`pickVariant` 先扫条件行、最后取兜底），UI 把它渲染在最后只是为了视觉叙事
95、**变体条件编辑器恢复浮层并修好几何**：naive 2.45 的 `n-popover` **没有** `x-offset` / `y-offset`（只有 `placement` / `width` / `flip`），写死 `width: 640px` 会在 580 侧栏里溢出 iframe（最右边的删除按钮被裁掉），交给 `flip` 又会翻到视口左侧（实测 x = -85）。现在打开时实测触发点位置、在「右展开 / 左展开」里选更宽的一侧并据此算宽度，338 / 420 / 580 / 1046 四档实测均不越界；条件行宽度由容器查询决定单行或两行（`@container max-width:300px`），不再把删除按钮推出面板
96、**条件面板控件降到 naive 最小档**：浮层里的条件行原本是 `size="small"`（44px 高 / 14px 字），比被它盖住的响应体还抢眼；`FilterListEditor` 在 `compact` 下改用 `tiny`（24px 高 / 11px 字），标题 11px 不加粗、说明 10.5px 弱化
97、**修复「只改请求」类规则被误判为未配置而整条失效**：为挡「老数据 push 的无条件空行抢兜底位」而要求兜底「必须有内容」，连带把「只改 URL / 方法 / 头 / 体」「只把 404 伪造成 200」这些响应体留空的规则一起判成未配置（`e2e` 140 → 129，request 改写全灭）。改为两轮判定：先取最后一个「有内容」的无条件行，全都没有内容时退回最后一个无条件行；`effectiveFallbackId` 与 `pickVariant` 同源
98、`docs/response-variants.md` 补齐：§1 改写兜底钉底的 bug 复盘、§7 规则选择精确优先（含为什么不给条件打分）、§8 两层条件分工表（规则级「什么时候管」/ 变体级「什么时候返回」，各自对应引擎的真实阶段，不合并的理由逐条写明）、§9 弹窗 0 页签决策

99、**修复变体编辑器丢失响应体**：`VariantEditorModal` 监听的是 `@update:text`，而 `MonacoEditor` 只 emit `didChangeContent` —— 事件名不匹配，在弹窗里改的响应体从未进入组件状态，保存时落的是打开时的旧值。表现是「改了、点了保存、没有报错，内容悄悄回到原样」，`vue-tsc` / eslint / build 全都发现不了（模板事件名不参与类型检查）
100、**修复备份丢掉全部变体二进制**：`utils/storage/backup.ts` 收集二进制引用时只读规则的扁平字段 `rule.binaryKey`，而响应变体改造之后引用挂在变体上（`responses[].binaryKey`）—— 新数据的二进制全都导不出来，恢复后变体只剩一个空引用，表现是「备份明显变小、恢复后二进制变空白」。现在统一走 `binaryKeysOf()`（扁平字段 + 全部变体 + 去重）
101、**修复就地编辑 URL 弄坏精确匹配规则**：行头为了好看把 URL 简化成 `pathname + search`，就地编辑却把这个简化值写回 `request`。对 `contains` 类无害，对 `eq` / `neq`（完整 URL 相等）与 `regex`（存的是模式串）是错的：eq 的 `https://api.x/v1/order?id=7` 被写成 `/v1/order?id=7` 后永不相等；regex 过一遍 `new URL()` 变成 `/.x/.com/v1/.*`，模式当场报废。新增 `pathLikeMatch`：非「包含」类原样显示、原样提交，所见即所存
102、修复组级筛选「添加」造出死行：`addRow` 里写的是 `props.pageScope ? 'url' : 'url'`，两个分支同为 `url`，而 `pageScope` 白名单不含 `url` —— 新建分组加一条条件，字段下拉显示空白、提交后被 `sanitizePageFilters` 整条丢弃，用户以为加了其实没加。默认字段改为取白名单第一项，关系取该字段的第一种可用运算（`url` 的默认 `contains` 在页面范围里并不合法）
103、修复非法状态码把页面打挂：状态码是用户手打的字符串，引擎直接 `Number(...)` 赋给 `response.status` —— 填 `abc` 得 NaN、填一半的 `1` 得 1、填 `999` 得 999，页面拿到非法响应状态（fetch 抛错 / 白屏），面板里却毫无异常。新增 `utils/rules/status.ts` 作为唯一判定（仅 100–599 整数有效，否则视为「不改」），引擎与输入框共用；UI 侧标红提示，不再静默
104、**修复「任意匹配」下的状态码条件永远不命中**：status 只在响应阶段才拿得到，而规则匹配发生在请求阶段，于是 `filterMode:'any'` + 一条 status 条件的规则永远不成立 —— 一个可达分支被静默吃掉。改为两阶段判定：`select.ts` 新增 `defersToStatus` / `filtersPassAtResponse` / `evaluateRuleMatch`，请求阶段先「观望」，拿到响应后复核并**重新选规则**，因此观望失败不会让另一条本来能用的规则一起失效
105、修复搜索快捷键全部失效：`searchRef` 声明了却没绑到任何元素，⌘/Ctrl+K 与 `/` 聚焦的是 undefined，Esc 也没有监听。现在 `TopBar` 暴露 `focusSearch()`、`App.vue` 绑定 `topbarRef`，Esc 清空搜索
106、修复独立面板页匹配到错误的分组：原本把 `document.referrer` 当页面 URL 用，「页面范围」于是按一个不相干的来源地址判定 —— 该显示的分组不显示、不该显示的全出来。改用写入 storage 的 `ajaxToolsPageUrl`（由注入侧随状态同步），取值顺序与 PiP 保持一致
107、修复 HAR / JSON 导入无法用键盘完成：拖放区的 `input[type=file]` 是 `display:none`，Tab 直接跳过整块，键盘用户既进不去也不知道焦点在哪。改成「视觉隐藏但可聚焦」，并用 `:has()` 把焦点环画在拖放区上
108、U-Network「加为规则」不再弹原生 `window.confirm` 问是否重复：重复判断改成组选择器里的行内提示，一步完成、不被系统弹窗打断；文案同步说清真实规则（更精确的 URL 优先，精确度相同取列表靠前的一条）
109、画中画按钮按能力显示：新增 `supportsDocumentPip()`，不支持 Document PiP 的环境不再出现一个点了只会弹 `alert` 的按钮；`popupWindow` 返回成功与否并吞掉异常，`content.ts` 里的 `alert` 移除
110、storage 写入加 250ms 防抖：每次编辑都全量写 `ajaxDataList` + 设置，连续编辑 / 拖拽时是明显的写放大。现在合并写入，并在 `visibilitychange(hidden)`、`pagehide`、组件卸载时强制落盘；`localPersistCount` 在排程时就自增，避免一次外部写入盖掉编辑中的状态
111、导入设置时不再静默丢弃不认识的 key：`parseSettingsFile` 返回的 `ignored` 之前被扔掉（连文案 label 都写好了却没用上），现在提示「已忽略 N 项」；顺带给这次调用补上 try/catch（文件损坏时它会抛）
112、亮色主题对比度全面达到 WCAG AA：`--at-muted`、accent 系列与绿/琥珀/红/青四个语义色原本正文级只有 3.1–3.9，`--at-accent` 从 `#2080f0` 调到 `#1266d8`；新增 `--at-on-accent` 替换写在 accent 填充上的硬编码白字（深色 `#5a9dff` + 白字仅 2.73，现在 6.3）
113、**修复 naive-ui 组件与 CSS 变量各用一套主题**：`utils/ui/theme.ts` 的 `themeOverrides` 是静态对象，深色下按钮/输入框仍是亮色的 `#2080f0`，而 CSS 已经换成 `#5a9dff` —— 同一个界面出现两种蓝。改为 `computed(isDark)`，并补齐 hover / pressed 与 naive 要求的 `*ColorSuppl`
114、方法徽标（GET/POST/PUT/DELETE）、10 个分组色、代码高亮 token 全部改为令牌驱动，删掉 `06-unetwork.scss` / `02-main-panel.scss` / `13-code-tokens.scss` 里 8 处重复的深色覆盖；分组色只在深色下不达 WCAG 1.4.11 3:1 的两只（geekblue / purple）单独校正
115、`NetworkCharts.vue` 补齐深色适配：原本一处覆盖都没有（内联 `#` 色值 + SVG 属性），状态分布与时间线在深色下几乎看不见。改为消费 `var(--at-*)`，SVG 走新的 `.un-svg-stop` / `.un-svg-line` / `.un-svg-empty` 类
116、修复 Safari 下变体的响应头输入框只显示一行：该 `<textarea rows="1">` 依赖 `field-sizing: content` 自适应，Safari 不支持，内容换行后看不见也调不出来。加 `@supports not (field-sizing: content)` 的最小高度兜底（其余 `rows≥2` 的站点无需处理）
117、收掉规则卡片底部约 16px 的死白边：`.at-rule-body` 的内边距与 `content-inner` 的间距叠加出来的
118、清理死代码：`netObserver.ts` 的 `resetNetObserverState`（`pending` 本身已有容量上限 + 过期清理）、`FilterListEditor.vue` 里只为声明组件名的第二个 `<script>` 块
119、回归补强：`verify-backup.mjs` 新增「只挂在变体上的二进制」全链路（导出计数 → 恢复 → IDB 字节数 → 真实请求返回 3 字节），`verify-variant-editor.mjs` 新增「在 Monaco 里改响应体并保存」断言 —— 正好守住上面两个 P0：此前 `vue-tsc` + build + lint 全绿，数据照样丢
120、**响应变体全屏编辑器**：内联正文右上角新增「放大编辑」，变体铅笔与放大入口都进入铺满视口的全屏工作台；条件 / 响应头 / 状态码收成可展开摘要，Monaco 吃满剩余高度，底部保存按钮固定。`⌘/Ctrl + Enter` 保存、Esc 关闭，存在未保存修改时先确认；标题栏 X 与取消按钮走同一套确认，避免误关丢内容
121、规则弹窗标题「匹配与请求」改为「规则设置」：它只负责匹配、筛选、请求头覆写与请求改写，响应仍归变体编辑器；全屏只用于长正文编辑，不给短表单增加全屏负担
122、修复迷你态点击关闭偶尔无反应：迷你条整体拖动状态机原本也从按钮上的 pointerdown 启动，按住按钮时几像素手抖会被判成拖动，pointerup 后 `suppressMiniClick` 把真正的 click 吞掉。现在从按钮 / 链接 / 输入框开始的指针不启动拖动，关闭与展开按钮始终按点击处理
123、修复迷你态在屏幕中间关闭只轻微平移、没有真正移出视口：展开态贴边，按自身宽度移出即可，原逻辑不改；迷你态可停在任意位置，必须同时用迷你宽度（180）和当前左边位置计算到最近边的完整隐藏距离。旧逻辑只平移自身宽度，中间位置仍会留在视口里。现在两套计算完全分开，中间位置也能真正消失，再打开仍恢复迷你位置

124、请求改写 v1.1 数据模型落地：一条父规则 =「什么时候管」+「请求改写」「响应处理」两个分区（`lanes` 是新模型标记）；旧结构规则（没有 `lanes`）读取时按“没有规则”丢弃，首次在主面板提示一次，不再迁移、不再执行
125、响应方案改为单一有序列表：顺序即优先级、无自动兜底、可删到空；执行阶段只由内容形态决定（JavaScript = 真实响应转换，JSON / 文本 / HTML / SSE / WS / 二进制 = 静态 Mock），`executionMode` 只作为派生展示字段，外部 JSON 写错也不会改变行为
126、引擎重构为三阶段：全局顺序选父规则 → 选请求方案（只选不执行）→ 静态 Mock 命中即短路（不发网络、不执行请求改写）→ 未命中才应用请求改写 → 真实响应返回后再选 JS 转换；三个阶段都在同一条父规则内 first-match，不跨规则拼接
127、请求动作结构化：目标 URL（带 query 时强制选择保留原 query / 改用目标 query）、method、query 设置/移除、请求头设置/移除、JSON body 字段/整段/原文、进阶脚本；GET / HEAD 不发送请求体并移除 Content-Type / Content-Length；query 操作不再落到 hash 后面；拒绝 `__proto__` 等原型路径；不可读 / 非 JSON 请求体不再伪装成空对象
128、请求改写 / JS 转换 / Mock 构造失败按阶段回滚或跳过：页面请求继续按原样或真实响应完成，规则行显示「执行失败」并给出阶段、原因与已回退/已跳过，U-Network 捕获同样记录；规则保存后失败提示自动清除
129、侧栏规则行改为两个常驻分区：行头显示「请求改写 N/N」「响应处理 Mock N · JS N」与停用/失败文字；展开后是请求方案列表与响应方案列表，按静态 Mock / JS 转换分阶段展示，标出被遮挡、被 Mock 覆盖、未配置占位；方案可命名、启停、复制、排序、删除，删除到空仍保留分区与添加入口
130、新增请求方案编辑器（单页弹窗）：条件、目标 URL、method、query / header / body 操作行、进阶脚本、持久错误提示、保存前定位第一处问题、脏检查与放弃确认、焦点归还；响应方案编辑器补执行结果常驻、空正文“明确返回空响应”、CSP 环境下不因无法预编译而拒绝保存脚本
131、U-Network 捕获创建：详情「添加规则」菜单拆为「请求改写」「响应」；请求改写以捕获为样本，列出全局候选父规则（赢家/被遮挡）、追加已有规则时匹配范围只读、样本试算与保存前执行分支预检（Mock 命中时明确改写不会发送），保存不重放请求
132、Mock 响应语义对齐真实网络：同源 `type=basic`、跨域 `cors`、`no-cors` 返回 opaque（status 0、正文不可读）；Mock 响应支持 AbortSignal（中止后读正文得到 AbortError）；HTTP 静态 Mock 也上报 U-Network 并标 Mock
133、新增回归：`mock/verify-request-rewrite.mjs`（42 项纯逻辑：模型/父规则选择/三阶段/请求动作/样本推演/补丁）、`mock/verify-request-rewrite-e2e.mjs`（C/D/E 浏览器场景：Mock 短路、JS 转换、SSE/WS/二进制、非 200、在途规则、失败回滚与上报）、`mock/verify-request-rewrite-ui.mjs`（111 项界面：分区/编辑器校验/脏检查/键盘/窄屏/捕获创建/失败提示）；`mock/ruleFixture.mjs` 把存量套件的旧形状夹具统一升级到新模型
134、回归 runner 增加单套件超时与进程组清理（`SUITE_TIMEOUT`，默认 10 分钟），修复套件卡死时全量回归永远跑不完、残留浏览器与 mock 服务的问题；`--pure` / `--browser` 与逗号分隔多套件过滤
135、修复 SSE 保留上限回归测试：保留策略早已从“全局 500 条”改为“正文累计 32 MiB”，用例改为验证 530 个小事件不误裁、超限后旧连接与结束状态保留，并等待连接结束而不是固定 sleep
136、修复回归脚本自身的环境适配：`PORT` 被覆盖后 `verify-layout` 仍按默认端口找标签页、`e2e` / `e2e-unetwork` 的 `BASE` 末尾斜杠拼出 `//` 直接 404、U-Network SSE 折叠断言命中了隐藏标签页里的同名节点；现在都按实际环境与可见节点断言
137、拆分 pnpm workspace 两个包：`packages/interceptor-core`（fetch/XHR/SSE/WS 拦截与 Mock 物化，零 WXT/Vue/chrome 依赖，补齐 classify/requestBody/sseParser 导出）与 `packages/rule-engine`（两分区模型、父规则选择、请求动作、样本推演，纯函数）；扩展改为 workspace 依赖，测试加载器直接解析包内 TS。为兼容 Node 的 type-stripping，内核构造函数去掉参数属性（parameter property）。两个包各带 README 说明边界与发布前需补的 ESM/d.ts 构建
138、收紧两个包的公开 API：`AjaxRequest<Body, Meta>` / `AjaxResponse<Data, Meta>` 泛型化（宿主给 body 与 meta 上类型），`MockResponse.data` 收窄为 `MockData`（文本 / Blob / ArrayBuffer / 视图，不再接受任意对象），响应 meta 明确内核固定字段 `request` / `bodyReplaced`；`Interceptor` 与 `addInterceptor` 支持泛型；规则模型增加 `Rule` / `RuleGroup` / `ResponseScheme` / `RequestRewriteScheme` / `RuleCondition` 稳定别名，入口改为显式导出。新增 `packages/*/test/api.types.ts` 类型契约与 `mock/verify-package-api.mjs` 运行期导出检查。
139、拆分 main/App.vue（1295 → 702 行）：分组 / 规则 / 方案的就地编辑与菜单下沉到 GroupCard、RuleItem、RequestSchemeList、VariantList（统一 mutate 契约，子组件只表达“改成什么”，App 负责按 key 定位并持久化）；编辑器字段映射移入 ModifyDataModal / VariantEditorModal / RequestSchemeModal 的 openForRule；持久化、搜索、失败订阅、快捷键抽成 composable；新增 PanelBanners / PanelEmptyState；utils 增加 search / draftIdentity / ruleEdits / legacyNotice / keyboard。ESLint 警告清零：XHR 拦截器去掉全部 any，公开类型补齐泛型。
140、目录归类：新增 `src/views/`，main / unetwork / dnr / content 的页面入口与私有组件、composable、视图模型迁出 `components/`；`views/<入口>/` 内再按 `components/`、`modals/`、`composables/`、`lib/` 收拢，不再平铺。`components/` 只保留真正跨入口的共享件（AppIcon / GroupPicker / MonacoEditor / FilterListEditor / RequestSchemeEditor / RuleOperationHistory），单入口使用的规则列表、弹窗、CodeEditor、ToastHost 全部归入 `views/main/`。`src/lib/networkCapture.ts` 并入 `utils/capture/`；`utils/storage` 里的 runtime / messaging / legacyNotice 分别移到 `utils/runtime.ts`、`utils/pageMessaging.ts`、`utils/ui/legacyNotice.ts`；非 composable 的 `useRuleBuilder.ts` 更名为 `ruleBuilder.ts`；编辑器提交 payload 类型移入 `src/types.ts`，消除 `utils → .vue` 反向依赖；删除无消费者的 `StreamFrames.vue`。ESLint 增加层间依赖护栏：`utils` 不能 import `views` / `components`，`components` 不能 import `views`。
141、格式化切到 Prettier 单一来源：接入 `eslint-plugin-prettier` + `eslint-config-prettier`，`.prettierrc.json` 统一 JS / TS / Vue / SCSS 的缩进、引号、分号、换行与尾逗号；删除手写 `@stylistic` 排版规则及依赖，`pnpm lint` 同时检查格式，`pnpm lint:fix` / `pnpm fmt` 一键修复。vendored `packages/interceptor-core/` 不参与 Prettier 重排。本提交只改格式与工具链，不改运行逻辑。
137、拆分 pnpm workspace 两个包：`packages/interceptor-core`（fetch/XHR/SSE/WS 拦截与 Mock 物化，零 WXT/Vue/chrome 依赖，补齐 classify/requestBody/sseParser 导出）与 `packages/rule-engine`（两分区模型、父规则选择、请求动作、样本推演，纯函数）；扩展改为 workspace 依赖，测试加载器直接解析包内 TS。为兼容 Node 的 type-stripping，内核构造函数去掉参数属性（parameter property）。两个包各带 README 说明边界与发布前需补的 ESM/d.ts 构建

## 0.0.11
1、新增 `mock/` 测试台：82 个用例 / 138 次断言，覆盖 fetch 与 XHR 的编码、二进制、状态码、请求改写、流式、异常链路，支持一键导入规则与 `pnpm test:e2e` 全量回归
2、修复 fetch 响应硬按 UTF-8 解码的问题：现在按响应头 charset 解码，GBK / Big5 接口不再乱码
3、修复 `mode: 'no-cors'` 的 opaque 响应被强制改成 200 并注入可读 body 的问题（破坏同源隔离）
4、修复 `fetch(new Request(...))` 命中「改 URL」规则后请求体丢失的问题
5、修复 XHR 事件回调里 `this` / `event.target` 拿到的是未改写响应的问题
6、修复 XHR `responseType` 为 blob / arraybuffer 时改写失效或类型错误的问题
7、修复 XHR 规则中 `payload.queryStringParameters` 恒为空的问题
8、修复 XHR 规则「修改请求体」把规则源码当成 body 发送的问题
9、修复 XHR 修改请求 URL 时请求头被清空的问题
10、修复 XHR 改写为 204 / 304 后仍能读到响应体的问题
11、修复 XHR 实例复用时残留上一次改写结果的问题
12、修复 fetch 流式 SSE（LLM 接口的常见写法）在 U-Network 面板里完全丢失的问题：这类响应不缓冲、不进改写链，又被 devtools 按 content-type 排除在 HTTP 外，导致两个表格都看不到；现在会 clone 响应体逐帧解析后上报
13、修复 U-Network 丢失 SSE 自定义事件名空数据帧的问题
14、新增 U-Network 分组回归测试（11 个场景，含 SSE 混入 / 丢失 / 多连接判定）
15、U-Network 的 HTTP 表格改为「devtools 记录 + 页面捕获」双来源合并：面板不在 DevTools 上下文时也能出行，devtools 与捕获命中的同一次请求合并为一行（devtools 元数据 + 捕获 body）；响应体匹配从 URL 模糊匹配改为精确匹配，避免相似接口串 body
16、修复 U-Network 把「同一 URL 的多次 SSE 连接」合并成一个分组的问题：SSE 上报补 connectionId，分组按「URL + 连接」聚合，重名连接用 #1 / #2 区分；从分组添加拦截规则时也只取该连接的帧（WebSocket 同样处理）

17、新增 webRequest 观察者（仅观察，不阻塞）：面板不在 DevTools 上下文时，HTTP 表格仍能拿到计时、请求头、状态码、服务器 IP 与请求体；HTTP 表格变为三源合并（devtools > webRequest > 页面捕获），响应体始终来自页面捕获

18、U-Network 新增能力探测与数据源档位：面板顶部显示当前可用的数据源（DevTools / webRequest / 页面注入），缺失项给出具体原因
19、U-Network 新增设置弹层：可切换「自动 / 仅页面注入」（关掉 webRequest 观察以省 service worker 唤醒），并可选择 0.5s / 1.5s / 3s 多源合并时间窗
20、修复 content script 的 runtime 消息回包：Chrome 必须用 sendResponse，「返回值即响应」只在 Firefox 生效（iframeToggle 之前靠调用方兜底才没暴露）

20、修复直接打开 dnr.html 时 Monaco 编辑器塌成 5px 的问题：Monaco 会改写传入容器节点的 style，高度改由外层 wrapper 持有；dnr 页改为 flex 列布局（头部固定、编辑器区 flex:1 自适应并自己滚动）

21、U-Network 工具栏新增「打开规则侧栏」按钮，可直接在被检查页打开右侧配置面板；同时修正 showSidePage 使用 tabs.query({active:true}) 在 DevTools 面板里可能取错标签页的问题

22、修复主面板顶部 nav 跟着内容一起滚的问题：`.ajax-tools-iframe-body` 一直用 `calc(100vh - 60px)` 手算高度，但 nav 实际约 94px，差值一错整页就多出滚动、nav 被顶走；改为整页 flex 列（nav 固定 `flex:0 0 auto`，只有内容区 `overflow:auto` 自己滚）
23、修复 Document PiP 里打开的 dnr.html 只有 150px 高：PiP 窗口的 html/body 默认没有高度，iframe 的 `height:100%` 会退化成默认值；现在先把 PiP 根节点撑满再放 iframe
24、dnr.html 的高度链改为 html → body → #app 逐级 100% 并在 body 上禁滚，文档层锁死后头部不可能被内容带走
25、新增 `mock/verify-layout.mjs` 布局回归：用 40 条 mock 规则灌进编辑器，逐个校验「直接打开 / 网页 window.open / Document PiP / 主面板 nav」四处的高度、滚动与头部固定
26、修复 U-Network「打开规则侧栏」按钮在非 DevTools 上下文（手动打开 unetwork.html / 未来做 PiP）点击即抛 `TypeError: ... inspectedWindow` 的问题：tabId 优先取 `inspectedWindow`，回退 URL 的 `?tabId=`，两者都没有时提示「找不到被检查页」，不再让异常逃逸到控制台
27、统一 `iframeVisible` 的语义为「面板容器当前是否可见」：此前关闭侧栏写 true、打开侧栏写 false（存的是「下次切换的目标值」），而且这个键全仓只写不读；现在所有写入都收敛到 `setContainerTransform`，storage 默认值也改成 false 与容器初始隐藏一致
28、侧栏按钮的失败提示按原因区分（页面不接受注入 / 找不到被检查页）；提示文本在窄面板下用省略号收缩，不再挤压工具栏右侧的 ⚙ 与筛选控件；`mock/e2e-unetwork.mjs` 增加「独立打开、无 chrome.devtools」的断言
29、`iframeVisible` 从「只写不读」改成真正生效：content script 挂载面板时读取上次状态，从 U-Network 打开过侧栏后刷新 / 换页仍然展开，关掉之后也不会自己弹回来（默认仍是收起，不改变首次使用体验）；e2e 增加「打开后刷新仍展开 / 关闭后刷新保持收起」两条断言
30、点击扩展图标改为在当前页展开右侧规则侧栏；页面不接受注入（chrome://、扩展商店、PDF 阅读器、content script 未注入）时自动退回打开完整配置页，侧栏里「打开新标签页」图标仍可进配置页
32、修复 U-Network 列表复制按钮（⧉）在侧栏收起时静默失效：`showSidePage(state.iframeVisible)` 过去靠 content 无条件写入的 true 才恒成立，纠正写入后条件变假；现在加完规则无条件展开侧栏

33、JSON 不再出现「打开大编辑器只有一行」：**捕获/复制规则入库时**把合法 JSON 美化成多行（只此一处自动发生）；SSE、WebSocket 帧、纯文本、JS 函数、Mock.js 模板一律原样保留，超过 20 万字符的响应体跳过美化
34、抽出 `utils/jsonText.ts` 的 `prettyJsonIfValid`，替换掉侧栏、U-Network 抽屉、弹窗三处各自手写的 `JSON.stringify(JSON.parse(...))`

35、侧栏规则行的响应体编辑框换成轻量高亮编辑器（`CodeEditor.vue`，零依赖）：语法着色 + 行号 + Enter 自动缩进 + Tab 两空格，依然是原生 textarea（输入法 / 撤销 / 无障碍不受影响）；需要重型编辑仍点 ✎ 进 Monaco 弹窗
36、不再「每敲一个字就重新格式化」：内联编辑只写原文，格式化改成编辑器右上角的「≡ 格式化」按钮显式触发（旧逻辑在每次 input 时 `JSON.parse`+`stringify`，光标会被重置）

37、打开弹窗与保存都不再自动格式化：规则里存什么就显示什么、存什么就保存什么（`assignRuleField` 去掉隐式 `JSON.parse`+`stringify`，`openModal` 不再预美化）。格式化只剩两个显式入口：侧栏「≡ 格式化」、弹窗 Monaco 的 Format Document
38、新增 `mock/verify-json.mjs`：6 组断言覆盖「注入页面的 body 与规则文本逐字节一致 / 打开不格式化 / 直接 Save 不改写 / 格式化按钮生效 / 内联输入原样 / 二次保存幂等」，用 `pnpm test:json` 可跑

39、HAR 导入支持选择目标分组：可在预览弹窗里选「新建分组」或追加到任意现有分组（追加时按 matchType+method+request 去重）
40、U-Network 列表新增批量选择：勾选多行后「批量添加」，可选择追加到现有分组或新建分组；单条 ⧉ 仍走原来的加规则逻辑
41、新增「页面 URL 正则」过滤，组级与条目级各一个（输入框在组头 / 规则第二行，非法正则实时标红）。生效条件串联为：全局开关 → 组页面正则 → 条目页面正则 → request 命中请求 URL → 方法命中
42、修复「＋ 加分组」按钮点一次既新建分组又展开下拉、导致每次打开菜单多一个空分组的问题：按钮只展开菜单，新建分组改为菜单里的显式项
43、新增 `mock/verify-filter.mjs`（`pnpm test:filter`）与 `mock/verify-har.mjs`（`pnpm test:har`）：前者用 9 组场景验证页面正则与开关/request 的与关系，后者验证 HAR 解析各边界与「导入到现有分组」

44、设置支持导出 / 导入（「＋ 加分组」下拉里的「导出设置 / 导入设置」）：只含偏好项（开关、皮肤、语言、U-Network 数据源与合并窗口），不含规则数据；文件带 `format: ajax-tools-settings` 与 version，导入按白名单+类型校验，未知键忽略并在提示里列出，坏文件不会改动现有配置；导入后界面开关 / 皮肤 / 语言即时刷新
45、新增 `mock/verify-settings.mjs`（`pnpm test:settings`）：导出结构与取值、导入后全量恢复（含语言）、坏文件被拒且配置不变

46、导出改为「一个备份包」：`导出备份（.zip）` 弹窗勾选 规则 / 设置 / 规则引用的二进制文件 / 缓存响应体，打成一个 zip（内含 manifest.json 清单），不再分散成多个文件
47、备份包会带上规则依赖的二进制资源：规则的 binaryKey 只是 IDB 里的指针，只导 rules.json 换机器恢复会得到「响应体丢失」的空规则；导出按 binaryKey 收集 blob，恢复时写回 IDB
48、导入统一入口，自动识别三种文件：备份 .zip（规则+设置+二进制）、规则 .json、设置 .json；导入弹窗改用原生 file input（n-upload 的 before-upload 在无头/自动化环境不触发）
49、新增 `mock/verify-backup.mjs`（`pnpm test:backup`）：备份往返之后**真的发一次请求**，验证导入的 JSON 规则与二进制规则都能拦截生效；`mock/verify-har.mjs` 也补了同样的真实拦截断言（base64 解码后的中文原样返回）
50、`mock/verify-settings.mjs` 改为走备份包路径（只勾设置导出），并保留「直接导入设置 json」与「坏文件不改配置」两条断言

51、补齐 SSE 两种连接行为的用例：`stream-sse-keep-open`（sseKeepOpen=true：帧发完后保持 OPEN、不重连）与 `stream-sse-close-after-send`（默认：帧发完即断开）。测试页的 EventSource 运行器现在会记录建连次数 / error 次数 / 多个时间点的 readyState，断言从「收到帧」升级为「连接行为正确」

52、WS 用例补连接生命周期断言：运行器记录建连次数、400/900/1500ms 的 readyState、页面 close 后的收尾结果；`stream-ws` 与 `stream-ws-mock` 现在都会验证「一次建连 → 期间保持 OPEN → 页面 close 后 CLOSED」，不再只看收到几帧

53、dnr 页面加「?」说明面板（overlay，不占编辑区高度）：讲清这里编辑的是 `chrome.declarativeNetRequest` 动态规则（浏览器网络层改请求头/重定向/屏蔽），与侧栏「拦截规则」（页面 Hook 改响应体）是两套系统；附 7 个官方参考链接（Rule / RuleAction / RuleCondition / ResourceType / manifest / testMatchOutcome 等）、保存机制与规则数量上限，并提供「去拦截规则」入口。同时补上 `getDynamicRules()` 的 catch：读取失败会明确提示，不再静默显示 `[]` 让人以为规则丢了
## 0.0.10 (未发布)
1、新增可以修改状态码status
2、新增绑定原生ajax属性（https://github.com/PengChen96/ajax-tools/pull/14）
3、修复keylol.com中报错的问题（https://github.com/PengChen96/ajax-tools/issues/18）
4、修复fetch未设置第2个参数的情况（https://github.com/PengChen96/ajax-tools/issues/20）

## 0.0.9
1、declarativeNetRequest配置页新增Ctrl+S快捷键保存
2、monaco-editor编辑面板支持Ctrl+F搜索
3、设置permissions:unlimitedStorage权限

## 0.0.7-0.0.8
1、新增画中画打开配置页面
2、新增使用declarativeNetRequest拦截网络配置页面

## 0.0.6
1、支持导入/导出规则配置  
2、支持调整分组/接口配置顺序  
3、支持分组内折叠/展开全部  
4、显示更清晰的console日志  

## 0.0.5
1、支持修改请求URL、Method、Payload、Headers  
2、新增修改请求/响应数据示例

## 0.0.4
1、在DevTools中新增U-Network面板，快速实现请求拦截和响应结果修改

## 0.0.3
1、支持JavaScript方式时，能通过arguments拿到原始接口信息（比如method、payload、originalResponse）

## 0.0.2
1、支持匹配HTTP请求方法（GET、POST、PUT、DELETE、HEAD、OPTIONS、CONNECT、TRACE、PATCH）

## 0.0.1
1、支持XMLHttpRequest、fetch  
2、支持正则表达式匹配  
3、支持返回结果Json、JavaScript方式编辑  
4、支持拦截404请求
