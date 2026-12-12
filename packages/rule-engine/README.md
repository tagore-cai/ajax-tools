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

模型类型（`DefaultInterfaceObject`、`RequestScheme`、`ResponseVariant` 等）也由本包导出；应用侧 `src/types.ts` 重新导出，保持单一来源。
