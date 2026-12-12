# @ajax-tools/rule-engine

Ajax Interceptor Tools 的规则语义层：两分区模型（请求改写 / 响应处理）、父规则选择、请求动作计算、样本推演。

- 纯 TypeScript，无 DOM、无 chrome API、无存储依赖；扩展 UI、页面引擎和测试共用同一套函数。
- 响应方案顺序即优先级，没有自动兜底；执行阶段由内容形态决定（JavaScript 转换，其余静态 Mock）。
- 请求动作覆盖 URL/query/header/method/JSON body 与进阶脚本，GET/HEAD 会移除请求体与派生头。

```ts
import { selectParent, pickStaticMock, applyRequestActions } from '@ajax-tools/rule-engine';

const parent = selectParent(candidates, {
  pageUrl, requestUrl, method: 'POST', subject,
});
const mock = parent ? pickStaticMock(parent.rule, subject, 'fetch') : undefined;
const next = applyRequestActions({ url, method, headers, body }, scheme.actions);
```

`simulate()` 用同一套选择函数给出「保存后这条捕获样本会走哪个分支」的预检结果，供捕获创建界面使用。

## 公开 API（稳定面）

模型类型由本包导出，并提供稳定别名（旧名字保留，避免一次性改动所有调用方）：

```ts
type Rule = DefaultInterfaceObject;
type RuleGroup = AjaxDataListObject;
type ResponseScheme = ResponseVariant;
type RequestRewriteScheme = RequestScheme;
type RuleCondition = RuleFilter;
```

公开函数按职责分组：

- 模型：`defaultInterface` / `defaultRequestScheme` / `defaultAjaxDataList` / `createLanes` / `dropLegacyRules`
- 类型与阶段：`ruleKindOf` / `variantKindOf` / `executionModeOf` / `executionModeForLanguage`
- 匹配：`matchRuleUrl` / `matchPageUrl` / `matchesFilter` / `groupMatchesPage` / `parseStatusCode`
- 方案：`normalizeRule` / `pickStaticMock` / `pickTransform` / `pickRequestScheme` / `selectParent`
- 请求动作：`applyRequestActions` / `validateRequestActions` / `requestActionCounts`
- 捕获推演：`simulate` / `listParentCandidates` / `subjectOfSample`

入口是显式导出（不是 `export *`）：新增导出需要有意为之，避免内部辅助函数意外变成别人的依赖。类型契约在 `test/api.types.ts`，运行期导出由 `mock/verify-package-api.mjs` 校验。

这里是语义化版本控制的稳定面：新增字段/函数可以，删除或改变含义需要 major。
