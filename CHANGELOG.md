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

21、修复直接打开 dnr.html 时 Monaco 编辑器塌成 5px 的问题：Monaco 会改写传入容器节点的 style，高度改由外层 wrapper 持有；dnr 页改为 flex 列布局（头部固定、编辑器区 flex:1 自适应并自己滚动）

22、U-Network 工具栏新增「打开规则侧栏」按钮，可直接在被检查页打开右侧配置面板；同时修正 showSidePage 使用 tabs.query({active:true}) 在 DevTools 面板里可能取错标签页的问题

23、修复主面板顶部 nav 跟着内容一起滚的问题：`.ajax-tools-iframe-body` 一直用 `calc(100vh - 60px)` 手算高度，但 nav 实际约 94px，差值一错整页就多出滚动、nav 被顶走；改为整页 flex 列（nav 固定 `flex:0 0 auto`，只有内容区 `overflow:auto` 自己滚）
24、修复 Document PiP 里打开的 dnr.html 只有 150px 高：PiP 窗口的 html/body 默认没有高度，iframe 的 `height:100%` 会退化成默认值；现在先把 PiP 根节点撑满再放 iframe
25、dnr.html 的高度链改为 html → body → #app 逐级 100% 并在 body 上禁滚，文档层锁死后头部不可能被内容带走
26、新增 `mock/verify-layout.mjs` 布局回归：用 40 条 mock 规则灌进编辑器，逐个校验「直接打开 / 网页 window.open / Document PiP / 主面板 nav」四处的高度、滚动与头部固定
27、修复 U-Network「打开规则侧栏」按钮在非 DevTools 上下文（手动打开 unetwork.html / 未来做 PiP）点击即抛 `TypeError: ... inspectedWindow` 的问题：tabId 优先取 `inspectedWindow`，回退 URL 的 `?tabId=`，两者都没有时提示「找不到被检查页」，不再让异常逃逸到控制台
28、统一 `iframeVisible` 的语义为「面板容器当前是否可见」：此前关闭侧栏写 true、打开侧栏写 false（存的是「下次切换的目标值」），而且这个键全仓只写不读；现在所有写入都收敛到 `setContainerTransform`，storage 默认值也改成 false 与容器初始隐藏一致
29、侧栏按钮的失败提示按原因区分（页面不接受注入 / 找不到被检查页）；提示文本在窄面板下用省略号收缩，不再挤压工具栏右侧的 ⚙ 与筛选控件；`mock/e2e-unetwork.mjs` 增加「独立打开、无 chrome.devtools」的断言
30、`iframeVisible` 从「只写不读」改成真正生效：content script 挂载面板时读取上次状态，从 U-Network 打开过侧栏后刷新 / 换页仍然展开，关掉之后也不会自己弹回来（默认仍是收起，不改变首次使用体验）；e2e 增加「打开后刷新仍展开 / 关闭后刷新保持收起」两条断言
31、点击扩展图标改为在当前页展开右侧规则侧栏；页面不接受注入（chrome://、扩展商店、PDF 阅读器、content script 未注入）时自动退回打开完整配置页，侧栏里「打开新标签页」图标仍可进配置页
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
