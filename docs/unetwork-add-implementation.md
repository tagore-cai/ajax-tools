# U-Network 添加与跨组复制：研发阶段执行文档

日期：2026-12-06  
状态：第一阶段实施中；已实现项以本节进度记录为准，未验收的规划项仍保持未完成。

入口：[产品完整规划](unetwork-add-rules-plan.md)、[视觉交互规格](unetwork-add-design.md)、[交互示意](design/unetwork-add-preview.html)。

本文用于实施、审阅、测试与验收。产品行为以总规划为准，界面状态以设计文档 V01～V09 为准；实现若发现约束冲突，应先更新决策，不在代码里静默改变。已有变体/整条规则跨组复制纳入同一计划，第一阶段 P1-09 实施，第二阶段复用撤销底座。

### 当前进度（2026-12-07）

- 已落地：捕获快照与逐条正文可用状态；空/空白正文明确替换与协议无正文处理；列表状态标识和可用性筛选；逐条批量预览/跳过；手工 query/body 条件、参数建议与模板草稿撤销；稳定目标组身份；后台串行语义 mutation；单条多组分发、批量单组；跨组变体/规则复制；历史和整次安全撤销；侧栏按标签页会话隔离，页面 URL 范围也按被检查标签页解析。
- 已验证：本轮 `pnpm compile`、`pnpm build`、`pnpm lint`（0 errors，47 warnings）、`pnpm fmt:style:check`、`pnpm fmt:sfc:check`；完整 26 个套件通过（274 秒）。真实 Fetch/XHR 空响应回归 18 项、U-Network 的缺失正文/读取重试/布局用例通过，侧栏主回归和未匹配分组回归通过。最终追加的 SPA pushState/replaceState 同步在侧栏隔离套件 7 项中通过。
- 真实添加弹窗已检查浅色 1100px、深色 360px、720px 下 200% 缩放，无弹窗内容横向溢出；截图由 U-Network 套件输出到本地 `.shots/captured-add/`。这三项不替代尚未覆盖的所有复杂冲突/复制界面矩阵。
- 完成第一阶段主要开发与回归；跨组复制/合并剩余上层差异、兜底决策和并发失效矩阵，以及完整亮/暗/窄屏/200% 截图验收，仍需完成后才能签收 P1-08。
- 第二阶段实施中：IDB journal、后台队列恢复、主面板与 U-Network 历史入口和整次安全撤销已落地；补丁与二进制计入 32 MiB 预算，超预算确认后继续。剩余工作包括部分撤销、多组分发逐组恢复策略、真实模板编辑冲突用例、完整恢复故障矩阵和最终视觉验收。

## 1. 阶段与依赖

```text
P1-01 捕获快照 ───────────→ P1-04 接口/条件纯逻辑 → P1-05 添加规划
P1-02 稳定组身份 → P1-03 写入协调 ────────────────┐          │
                                                  └→ P1-06 单条 UI/提交
                                                        ↓
                                                  P1-07 批量单组
                                                        ↓
                                                  P1-09 跨组复制/合并
                                                        ↓
                                                  P1-08 集成验收
                                                        ↓
                         P2-01 journal/撤销 → P2-02 多组显式分发
                         P2-03 参数建议 → P2-04 批量字段模板
                                      └─────→ P2-05 结果/偏好/a11y
                                                        ↓
                                                  P2-06 完整验收
```

P2-03 可在第一阶段底座稳定后独立开发；多组入口必须等待统一提交和撤销底座。入口在依赖未完成时保持不可达，不发布“能选多组但只写一组”的半成品。

P1-09 保留补充编号，必须先于 P1-08 验收完成；其硬依赖为 P1-03/05/06，可在底座完成后与 P1-07 独立推进。已有规则跨组复制保持一个目标组，不在本轮加入多组复制。

## 2. 当前代码入口和改造边界

| 当前模块 | 改造范围 | 保持的职责 |
| --- | --- | --- |
| `unetwork/App.vue` | 捕获入口、打开新 modal、接收结果；移走重复判断/直接 append | 页面组合、录制、侧栏入口 |
| `unetwork/ruleBuilder.ts` | 拆开转换、规划、资源准备、提交；单条和批量共用 | 添加流程协调 |
| `utils/capture/types.ts` / `views/unetwork/composables/useCapture.ts` | 完整快照与可用性、请求关联 | 捕获来源信息 |
| `ui/GroupPicker.vue` | 稳定 id 和显式 target | 通用分组选择，不承担变体冲突逻辑 |
| `types.ts` / `storage/index.ts` | group id、规范化、revision，规则写入口收敛 | 类型和存储门面 |
| `entrypoints/background.ts` | mutation 消息、队列、协议版本、恢复 | 单一协调者 |
| `views/main/App.vue` / `views/main/composables/useRuleDrag.ts` | pending edits 转语义补丁、外部冲突处理 | 主面板编辑/拖拽 |
| `views/main/components/VariantList.vue` / `views/main/components/RuleItem.vue` | 两个跨组复制菜单入口；源兜底可复制到其他组 | 组内复制与跨组复制事件分离 |
| `views/main/modals/CopyToGroupModal.vue` / `utils/rules/ruleCopyPlan.ts`（拟新增） | V08/V09、源快照、完整复制/合并适配；共用问题展示与动作执行 | 不伪造捕获样本，不另建写入通道 |
| `utils/rules/filter.ts` / `select.ts` / `variantPick.ts` | 复用求值；新能力必须独立说明并测试 | 不重写既有优先级/状态码两阶段语义 |
| `storage/responseCache.ts` | pending 资源、引用保护；第二阶段 pin | 二进制正文存取 |
| `ImportJsonModal`、HAR、backup | 稳定 id 导入规则、统一提交 | 保持已有导入导出功能 |

JSON/HAR 导入不自动套用 U-Network 的变体归并策略；这里只统一写入协调和目标身份，避免顺手改变文件导入语义。

## 3. 跨阶段契约

### 3.1 显式目标

```ts
type GroupDestination =
  | { kind: 'existing'; groupId: string }
  | { kind: 'create'; draftId: string; name: string }
  | { kind: 'keep-file-groups' };

type ExistingRuleTarget =
  | { kind: 'existing'; groupId: string; ruleKey: string }
  | { kind: 'create'; destination: GroupDestination };
```

`keep-file-groups` 只在文件导入入口有效；捕获添加不能产生该 target。提交端需验证，不能仅依赖 TS 类型。

### 3.2 添加规划输出

输入：捕获快照、最新规范化列表、目标、用户选出的条件、显式冲突处理选择。

```ts
interface CapturedAddPlan {
  operationId: string;
  protocolVersion: number;
  basedOnRevision: number;
  actions: CapturedAddAction[];
  issues: AddIssue[];
  totals: AddTotals;
}

type CapturedAddAction =
  | { kind: 'create-rule'; actionId: string; destination: GroupDestination; draft: RuleDraft }
  | { kind: 'add-variant'; actionId: string; target: RuleRef; expectedRule: string; draft: VariantDraft; placement: VariantPlacement }
  | { kind: 'update-variant'; actionId: string; target: VariantRef; expectedVariant: string; patch: ResponsePatch }
  | { kind: 'skip'; actionId: string; captureIds: string[]; reason: string };
```

示例类型用于约定边界，`RuleDraft/VariantDraft/RuleRef` 等按实施补齐；含义不能用 `any` 替代。正文、Blob 大对象通过 draft/resource 引用传递，UI 不渲染整个 JSON plan。

问题码至少包括：`ambiguous-rule`、`parent-rejects`、`parent-unknown`、`default-conflict`、`same-conditions`、`shadowed-sample`、`missing-body`、`stale-target`、`unsupported-condition`。每个问题带稳定对象引用、严重度、相关字段和允许的处理动作；国际化文案在 UI 产生，不把中文字符串作为逻辑判断。

`totals` 必须区分 captureCount、createRuleCount、addVariantCount、updateCount、duplicateCount、explicitSkipCount、unresolvedCount。规划未解决问题不能进入执行器。

### 3.3 写入与结果

```ts
type RuleMutationResult =
  | { status: 'committed'; operationId: string; revision: number; affected: ObjectRef[]; totals: AddTotals }
  | { status: 'conflict'; operationId: string; revision: number; changed: ObjectRef[] }
  | { status: 'failed'; operationId: string; code: string; retryable: boolean };
```

端到端 operationId 在打开已固定记录的添加会话时生成并保存到草稿，网络超时重试沿用。用户改变最终确认范围并重新规划时生成新的提交意图 id；旧操作状态未知时先查询结果，不能直接发新操作造成重复。

### 3.4 后台协调约定

- 所有规则变更统一经 mutation 队列；队列内重新读取、验证、应用和写入。
- revision 存在同一 `storage.local.set` patch；客户端不得先写列表再写 revision。
- 添加/更新采用稳定 id 的语义操作，主面板字段编辑携带预期旧值或内容指纹。
- 相同字段已变则返回冲突；不同对象字段可在最新状态上重放，不能拿旧列表全量覆盖。
- 全量导入/恢复/清空作为显式 replace 操作处理，需严格检查基础 revision，并令相关历史失效。
- operation 去重标识与提交结果保存为小记录，保留规则和资源摘要，不保存完整敏感请求快照。
- 对状态为 pending/未知的操作查询后再重试；不宣称跨 storage/IDB 的数据库事务。

## 4. 第一阶段任务卡

P1-09 任务卡位于本节末尾以保留已有引用，实际交付顺序在 P1-08 之前。

### P1-01：捕获快照与来源关联

**输入**：当前 `NetworkRecord`、DevTools getContent、页面捕获、webRequest 数据。

**产出**：`CapturedExchangeSnapshot`（完整类型见总规划），`capturedExchange.ts` 转换器、明确来源关联策略。

实施：

1. 给每条 UI 记录保留 capture/request/connection id、时间、方法、请求参数和响应元信息。
2. 修正 `cachedContent` 不携带 mime/isBase64 的丢失路径；优先读取记录自身完整响应描述。
3. 请求 body 标记 available/empty/unavailable/truncated，不把未知转空串。
4. 移除添加入口按 URL 唯一查 body 的假设；无法唯一关联时返回问题码。
5. 有效响应状态和允许回放的响应头进入快照；正文原样保存。
6. 复制给 UI 的快照固定，不受录制列表新请求或筛选变化影响。

测试：相同 URL 连发不同 body、GET/POST 并发、getContent 超时、空响应、SSE 同 URL 多连接、base64 二进制 mime。

完成门槛：新增纯转换测试通过；浏览器可证明选中哪条请求就拿到哪份响应；缺失正文不会被当作成功空响应。

### P1-02：稳定组 id 与目标改造

**产出**：组 `id`、后台规范化、`GroupDestination`、GroupPicker 及全部调用方更新。

实施：

1. 后台在启动及进入首次规则 mutation 前保证所有组 id 唯一并持久化；迁移具有幂等性。
2. 面板准备就绪前不随机补 id；通过统一初始化结果取得稳定数据。
3. 修改组名、排序保留 id；新建、复制、文件追加导入分配新 id。
4. 完整恢复可保留有效 id，修复缺失/重复；记录为数据 replace 操作。
5. 更新主面板、拖拽、导入、GroupPicker、U-Network 的目标引用；数组 index 仅用作展示位置。
6. 计划确认时目标不存在返回 stale-target，不回退到数组第一组。

测试：双面板首次加载、组重排/删除、同名组、重复文件导入、旧 backup 恢复。

完成门槛：所有写路径搜索/审阅完成；没有以旧下标作为跨异步提交目标的路径。

### P1-03：规则写入队列与本地草稿

**产出**：`ruleMutations.ts`、后台消息协议、revision、幂等结果、主面板 dirty 补丁。

实施：

1. 盘点所有 `setState({ ajaxDataList })` 及直接 storage 写规则的路径。
2. 后台串行处理协议，明确字段编辑、插入/移动、删除、添加计划、replace 语义。
3. 主面板防抖积累对象/字段补丁，待提交时不保存整个过期列表。
4. 外部变更合并未触碰对象；同字段冲突保留本地输入，并让用户选重新载入/重试编辑。
5. 统一处理组/规则/变体被移除与排序基点改变；移动操作使用 beforeId/afterId，不跨异步使用旧 index。
6. 添加、导入、清空、恢复接入队列；设置项继续独立写入。
7. 持久化少量 operation 结果用于重启后查重；后台生命周期结束后重新初始化 revision。

测试：250ms 编辑窗口内添加、双面板不同对象编辑、同字段冲突、拖拽与删除并发、重复 operation、后台重启、storage 失败。

完成门槛：客户端不存在绕过协调的产品规则写入口；数据不丢、冲突可见、草稿保留。测试 fixture 为造数据直接写 storage 可以保留，但需和产品写入明确区分。

### P1-04：接口身份和条件工具

**产出**：`capturedIdentity.ts`、`capturedConditions.ts`，不读写 storage、不依赖 Vue。

实施：

1. 解析 origin/path/method/family，生成受控 regex 和真实 method；不把 HTTP fetch/XHR 拆成不同接口。
2. 旧宽规则只作为候选；不可按 sourceUrl 或 request 字符串相等证明兼容。
3. 来源参数变成可选候选，保留重复 query、字段不可表示、空/null 等信息。
4. 生成普通 RuleFilter；不默认选字段，不写隐藏条件。
5. 规范化结构签名与响应摘要，不格式化或重写正文；二进制摘要基于内容。
6. 调用现有 matcher 做父级和变体样本预检，保持通过/拒绝/未知三个状态。

SSE/WS 注意：现有流规则的方法筛选与 HTTP 有不同语义；不能仅把 method 写进类型就宣称引擎已支持。首版沿用现有流方法语义，UI 明示限制，不以未知/不被引擎执行的方法字段判成精确兼容；需要增强时独立改引擎并补四种传输回归。

测试：regex 转义、query 任意顺序、父子路径、port、特殊 key、重复参数、JSON/form、空值、已有筛选 any 不放宽接口边界。

完成门槛：身份判断与实际引擎一致；所有不支持自动生成的字段有明确理由。

### P1-05：共享添加规划器与冲突

**产出**：`capturedAddPlan.ts`、问题码、动作/统计、插入位置。

实施：

1. 候选按明确/可能/不兼容分级；同组多个候选不能默认数组第一条。
2. 样本先检查父级，再试跑变体；识别同条件、默认冲突与早期条件遮挡。
3. 处理 skip/create/add/update/disabled-alternative；被用户选择停用的草稿明确 open=false。
4. 插入使用稳定 anchor；默认在兜底之前，不重排原有条件变体。
5. 更新只替换选定响应字段，保留 id、条件、名称和开关；界面明确修改的除外。
6. 单条和批量都用同一规划器；批量本次记录之间也参与归并与去重。
7. 新接口只有条件变体时不注入默认 200 假兜底；无匹配按现有引擎放行。

测试：结构重复、不同 JSON 文本相同语义仍保留原文、同条件异响应、空条件覆盖、关闭变体、样本遮挡、多候选、类型不兼容。

完成门槛：任一不明确动作都会变成 issue，不存在“添加成功但新响应已知不可达”的默认路径。

### P1-06：单条 UI、资源准备、提交与反馈

**对应设计**：V01、V02、V04、第一阶段结果。

实施：

1. 新增单条 modal，按视觉规格显示请求、目标、参数/条件、预检、响应摘要。
2. 唯一明确候选预选；否则记忆目标只能推荐组，不能暗选具体规则。
3. 条件草稿保留来源关系，手工修改后的取消候选不静默删除。
4. 确认前生成 plan；准备资源后通过队列复核并提交。
5. 成功回执后才关闭，展开并定位稳定对象；失败保留草稿、错误和重试入口。
6. Blob 不可用时报错，不降级 base64 文本；资源清理要检查实际引用。
7. 组关闭/页面不匹配保持原状态，反馈不能称“当前已生效”。

测试：全键盘、取消、目标修改、资源失败、重复点击、未知结果查询、长路径、明暗/窄屏。

完成门槛：真实扩展 fetch/XHR 的请求和响应均符合预览；文案不暴露内部 revision/hash。

### P1-07：批量单组归并

**对应设计**：V03。

实施：固定所选快照、按接口聚合、选择一个组、逐条配置条件/默认/停用/跳过、汇总统计、一次提交。冲突必须解决或明确跳过；失败保留列表。

测试：多记录同接口、重复响应、不同方法、筛选变化、单条读取失败、无区分字段、批量提交失败。

完成门槛：不会为同接口堆 N 条抢占 item；所有原始记录都有新增/更新/重复/明确跳过/待处理的去向。

### P1-08：第一阶段集成和交付

补齐 V04 分层说明、关闭规则/页面范围状态，完成旧备份与 JSON/HAR 回归。调用现有真实引擎，不仅断言 storage 对象长什么样。

交付门槛：

- P1-01～07 和 P1-09 全部完成，新增套件接入 runner，跨组复制/合并纳入真实引擎回归。
- 同源/跨域、query/body、method、status、响应头、二进制、流已有行为回归通过。
- 改动涉及样式时执行样式检查，UI 真实截图覆盖设计的主题和容器矩阵。
- 文档状态更新为已实现，并记录剩余真实限制。

### P1-09：已有变体/整条规则跨组复制与拖拽统一

**对应设计**：V08、V09。**前置**：P1-03、05、06。**产品依据**：总规划第 19 节。**交付阶段**：第一阶段，纳入 P1-08 集成验收。

**输入**：源 groupId/ruleKey/variantId（整条时无 variantId）、源执行配置快照/指纹、目标组及规则、复制/合并模式、冲突选择、上层差异确认、可选可靠请求样本。

**输出**：可审阅计划、精确统计、资源引用、统一 mutation 结果。复制源采用独立的来源类型 `existing-variant | existing-rule`，与 `captured-exchange` 区分；没有样本不构造虚假的请求 body/header。已有 `CapturedAddAction` 可抽出共享动作类型，捕获专有 captureIds 不强塞到复制来源。

实施分为三个可独立审阅的子包：

1. **P1-09A 复制规划与语义**：解析源有效兜底及异常无条件项；比对完整接口/父级执行配置；生成源/目标差异；单变体复制保留自身条件，要求明确接受上层差异；完整复制不重新推导 regex/contains；合并逐项判重、兜底决策与遮挡检查。未解决项阻断提交。
2. **P1-09B 复制提交与资源**：新增规则及全部变体生成新身份；更新目标保留身份；源和目标指纹在队列内再次校验；遍历顶层和所有变体的 Blob 引用，准备/发布/回收沿用 P1-06，不只处理 rule.binaryKey。缺失资源报错，重复操作幂等。保持源不变，副本编辑和源删除不影响对方。
3. **P1-09C 入口与交互**：规则菜单、变体菜单、跨组复制拖拽共用 modal 和计划；源兜底不复用拒绝兜底的组内复制 handler；完成 V08/V09 差异、逐项动作、顺序、取消、重试、结果定位和键盘路径。移除跨组复制直接 splice/persist 的绕行，但普通移动语义保持独立。

具体执行约定：

- 新建目标规则并只复制条件变体时，兜底必须由用户配置或明确携带源兜底；未配置不能 ready。切换整条复制需重新确认范围。
- 原有响应配置（包括已配置 headers、脚本、停用状态）完整保留，不能套用捕获响应头默认过滤。
- 同条件的响应指纹涵盖正文、类型、状态码、响应头和其他执行字段；二进制通过可靠内容指纹比较，不能以不同 resource key 判断不同内容，也不能把未知内容当相同。
- 完整规则重复判断忽略展示名称和对象 id，包含匹配、父级配置、启用状态及有序响应列表。组范围差异另行展示，不纳入被复制的字段。
- 合并只触及确认的响应项，不覆盖目标父级/目标独有项；新增条件变体置于目标条件之后、兜底之前，保留源新增项顺序；默认响应决策独立记录。结构检查无法证明无遮挡时明确未知，有样本时复用实际 pickVariant。
- 计划需携带源预期指纹、目标预期指纹、模式、明确的差异确认版本、精确位置和 fallback 决策；源/目标变化使确认失效，返回 stale-source/stale-target 后重新规划。已成功提交的同 operation 重试应先返回原结果，不因源后续变化重复执行。
- 扩展问题码：`parent-config-diff`、`source-unverified`、`incompatible-parent`、`missing-fallback`、`missing-resource`、`stale-source`；既有响应/兜底冲突复用通用问题码。确认未知不绕过类型错误和已知不可达。
- 计数区分源响应数、创建规则数、新增/更新变体数、兜底替换数、停用备选数、重复和主动跳过数；这些是有说明的分类，不能相加重复计算同一个新增项。全部重复返回无写入结果。

测试：唯一/多候选、不同 origin/method/family、父级 all/any 差异、请求改写、无样本、条件变体新建缺兜底、源兜底复制、多个无条件历史项、源停用项、默认响应替换、相同正文不同 status/header、完整重复、相同条件冲突、前序宽条件、菜单/拖拽一致、取消无写入、源/目标并发变更、双击重试、二进制副本与源分别删除、IDB/storage 故障。

完成门槛：两个入口功能完整；源快照前后不变；独立副本所有新身份唯一且资源可用；目标无隐式父级变更或兜底替换；真实引擎验证复制/合并后的顺序及匹配，不仅断言 storage。第一阶段仅“查看”，不提前展示撤销。P1-08 必须包含此包回归结果。

## 5. 第二阶段任务卡

### P2-01：journal、撤销和资源保留

覆盖范围补充：P1-09 的复制变体、复制规则、响应合并与捕获添加共同接入。历史记录保存明确 operation kind 及目标逆补丁；独立副本撤销删除本次创建对象，合并撤销只回退本次新增/更新/兜底替换。源对象不属于复制操作的写入/撤销范围。目标被后续编辑或新增引用时按冲突策略保留后续变更，不恢复整份旧规则快照。需额外测试复制后二进制共享、合并后插入新变体、后续编辑兜底、部分撤销和重启恢复。

**对应设计**：V07。**前置**：第一阶段队列、稳定引用和资源准备已经稳定。

实施：

1. 定义 operation journal：id、时间、targets、before/after 指纹、逆补丁、资源 pin、状态。
2. 默认最多 20 次、10 分钟撤销、资源预算 32 MiB；预算在确认前检查，超预算需用户明确继续且不伪造完整撤销。
3. 写 journal prepared → 队列提交规则和 operation 标识 → journal committed；启动时对账。
4. 撤销先对比 after 指纹和对象依赖；内容/优先级已改则报告冲突。
5. 删除新对象只在其未被后续操作扩展/依赖时执行；只恢复本次覆盖字段。
6. 明确选择后才部分撤销；通过同一队列写入新 revision、operation 标记，重复请求幂等。
7. 过期/限额淘汰时回收 pin；删除 Blob 前检查所有规则和未过期历史引用。
8. 备份恢复/清空/不兼容升级使相关历史失效，显示原因。

异常恢复表：

| 中断点 | 重启后处理 |
| --- | --- |
| journal 准备成功、规则未提交 | operation 标识不存在且目标没发布，清理 pending 资源 |
| 规则已提交、journal 尚未标记 | 根据同次提交的 operation 标识补成 committed |
| UI 未收到成功回执 | 查询 operation，返回相同结果，不再次插入 |
| 撤销已提交但 UI 超时 | 查询 undo operation，标已撤销 |
| 检测到未知外部整表写入 | 使无法验证的旧计划/历史失效，不按旧列表恢复 |

测试：每个中断点故障注入、旧 Blob 可恢复、预算淘汰、历史过期、后续编辑冲突、多组引用共享、恢复后失效。

完成门槛：撤销不会覆盖后续编辑或误删共享文件，重启结果可解释。

### P2-02：显式多组添加

**对应设计**：V05。**前置**：P2-01 完成。

实施：单条 modal 次级入口、多选组、主目标保留、其他空选、逐组选规则与动作、共享/本组条件、取消目标、最终组数和动作统计。一个 operation 准备全部资源，最新状态下统一发布。

“应用到同类冲突”必须先产生逐项可见的新 plan，不能给执行器一个“自动处理所有”开关。部分目标失败允许移除后重新确认，不出现未授权部分发布。

测试：只影响已选组、同名组、不同父级条件、一个组更新另一个新建、取消多组草稿、目标过期、统一失败、整个 operation 撤销。

完成门槛：多组行为与第一阶段每组单独操作的语义一致，默认模式仍是一个目标。

### P2-03：参数差异建议

**对应设计**：V06。

实施：

1. 对同接口可靠样本计算响应签名和可表达标量字段分布。
2. 单字段先行，组合字段限制最多 3 个；默认最多分析最近选中的 100 条/接口，超出时说明分析范围，原批量添加数量不受此限制。
3. 超出同步计算预算时分片或 worker 执行，支持取消；不阻塞条件输入。
4. 排除未确认的敏感/易变字段；分页降优先但不禁止。
5. 输出建议字段、样本覆盖数、冲突/未知数、解释；不输出伪确定性“100% 永远稳定”。
6. 应用前预览增删差异，只修改草稿；所有新条件仍经过规划器。

测试：同请求不同响应、字段相关不充分、缺失/重复/空值、单样本、联合字段、边界样本数、取消分析、用户输入期间建议过期。

完成门槛：建议和用户最终规则一致、无自动存储写入、分析范围可见。100 条/最多 3 字段为初始产品预算，调整需记录基准和文档。

### P2-04：批量字段模板与草稿撤销

**前置**：P2-03、共享条件生成器。

实施：按接口选字段模板、按每条请求生成各自条件、缺值标问题、跨接口显式选择、保留手工条件、草稿变更记录。撤销模板应用只反做模板引入的草稿变化，遇到后续手工编辑显示差异。

测试：不能把首条值复制给其他记录、原有手工行不被覆写、重复模板应用幂等、变更后冲突回流、撤销草稿不触碰 storage。

完成门槛：所有批量建议最终仍经逐项预览，不新增第二套提交逻辑。

### P2-05：最近操作、偏好和可访问性

**对应设计**：V07 和全部交互状态。

实施：

- 最近操作入口、状态/计数、查看定位、撤销及冲突面板；界面标题“最近添加与复制”，区分捕获添加、复制变体、复制规则、合并响应。主面板与 U-Network 均提供入口，共用历史读取与结果组件，避免主面板复制后必须打开录制页才能撤销。
- ToastHost 改为容器+独立动作或新增结果条，不能在 button 内嵌 button。
- 上次成功组按 origin 隔离、保存稳定 id；模板只存字段选择，不存样本值；多组选择不记为默认广播。
- 关闭/失败焦点恢复、live region、减少动效、窄容器、英文长文案、200% 缩放。

测试：过期结果、目标已删除、查看不存在对象、按键操作、提示自动收起时焦点仍在动作、明暗切换、敏感值不出现在 tooltip 和偏好存储。

完成门槛：示意中的结果能力都有真实后台支撑；没有只能鼠标使用的关键操作。

### P2-06：第二阶段集成验收

完整运行多组、建议、模板、跨组复制/合并及其撤销、历史、并发、后台中断恢复、二进制共享及原有回归。明确记录浏览器版本/数据来源档位、已验证范围和不支持条件。

完成门槛：所有计划能力都有产品入口、测试证据和文档；第二阶段清单不留“后续再细化”的未定义核心流程。

## 6. 状态机与 UI 接线

```text
closed → loading → editing ↔ resolving
                      ↓
                    ready → preparing → committing → success
                      ↑         ↓            ↓
                      └──── recoverable-error ┘
```

- 表单状态不是多个松散 boolean；modal loading/confirm disabled/close allowed 由同一状态派生。
- resolving 包括 ambiguous、parent reject、condition/default/shadow conflict。
- editing/ready 可关闭；有 dirty 草稿按视觉规格确认放弃。
- preparing 可取消并释放 pending 资源；committing 只能等待确定结果或进入 result-unknown 查询，不能当作已取消。
- success 才 emit committed 并关闭；“已存在”作为 no-write 结果关闭，不假装新增。
- 未提交的来源字段、建议和条件草稿只驻留当前会话；关闭时释放敏感内容。

## 7. 测试安排

| 套件 | 内容 | 加入时间 |
| --- | --- | --- |
| `verify-captured-add-plan.mjs` | 身份、条件、签名、问题码、规划输出 | P1-04/05 |
| `verify-rule-mutations.mjs` | 队列、并发、id 迁移、重复操作/中断 | P1-02/03 |
| `verify-captured-add.mjs` | 单条/批量真实 UI 和 fetch/XHR 回放 | P1-06/07 |
| `verify-rule-copy.mjs` | 变体/整条复制、合并、上层差异、兜底、资源、菜单/拖拽与真实引擎 | P1-09/08 |
| `verify-captured-distribute.mjs` | 多组明确选择/冲突/统一发布 | P2-02 |
| `verify-captured-undo.mjs` | 添加/复制/合并的 journal、逆补丁、Blob pin、恢复 | P2-01/06 |
| 参数建议纯逻辑用例 | 单/联合字段、模板/草稿反操作 | P2-03/04，优先放已有新纯逻辑套件 |

纯函数通过不替代实际引擎验证。真实浏览器断言需核对请求方法、URL、服务端收到的请求、最终响应正文/status/header，不能只检查“规则写进 storage”。

受影响工作包运行：`pnpm compile`、`pnpm lint`、相关纯逻辑/浏览器套件；样式变化执行 `pnpm fmt:style:check`；集成节点重新 `pnpm build` 后执行 `pnpm test:all` 和 `pnpm fmt:sfc:check`。

新增套件接入 `mock/run-all.mjs` 串行执行。构建产物必须与测试代码一致；故障注入只在测试 fixture 中，不能让任意页面发送消息切换产品存储故障模式。

## 8. 研发完成定义与交接

每个任务卡提交时必须包含：

1. 实际完成范围与关联 V/P 编号。
2. 数据兼容、失败恢复、目标定位的实现说明。
3. 有意义的测试结果；UI 任务附真实扩展亮/暗和窄屏截图。
4. 未完成限制明确写入文档，不用“全绿”推断未测场景不存在问题。
5. 不直接提交日志中的完整请求正文、cookie、token。

设计示意仅作布局和交互讨论，不接真实数据，不需要复用其 DOM/脚本。产品实现复用现有 Vue/Naive 组件和令牌，按任务卡逐步接线。

## 9. 发布与回退检查

- 后台初始化 ready/version 响应完成后才允许新旧面板写规则。
- 无法理解 mutation 协议的旧面板提示重新加载；避免新后台与旧全量写入混用。
- 新入口暂存开关或开发可达状态必须在阶段验收时明确开/关，不留下不可解释按钮。
- 第一阶段能独立交付，第二阶段入口晚于 journal/多组处理完成。
- 回退 UI 不回滚用户新建规则；已有受控 regex/变体仍走现有引擎。
- 完整版本降级没有并发协调能力，不能保证新旧客户端混用；把实际兼容范围写进发布说明。

## 10. 工作项状态

| 工作项 | 当前状态 | 交付证据 |
| --- | --- | --- |
| 产品完整规划 | 已写并按真实实现补充决策 | `unetwork-add-rules-plan.md` |
| 视觉交互规格 V01～V09 | 已写；当前真实扩展仍需窄屏、深色和缩放验收 | `unetwork-add-design.md` |
| 可操作示意 V01～V07 | 设计示意；V08/V09 尚未接入 | `design/unetwork-add-preview.html` |
| P1-01～P1-07 | 主流程已实施；仍需最终视觉验收 | `mock/e2e-unetwork.mjs`、`mock/verify-empty-responses.mjs` 和规划文档中的未完成项 |
| P1-09 跨组复制/合并 | 主规划器和入口已实施；完整冲突矩阵待验收 | `mock/verify-rule-copy-plan.mjs`、`mock/verify-variants.mjs` |
| P1-08 集成验收 | 进行中 | 完整套件和真实扩展截图矩阵 |
| P2-01 历史与整次撤销 | 主流程已实施；故障矩阵/部分撤销待补 | `mock/verify-rule-history.mjs`、`mock/verify-variants.mjs` |
| P2-02 多组分发 | UI 与统一单次提交已接入；逐组冲突及恢复测试待补 | `src/views/unetwork/modals/CapturedAddModal.vue`、`src/utils/rules/capturedAddPlan.ts` |
| P2-03/04 参数建议与模板 | 建议、条件编辑和撤销已接入；敏感值/编辑冲突用例待补 | `src/utils/rules/capturedSuggestions.ts`、`mock/verify-captured-add-plan.mjs` |
| P2-05 偏好与可访问性 | 部分实现；偏好和真实键盘/读屏矩阵待补 | `docs/unetwork-add-design.md` |
| P2-06 第二阶段集成验收 | 进行中 | 完整回归、故障恢复和视觉验收 |

实施时逐项更新，不因示意可点击就将研发任务标成完成。
