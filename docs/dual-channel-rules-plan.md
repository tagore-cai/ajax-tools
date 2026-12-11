# 双通道规则实施计划

> 结论与语义见 [dual-channel-rules.md](dual-channel-rules.md)，测试用例见 [dual-channel-rules-tests.md](dual-channel-rules-tests.md)。
> 原则：自下而上（数据模型 → 引擎 → UI），每层可独立验收，老数据零迁移。

## 阶段 0 · 准备

- [ ] 从 main 切工作分支，确认 `.output/chrome-mv3` 可由 `pnpm build` 生成（测试脚本依赖它）。
- [ ] 通读 `docs/response-variants.md` 与 `docs/headers-semantics.md`，确认不改既有请求头/响应头语义。

## 阶段 1 · 数据模型

**目标**：两个通道的字段进模型，老数据读时补齐，默认语义等价于现状。

| 文件 | 改动 |
|---|---|
| `src/types.ts` | 新增 `RequestVariant` 接口（`id / name / open / conditions / conditionMode` + 四个改写字段）；`DefaultInterfaceObject` 加 `requestModifyOn?` / `responseModifyOn?` / `requestVariants?`；`ResponseVariant` 加 `strategy?: 'static' \| 'script' \| 'script-real'` |
| `src/utils/rules/constants.ts` | `defaultInterface()` 补三个新字段的默认值 |
| `src/utils/rules/variant.ts` | `normalizeRule()` 里：老规则的请求改写扁平字段 → 一条请求变体；响应变体按 `responseText` 是否合法 JSON 补 `strategy`（JSON→static，脚本→script-real） |

**验收**：
- `pnpm compile` 通过。
- 老规则（无新字段）归一化后：请求变体 1 条、strategy 正确填充，其余行为字段不变。
- 复制/导入/导出后新字段不丢（检查 `ruleCopyPlan.ts:40` 的解构白名单、`ruleImportPlan.ts`、`backup.ts`）。

## 阶段 2 · 引擎执行

**目标**：`pageScript.ts` 按双通道语义执行，请求阶段选请求变体、响应阶段按策略短路或加工。

| 文件 | 改动 |
|---|---|
| `src/entrypoints/pageScript.ts` | `request()`：先判请求通道是否生效 → 按原始请求选请求变体 → 改写；再为响应变体重建 subject（改后请求）→ 选中变体按 strategy：`static`/`script` 声明 `request.mock` 短路，`script-real` 放行真实 |
| 同上 | `response()`：响应通道不生效 → 直接 return（豁免全局非 200 强制改 200）；`script-real` 变体 → 用改后请求上下文执行脚本加工；短路变体 → mock 已最终结果，放行 |
| 同上 | 规则级 status 条件存在时，忽略 strategy 的短路设置，强制走真实 |
| `src/utils/rules/select.ts` | `canAffectResponse` / `affectsRequest` / defers 判定适配双通道；"改后请求选响应变体"的 subject 重建点在 pageScript，不在这里 |
| `src/lib/ajaxInterceptor/types/index.ts` | 若 `MockResponse` 需要携带"脚本短路"标记，扩展 kind 或 meta；优先复用现有 `kind: 'text'` + data 为脚本执行结果 |

**验收**：
- `pnpm compile` 通过。
- `mock/run-all.mjs` 全绿（不回归现有能力）。
- 手动：只开请求通道 → 真实响应零触碰；静态变体 → 抓包面板无真实请求；script-real → 脚本能读 originalResponse。

## 阶段 3 · UI 与交互

**目标**：侧栏规则行内联两个可折叠通道，各自开关与变体列表。

| 文件 | 改动 |
|---|---|
| `src/components/rules/RuleItem.vue` | 行头加双通道汇总徽标；展开区内渲染两个通道折叠块（总开关 + 变体列表 + 添加按钮） |
| `src/components/rules/RequestVariantList.vue`（新建） | 请求变体列表：条件 chip / 开关 / 改写内容编辑入口 / 添加删除 |
| `src/components/rules/VariantList.vue` | 响应变体行加 strategy 标签（点选三档）；保留现有条件/类型/开关 |
| `src/components/modals/ModifyDataModal.vue` | 请求改写字段从折叠块改为入口指向请求变体；保留匹配/身份字段 |
| `src/components/main/App.vue` | `openEdit` / `onInterfaceListSave` / 变体增删改事件透传新字段；双通道总开关的写回 |

**验收**：
- 原型对照：两个通道可独立折叠、独立开关；全关时显示"不修改"/"走真实"。
- `pnpm lint` / `pnpm compile` 通过。

## 阶段 4 · i18n 与文案

| 文件 | 改动 |
|---|---|
| `src/utils/i18n/zh.ts` / `en.ts` | 新增：请求修改通道、响应修改通道、两通道开关、请求变体、三档策略标签、全关提示文案 |

**验收**：中英切换无缺 key，文案与原型一致。

## 阶段 5 · 测试与收尾

- [ ] 写 `mock/verify-dual-channel.mjs`（见测试用例文档），覆盖全部用例。
- [ ] `pnpm test:all` 全绿。
- [ ] 更新 `docs/response-variants.md` 中"一条规则"的结构描述，指向本文。
- [ ] CHANGELOG 追加条目。

## 风险与取舍

- **请求变体的选择只能用原始请求**：第一条改写会影响后续判定，无法用改后请求再选请求变体——这是刻意约束，不是 bug。
- **静态默认短路改变行为**：有人可能依赖"静态 mock 仍打真实"的副作用。已确认这是有意为之；若发现存量用户反馈，再考虑加兼容开关。
- **status 强制走真实**：用户配了 status 条件 + 静态变体时，引擎忽略短路。不做 UI 禁用（用户要少约束），但策略标签旁给提示。
