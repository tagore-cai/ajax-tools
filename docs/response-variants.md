# 响应变体与页面范围（设计说明）

> 配合 `docs/sidebar-visual-interaction.md`（视觉）与 `docs/project-structure.md`（目录）。
> 本文记录两处结构性改动的**为什么**，截图见 `docs/assets/sidebar-ui/`。

## 1. 一条 URL → N 个响应

### 问题

改造前一条规则只有一个响应，匹配条件挂在规则上。同一个接口按参数返回不同结果（正常 / 库存不足 / 大额审核）只能复制多条规则，复制出来的每条各自维护 URL 和方法——改一处要改 N 处，还容易出现改漏导致两条规则行为不一致。

### 结构

```
DefaultInterfaceObject
  request / matchMethod / pageUrlFilter   ← 决定「命中哪条规则」
  responses: ResponseVariant[]            ← 决定「返回哪个响应」
    conditions: RuleFilter[]              ← 该变体什么时候生效
    responseText / language / streamKind  ← 响应体
    responseHeaders / statusCode          ← 响应侧覆写
    binaryKey / binaryMeta                ← 二进制引用
```

选择顺序：**从上往下第一个条件满足的生效**，无条件的变体永远命中（兜底）。这与 `getMatchedInterface` 的 `find` 语义一致——两处都取第一个，不让人猜。

### 为什么不写迁移脚本

老数据只有扁平字段（`responseText` / `language` / `binaryKey` / `filters`）。批量改写 storage 一旦逻辑有偏差就是不可逆的数据损坏，而且用户可能已经导出了备份、装着旧版本。

改为**读时归一化**：`normalizeRule()` 把扁平字段包装成 `responses[0]`，把规则级 `filters` 搬成该变体的 `conditions`。调用方拿到的永远是变体数组；写回时 `flattenRule()` 把第一个变体镜像回扁平字段，供仍读旧字段的路径使用。

代价是两套字段并存，收益是老数据零迁移、回滚只是「不读 responses」。

> 归一化必须**把结果写回原对象**。第一版返回了 `{ ...rule, responses: [first] }` 的新对象，导致视图层每次渲染都生成新变体 id，写操作时 `find(id)` 找不到——大编辑器按钮点了没反应，且没有任何报错。

### 引擎接入点

`applyVariant()` 在 `getMatchedInterface` 命中后把变体字段**铺回规则对象**，下游（流 mock、二进制、响应体、状态码）一行未改。这比改造下游安全：下游有四条链路，漏改任何一条都会出现「某种类型不生效」的隐蔽 bug。

## 2. 页面范围只保留 URL 维度

### 问题

组级条件原本复用规则级字段列表，包含 `method` / `header` / `body` / `status`。但 `groupMatchesPage` 传入的 subject 是写死的：

```ts
matchFilters(group.filter, { url: pageUrl, method: 'GET', protocol: 'http' }, group.filterMode)
```

页面上下文里根本没有这些信息。用户选了 `method = POST` 会永远不命中，整组被隐藏，且看不出原因——**是会误导人的死选项**，不只是「没用」。

### 收窄后

| 字段 | 关系 |
| --- | --- |
| `host` | 包含 / 等于 / 不等于 / 不包含 / 开头是 / 结尾是 / 正则 |
| `path` | 开头是 / 包含 / 等于 / 不等于 / 不包含 / 结尾是 / 正则 |
| `query` | key + 值：等于 / 包含 / 不包含 / 大于 / 小于 / **存在** / **不存在** / 正则 |
| `hash` | 包含 / 等于 / 不等于 / 不包含 / 正则 |
| `protocol` | http / https |

新增两个关系不是凑数：
- **开头是**：页面匹配最常用 `/order/*` 这种前缀。用「包含」会误伤 `/my-order/`。
- **存在 / 不存在**：`?debug` 这类开关参数没有值，只能靠存在性判断。存在性关系不渲染值输入框。

老数据里的非页面字段由 `sanitizePageFilters()` 在读取时剔除。若不剔除，这些条件会恒不命中、把整组藏起来——比留着更糟。

## 3. URL 与别名必须就地可改

两者原本在弹窗的「筛选」标签页里，而弹窗默认停在「响应」页。改 URL 得先猜到去筛选页找——用户的实际反馈就是「不能修改」。

教训不是「弹窗默认页选错了」，而是：**规则的身份字段（URL、别名）不该藏在需要二次导航的地方**。它们是最常改的两个字段，却被放进了第四个标签页。

现在两层都可改：
- **行头就地编辑**：路径与别名是 input，点击即输入，回车/失焦提交，Esc 取消。视觉上仍是文本，聚焦才显出边框，不破坏行头的紧凑感。
- **弹窗顶部标识栏**：打开就能看到并修改，不依赖当前停在哪个标签页。

行头路径优先展示 `sourceUrl`（捕获时的完整 URL，带查询串，比手写值完整）。用户改过 `request` 后自动清空 `sourceUrl`，回落到手写值——否则改完 URL 行头还显示旧路径，看起来像没生效。

## 4. 未匹配 ≠ 只读

`isGroupReadOnly()` 曾经把「当前页不匹配」当成「无权限」，导致改名、页面范围、组规则、开关、`⋯` 菜单（含删除）、加规则、拖拽全部禁用，用户完全动不了。

不匹配只是**展示概念**：这个组不在当前页生效。它跟能不能编辑毫无关系。现在拆成两个独立 prop：

- `unmatched`：琥珀底色 + 「当前页不匹配」徽标，**不影响任何操作**；
- `readOnly`：真正的锁定（为将来可能的「锁定分组」预留），现在恒为 false。

## 5. 二进制的入口问题

类型下拉曾经只在「非二进制」分支渲染，切成二进制后下拉消失，规则永久卡死——没有任何入口能改回 JSON/SSE。移除文件也只清 `binaryKey`，`language` 仍是 `binary`，还是二进制。

现在类型下拉**常驻在每个变体头部**，二进制变体也不例外；二进制只是把编辑区换成上传区。这是变体化顺带根治的：类型本来就是变体的属性，放在变体头部才合理。

切换类型时清空二进制引用，并检查 IDB 记录是否还有别的规则/变体引用——没有才删除，避免孤儿 blob 长期占空间。

## 6. 验证

| 套件 | 覆盖 |
| --- | --- |
| `verify-unmatched-editable` | 未匹配组可改名 / 改页面范围 / 改开关 / 加规则 / 拖拽 / 删除（16 项） |
| `verify-variants` | 老数据归一化、添加变体、类型下拉常驻、**二进制切回 JSON**、条件分流、复制 / 删除 / 至少保留一个（14 项） |
| `verify-filters` | 归一化、变体选择顺序、兜底、关停、新字段与新关系（逻辑层 20 项） |
| `verify-identity` | 弹窗顶部 URL / 别名可直接改、落库、行头同步（12 项） |
| `verify-inline-edit` | 行头就地编辑、Esc 取消不写库、点击不误触折叠（13 项） |

截图：`variants-light.png` / `variants-dark.png` / `variants-narrow.png` / `variant-conditions.png` / `inline-edit-light.png` / `inline-edit-dark.png` / `modal-identity-light.png`。

## 7. 遗留

- 变体暂不支持 `status` 作为触发条件：状态码是我们自己造的，拿它当输入条件逻辑上打转。
- 变体数量上限 20（UI 侧限制），超出时「复制变体」置灰。