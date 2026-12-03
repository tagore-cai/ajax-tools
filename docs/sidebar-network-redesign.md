# 侧栏规则体系重构（2026-12）

> 依据 9 条需求整理的计划、视觉与交互设计、测试用例与实施记录。
> 本文是**实现后的真实状态**，不是提案；与代码不一致时以代码为准并回填本文。

## 1. 需求到实现的映射

| # | 需求 | 实现位置 | 验证 |
|---|------|----------|------|
| 1 | u-network 未开启时点「开始录制」即可录制（无需刷新） | `src/components/unetwork/App.vue` 录制按钮写 `ajaxToolsCaptureOn`；`src/entrypoints/content.ts` 监听 storage 转发给 pageScript；`pageScript.applyHook()` 让引擎在「拦截开关或录制开关任一开启」时保持运行 | `verify-sidebar` [8]：关掉拦截开关后点录制，不刷新页面即抓到新请求 |
| 2 | 导入到分组：可选已有分组 + 导入时新建分组 | `src/components/GroupPicker.vue`（已有分组下拉 + 「＋ 新建分组」+ 就地命名）；`ImportJsonModal` / `ImportHarModal` / U-Network 单条与批量添加统一复用 | `verify-sidebar` [10]、`verify-har` 导入到现有分组 |
| 3 | u-network 侧栏按钮：点击展开，再点关闭 | `App.vue` 的 `openSidePanel()` 按 `sidePanelVisible` 取反；`src/utils/sidePanel.ts#nextIframeVisible` 是唯一决策点 | `verify-sidebar` [9]、`verify-filters` [9] |
| 4 | 插件 icon 同样 toggle 侧栏 | `src/entrypoints/background.ts` 的 `action.onClicked` 读 `iframeVisible` 后取反，复用同一个 `nextIframeVisible` | 同上（逻辑共用，无需二次实现） |
| 5 | 侧栏 item：组内拖动排序、拖到其他分组、复制 item | `src/components/rules/RuleItem.vue`（`draggable` 把手 + before/after 落点）+ `App.vue` 的 `onRuleDragStart/Over/Drop`、`moveDragged`、`duplicateRuleData` | `verify-sidebar` [4][5]：组内、跨组、Alt 复制、只读分组拒绝拖入 |
| 6 | item 只展示完整路径 + 别名，其余进「筛选」大列表 | `RuleItem.vue` 行头只有 method + fullPath + alias + 筛选徽标 + 类型徽标；`FilterListEditor.vue` 提供 协议/方法/URL/header/query/body/status × 等于/不等于/包含/不包含/大于/小于/正则 | `verify-sidebar` [1][2]、`verify-filters`（约 70 条逻辑断言） |
| 7 | 组规则未匹配则不显示；顶部可切换显示未匹配分组（只读、样式区分） | `src/utils/groupScope.ts#groupMatchesPage`（页面正则 + 组筛选，与 pageScript 共用同一实现）；`App.vue` 的 `visibleGroups` / `isGroupReadOnly` / `toggleUnmatched` | `verify-sidebar` [6]：默认隐藏、切换后显示、只读态输入/开关/添加/菜单全部禁用 |
| 8 | 二进制与普通 item 区分（圆形「2」、上传形式、类型细分、预览） | `src/utils/binaryKind.ts` + `BinaryRuleEditor.vue` + `RuleItem.vue` 的 `at-bin-dot`；图片/视频/音频/PDF/压缩包各自预览 | `verify-sidebar` [7]：徽标、上传区替代编辑器、IDB Blob、图片预览 |
| 9 | 普通文本区分 sse / ws / 文本 / js / json，不同样式与修改方式 | `src/utils/textKind.ts`（`detectTextKind` / `formatTextByKind` / `parseStreamFrames`）+ `StreamFrames.vue` + `CodeEditor.vue` 按类型着色 | `verify-sidebar` [3]、`verify-filters` [7] |

## 2. 数据模型

```ts
type FilterField = 'url' | 'method' | 'protocol' | 'header' | 'query' | 'body' | 'status';
type FilterOp = 'eq' | 'neq' | 'contains' | 'ncontains' | 'gt' | 'lt' | 'regex';
type FilterMode = 'all' | 'any';

interface RuleFilter { field: FilterField; key?: string; op: FilterOp; value: string }

interface DefaultInterfaceObject {
  // 展示
  alias?: string;        // 别名（行头第二段），与旧 requestDes 双向同步
  sourceUrl?: string;    // 捕获时的完整 URL（含查询串），行头展示用
  // 匹配
  filters?: RuleFilter[]; filterMode?: FilterMode; pageUrlFilter?: string;
  // 二进制
  binaryKey?: string; binaryMeta?: { name: string; size: number; mime: string };
}

interface AjaxDataListObject {
  filter?: RuleFilter[]; filterMode?: FilterMode; pageUrlFilter?: string;
}
```

匹配语义（`ruleFilter.ts`）：

- 取值为空（字段不存在 / 空串）时：eq / contains / gt / lt / regex 判否，neq / ncontains 判真；
- body 支持 jq 风格路径 `a.b[0].c`（`parsePath`），JSON 解析失败时退化为原始文本；
- query / header 的 key 是参数名 / 头名，url 的关系直接作用于整个 URL；
- 正则写错不抛异常，整条规则视为不命中（UI 侧另有 `hasInvalidRegex` 红色提示）。

## 3. 视觉设计

沿用 `src/styles/global.css` 的 `--at-*` 令牌，不引入新色板：

| 元素 | 规格 |
|------|------|
| 行头 | 高 34px；method（10px mono、按方法着色）+ fullPath（11.5px mono，单行省略）+ alias（11px muted，最大 32% 宽） |
| 拖拽把手 | 16×22，六点，默认 45% 不透明，hover 才 100% |
| 筛选徽标 | 19px 胶囊；无筛选为灰描边，有筛选为 accent 描边 + accent-soft 底 |
| 类型徽标 | 18px；json=绿、js=琥珀、sse=青、ws=紫、html/xml/css/md=蓝、text=灰、binary=琥珀 |
| 二进制圆点 | 18px 正圆，1.5px 琥珀描边，中间「2」 |
| 未匹配分组 | 虚线边框 + 降饱和内容 + at-unmatched-badge（锁图标 + 文案） |
| 落点指示 | 行头 inset 2px 强调色（before 上沿 / after 下沿）；组末虚线 dropzone |

## 4. 交互设计

- **录制**：点一下即开始，状态写 storage；面板重开、页面刷新都能恢复；关掉拦截开关不影响录制。
- **侧栏开关**：图标与工具栏按钮都按「当前可见」取反；提示文案随状态变化（打开/关闭）。
- **拖拽**：按住把手拖动；落点前/后由鼠标相对行高决定；拖到分组内容区空白处 = 追加到该组末尾；按住 Alt/⌘/Ctrl 拖拽 = 复制；只读分组不接受拖入。
- **筛选**：行头徽标点开大列表弹窗；字段切换时自动收敛可用关系（如 method 只有等于/不等于）并给默认关系；正则写错时禁止保存。
- **类型**：展开行后在工具条里切换类型，SSE/WS 立即出现帧预览与「规范帧」按钮；切到二进制时编辑器整块换成上传区。
- **未匹配分组**：顶部按钮显示隐藏分组数量，点击显示（只读）或再次隐藏。

## 5. 测试

| 脚本 | 覆盖 | 运行 |
|------|------|------|
| `mock/verify-filters.mjs` | 纯逻辑：路径解析、取值、关系矩阵、组合、组范围、文本类型、二进制类型、侧栏开关、URL 匹配 | `pnpm test:filters` |
| `mock/verify-sidebar.mjs` | 浏览器：行头、筛选、类型/格式化、组内与跨组拖拽、Alt 复制、菜单复制、未匹配分组只读、二进制上传与预览、录制即时生效、侧栏二次点击关闭、导入到已有/新建分组 | `pnpm test:sidebar` |
| `mock/verify-har.mjs` / `verify-json.mjs` / `verify-settings.mjs` / `verify-backup.mjs` / `verify-layout.mjs` / `verify-filter.mjs` | 既有回归，全部通过 | `pnpm test:har` 等 |

浏览器用例统一要求 `BROWSER_BIN`（本机 `/usr/bin/chromium`）；扩展 ID 一律从 service worker URL 取，不写死。

## 6. 已知取舍

- 二进制规则被「复制规则」时会复制一份 IDB Blob（避免两份规则共用同一 key 后被任一方删除拖累）；IDB 不可用时降级为共享 key，删除前有引用检查兜底。
- 组规则求值依赖 `ajaxToolsPageUrl`：独立页面（PiP / 直接打开 main.html）没有 content script 写入，退化为「全部匹配」，不会误隐藏分组。
- 未匹配分组只读是**界面约束**，不写进数据；切回匹配状态后立即恢复可编辑。
