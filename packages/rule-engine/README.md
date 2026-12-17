# `@ajax-tools/rule-engine`

Ajax Interceptor Tools 的规则语义层。它负责两分区规则模型、父规则选择、请求改写动作、静态 Mock 与真实响应转换选择，以及基于捕获样本的规则推演。

规则选择、动作计算和推演都是同步函数，不发送网络请求，也不读写存储。运行环境需要提供 `URL`、`URLSearchParams`、`TextDecoder` 等标准 Web API。扩展 UI、页面拦截脚本和测试共用这一份实现。

请求脚本执行、真实网络请求、规则持久化和捕获协议由宿主编排。仓库内的完整运行流程见 [`src/entrypoints/pageScript.ts`](../../src/entrypoints/pageScript.ts)。

## 工作区接入

当前包是仓库内的私有 workspace 包。`exports` 与 `types` 直接指向 `src/index.ts`，由仓库内的 TypeScript、Vite 或 WXT 编译流程消费。

```json
{
  "dependencies": {
    "@ajax-tools/rule-engine": "workspace:*"
  }
}
```

在工作区根目录执行 `pnpm install` 后即可直接导入。独立发布前需要补齐 ESM 与 `.d.ts` 构建产物，并把 `exports` 改为对应的 `dist` 入口。

URL 与 query 语义由 [`@ajax-tools/common-utils`](../common-utils/README.md) 提供，完整规则见 [`docs/url-query-semantics.md`](../../docs/url-query-semantics.md)。

## 从建模到推演

下面的示例构造一条同时包含请求改写、静态 Mock 和 JavaScript 响应转换的规则，并演示三个阶段的选择结果。

```ts
import {
  applyRequestActions,
  defaultInterface,
  defaultRequestScheme,
  defaultVariant,
  pickRequestScheme,
  pickStaticMock,
  pickTransform,
  queryOf,
  selectParent,
  simulate,
  type AjaxDataListObject,
  type FilterSubject,
  type RequestScheme,
  type ResponseVariant,
  type Rule,
  type RuleCandidate,
} from '@ajax-tools/rule-engine';

const requestScheme: RequestScheme = {
  ...defaultRequestScheme(),
  id: 'rewrite-preview',
  conditions: [{ id: 'c-tag', field: 'query', key: 'tag', op: 'eq', value: 'beta' }],
  actions: {
    url: 'https://qa.example.com/orders',
    querySource: 'original',
    query: [{ op: 'set', name: 'preview', value: '1' }],
    headers: [{ op: 'set', name: 'x-source', value: 'ajax-tools' }],
    body: {
      mode: 'fields',
      fields: [{ op: 'set', path: 'trace.preview', value: 'true' }],
    },
  },
};

const fallbackMock: ResponseVariant = {
  ...defaultVariant({ id: 'mock-error' }),
  responseText: '{"mock":true}',
  conditions: [{ id: 'c-error', field: 'query', key: 'error', op: 'eq', value: '1' }],
};

const js500: ResponseVariant = {
  ...defaultVariant({ id: 'js-500' }),
  language: 'javascript',
  responseText: 'return { ...JSON.parse(args.originalResponse), recovered: true }',
  conditions: [{ id: 'c-status', field: 'status', op: 'eq', value: '500' }],
};

const rule: Rule = {
  ...defaultInterface(),
  key: 'orders-rule',
  request: '/orders',
  matchMethod: 'POST',
  filters: [{ id: 'c-env', field: 'query', key: 'env', op: 'eq', value: 'test' }],
  lanes: {
    request: { enabled: true, schemes: [requestScheme] },
    response: { enabled: true },
  },
  responses: [fallbackMock, js500],
};

const group: AjaxDataListObject = {
  id: 'orders-group',
  summaryText: 'Orders',
  collapseActiveKeys: [],
  headerClass: '',
  interfaceList: [rule],
};

const pageUrl = 'https://app.example.com/orders';
const sample = {
  url: 'https://api.example.com/orders?env=test&tag=alpha&tag=beta',
  method: 'POST',
  protocol: 'fetch',
  transport: 'fetch',
  headers: { 'content-type': 'application/json' },
  body: '{"id":7}',
};

const subject: FilterSubject = {
  url: sample.url,
  method: sample.method,
  protocol: sample.protocol,
  headers: sample.headers,
  body: sample.body,
  query: queryOf(sample.url),
};

const candidate: RuleCandidate = { rule, group };
const parent = selectParent([candidate], {
  pageUrl,
  requestUrl: sample.url,
  method: sample.method,
  subject,
  transport: sample.transport,
});
if (!parent) throw new Error('No parent rule');

const selectedRequest = pickRequestScheme(parent.rule, subject);
const selectedMock = pickStaticMock(parent.rule, subject, sample.transport);
const next = selectedRequest
  ? applyRequestActions(
      { url: sample.url, method: sample.method, headers: sample.headers, body: sample.body },
      selectedRequest.actions,
    )
  : undefined;
const selectedTransform = pickTransform(parent.rule, subject, 500);
const preview = simulate({
  groups: [group],
  pageUrl,
  sample,
  statusAssume: 500,
});
```

示例结果如下。

```text
parent.rule.key === 'orders-rule'
selectedRequest?.id === 'rewrite-preview'
selectedMock === undefined
next?.url === 'https://qa.example.com/orders?env=test&tag=alpha&tag=beta&preview=1'
next?.body === '{"id":7,"trace":{"preview":true}}'
selectedTransform?.id === 'js-500'
preview.branch === 'rewrite'
preview.transform?.id === 'js-500'
preview.warnings // []
```

原始请求没有 `error=1`，所以静态 Mock 不命中。请求改写命中并修改目标 URL 与正文。真实响应返回 `500` 时，JavaScript 转换方案命中。这个选择顺序由宿主编排，推演函数使用同一套逻辑得到一致结果。

## 核心模型

### 规则与分组

一条规则由“匹配范围”和两个动作分区组成。

| 类型 | 说明 |
| --- | --- |
| `RuleGroup` / `AjaxDataListObject` | 分组、组级页面范围和规则列表 |
| `Rule` / `DefaultInterfaceObject` | 请求 URL、方法、页面范围及两个动作分区 |
| `RequestScheme` / `RequestRewriteScheme` | `rule.lanes.request.schemes` 中的请求改写方案 |
| `ResponseVariant` / `ResponseScheme` | `rule.responses` 中的响应处理方案 |
| `RuleFilter` / `RuleCondition` | 规则、方案和页面范围共用的条件结构 |

旧调用方使用的类型别名继续导出，新代码建议优先使用 `Rule`、`RuleGroup`、`RequestScheme`、`ResponseVariant` 和 `RuleFilter`。

### 两分区模型

```ts
import type { RequestScheme } from '@ajax-tools/rule-engine';

interface RuleLanes {
  request: {
    enabled: boolean;
    schemes: RequestScheme[];
  };
  response: {
    enabled: boolean;
  };
}
```

响应方案数组沿用规则上的 `responses` 字段。`lanes` 是新模型的标记，规则没有 `lanes` 时会被选择函数忽略。`dropLegacyRules(groups)` 会过滤这些旧规则并返回被忽略的数量，旧扁平规则需要重新创建。

`normalizeRule(rule)` 会就地补齐 `responses` 与请求/响应方案（`lanes.request.schemes` 和 `responses`）的 `conditions` 数组，并保留数组引用。它不会生成兜底方案、补全 ID 或迁移旧规则。

`isCurrentRule(rule)` 要求 `lanes.request` 与 `lanes.response` 均为对象；缺少 `lanes` 或分区结构畸形的数据按旧结构/无效规则忽略，相关读取函数不会抛异常。

### 执行阶段

响应方案的执行阶段由内容形态推导。

- `language` 为 `javascript` 或 `js` 时属于 `transform`，先发送真实请求，再在响应返回后执行转换。
- JSON、文本、HTML、XML 等普通内容属于 `mock`，请求阶段直接返回配置内容。
- SSE、WebSocket 和二进制固定属于 `mock`。

`variant.executionMode` 是编辑器写入的派生展示字段。运行期通过 `executionModeOf(variant)`，按 `language`、`binaryKey` 和 `streamKind` 重新判定阶段。在 JavaScript 转换方案中，`bodyMode: 'passthrough'` 可以保留真实响应正文并修改状态码或响应头。方案需要至少配置状态码、响应头或脚本文本，才会被 `isResponseSchemeConfigured()` 视为已配置。

`isResponseSchemeConfigured(variant)` 会忽略空的行占位。`bodyMode: 'replace'` 即使 `responseText` 为空也会被视为已配置，用于明确返回空响应。空方案不参与匹配，也不用于遮挡后续规则。

### URL 匹配

| `matchType` | 行为 |
| --- | --- |
| `normal`、`contains` 或未知值 | 请求 URL 包含 `request` |
| `regex` | 用 `request` 作为正则匹配请求 URL |
| `eq` | 完整字符串相等 |
| `neq` | 完整字符串不等 |
| `ncontains` | 不包含 `request` |

`request` 为空时规则 URL 不命中。`matchMethod` 为空表示任意方法，否则与上下文中的 `method` 做大小写敏感比较。调用方应先把请求方法转换为大写。

`pageUrlFilter` 和 `group.pageUrlFilter` 使用正则语义，支持 `/pattern/flags` 与裸正则。空值表示不限页面。组级 `filter` 只处理页面维度，允许的字段为 `host`、`path`、`query`、`hash` 和 `protocol`。

## 选择与执行顺序

### 父规则选择

调用方按“分组从上到下、组内规则从上到下”构造 `RuleCandidate[]`。`selectParent()` 按传入顺序返回第一条命中的父规则，不重新排序，也不按 URL 匹配方式的精确度加权。

一条父规则参与选择需要同时满足以下条件。

- 规则带有 `lanes`，且 `open !== false`。
- 当前页面命中组页面正则、组级筛选条件和规则级 `pageUrlFilter`。页面 URL 为空时，组范围按全部页面试为命中。
- `request` 与 `matchType` 命中请求 URL。
- `matchMethod` 为空，或与当前请求方法精确相等。
- 父规则 `filters` 命中。父规则条件中的 `status` 行会被忽略，因为请求发出前还无法取得响应状态。
- 至少一个开启的分区中存在启用且已配置的方案。

第一条父规则胜出后，后续阶段都只在它内部选择。父规则的条件全部满足但内部方案未命中时，请求按原样继续，不会回退到后面的父规则。

### 三个执行点

选中父规则后，三个执行点分别在各自阶段内按列表顺序做 first-match。

1. `pickRequestScheme(rule, subject)` 从请求分区中选择第一个启用、已配置、非 `status` 条件命中的请求方案。
2. `pickStaticMock(rule, subject, transport)` 从响应分区选择第一个启用、已配置、执行阶段为 `mock`、传输层兼容且请求条件命中的静态 Mock。
3. `pickTransform(rule, subject, status)` 在真实响应返回后，从响应分区选择第一个启用、已配置、执行阶段为 `transform` 且条件命中的方案。转换方案支持 `status` 条件。

请求方案和静态 Mock 都基于原始请求快照求值。请求改写后的 URL、参数和请求头不会参与同一请求的静态 Mock 条件。转换方案继续使用原始请求快照，并叠加真实响应 `status`。

宿主推荐按照以下顺序执行。

```text
selectParent
  → pickRequestScheme(original)
  → pickStaticMock(original)
      ├─ 命中 → 构造 request.mock，短路，不发送真实请求
      └─ 未命中 → 应用 pickRequestScheme → 发送真实请求
                      → 响应返回 → pickTransform(original + status)
```

静态 Mock 命中后直接返回配置内容，请求改写不会应用。即使 JavaScript 转换方案在 `responses` 中排在更靠前的位置，静态 Mock 的选择也只比较静态方案，并由宿主在发请求前短路。

`mockCompatibleWithTransport()` 约束流 Mock 的传输层。WebSocket Mock 只在 `transport === 'websocket'` 时生效。SSE Mock 适用于除 WebSocket 以外的传输层，包括 Fetch、XHR 和 EventSource。普通 Mock 没有传输层限制。

响应方案没有自动兜底。需要兜底时，在列表末尾显式添加一条无条件的启用方案即可，因为空条件列表会被视为全部命中。

## 筛选条件与 query

### `FilterSubject`

条件求值围绕 `FilterSubject` 进行。

| 字段 | 说明 |
| --- | --- |
| `url` | 当前请求或页面 URL |
| `method` | 请求方法，建议大写 |
| `protocol` | 来源或传输标记，例如 `fetch`、`xhr`、`http` |
| `status` | 真实响应状态码 |
| `headers` | 对象、二维数组或 `{ name, value }` 数组 |
| `body` | 原始或已解析请求体 |
| `bodyUnavailable` | 正文未能捕获时为 `true` |
| `query` | 可选的已解析 query 对象，缺省时由 `queryOf(url)` 解析 |

可用字段包括 `url`、`method`、`protocol`、`header`、`query`、`body`、`status`、`host`、`path` 和 `hash`。`VARIANT_FILTER_FIELDS` 用于请求方案和静态 Mock 的预响应条件，`FILTER_FIELDS` 包含真实响应阶段的 `status`，`PAGE_FILTER_FIELDS` 只保留页面维度。请求方案与静态 Mock 选择时还会在内部忽略 `status` 行，JavaScript 转换方案才会对 `status` 求值。

### 条件运算

`RuleFilter` 支持 `eq`、`neq`、`contains`、`ncontains`、`starts`、`ends`、`exists`、`nexists`、`gt`、`lt` 和 `regex`。

- `filterMode` 默认为 `all`，也可设为 `any`。空条件列表视为满足。
- 请求头键名匹配不区分大小写。
- `bodyUnavailable: true` 时，所有 `body` 条件都返回 `false`，负向运算也不会把不可读正文判成字段缺失。
- 正则支持 `/pattern/flags` 和裸正则，`g`、`y` 标记的 `lastIndex` 会在每次匹配前重置。非法正则在求值时退化为永不命中，可使用 `isValidRegex()` 或 `hasInvalidRegex()` 在保存前校验。

### 结构化 query

`queryOf(url)` 合并标准 query 与 `#/route?...` 的 hash route query，顶层同名键由 hash route query 覆盖。

- `#/route?foo=1` 的 `query.foo` 为 `'1'`，`hash` 字段为 `'/route'`。
- 普通片段 `#section?foo=1` 不参与 query 解析，`hash` 字段保留完整的 `'section?foo=1'`。
- 支持重复裸键、`tag[]`、`ids[0]` 和 `filter[user][id]`。条件 key 可写 `filter[user][id]` 或 `filter.user.id`。
- `query` 与 `body` 路径支持 `a.b`、`a.b[0].c`、`["a.b"]` 和可选的 `$.` 前缀，读取只访问对象自有属性。
- query 数组的正向运算 `eq`、`contains`、`starts`、`ends`、`gt`、`lt`、`regex` 在任一元素命中时成立。`neq` 和 `ncontains` 在所有元素都不命中时成立。
- `exists` 判断值是否为 `null` 或 `undefined`，`?debug=` 的空字符串仍算存在，且可作为 `eq ''` 的比较值；字段缺失时，`neq` 和 `ncontains` 成立，其余比较运算不成立。`gt` / `lt` 对空字符串不成立。
- `regex` 条件的源字符串在求值前会去除首尾空白（与 `isValidRegex()` / `hasInvalidRegex()` 校验一致）。

```ts
import { matchesFilter, queryOf } from '@ajax-tools/rule-engine';

queryOf('https://app.example.com/?foo=outer&keep=1#/orders?foo=route&tag[]=a&tag[]=b');
// { foo: 'route', keep: '1', tag: ['a', 'b'] }

const subject = {
  url: 'https://api.example.com/orders?tag=alpha&tag=beta&filter[user][id]=7',
  method: 'POST',
};

matchesFilter(
  { id: 'c1', field: 'query', key: 'tag', op: 'eq', value: 'beta' },
  subject,
); // true

matchesFilter(
  { id: 'c2', field: 'query', key: 'filter[user][id]', op: 'eq', value: '7' },
  subject,
); // true
```

结构化 query 使用 `qs@6.17.2`，限制为深度 `8`、单个数组 `200` 项、参数总数 `2000`。解析结果使用 null-prototype 对象，调用方自有代码应使用 `Object.hasOwn()`。超过限制或解析异常时，结果降级为 `URLSearchParams` 浅层解析，重复键仍会合并为数组。

## 请求改写动作

`applyRequestActions(input, actions)` 会返回新的计算结果，不修改入参。执行顺序固定为 URL 与 query 基础、query 操作、请求头操作、method、请求体。

### URL 与 query 操作

- `actions.url` 表示目标协议、主机、路径及可选的目标 query，必须是绝对 `http` 或 `https` URL。
- `querySource` 显式设置为 `'original'` 时保留原 query，并忽略目标 URL 自带的 query。
- `querySource: 'target'` 使用非空 `queryBase`，未提供时使用目标 URL 自带的 query。
- 目标 URL 自带 query 且 `querySource` 未填写时，校验返回 `url-has-query`，执行时抛出 `RequestActionError`。
- `query` 操作按行顺序执行。`set` 会删除同名全部旧值，在首次出现位置插入单个新值，原键不存在时追加到末尾。`remove` 删除同名全部值。未操作的参数保持顺序与重复项。
- 改写只作用在 `#` 之前的 HTTP query，hash 路由自身的 query 保持原样。设置 `actions.url` 时，目标 URL 的 hash 会替换原 hash。
- 发生 URL 或 query 改写后，query 会通过 `URLSearchParams` 重新编码，`%20` 等编码写法可能规范化为 `+`。没有 URL 或 query 动作时，原 URL 保持原样。

### 请求头与 method

- 请求头操作按行顺序执行，名称匹配不区分大小写。
- `set` 会删除同名不同大小写的旧项，并写入小写 key。未涉及的原请求头保留原写法。
- 浏览器禁止页面设置的请求头会列入 `restrictedHeaders`，调用方可据此提示用户。浏览器运行时仍可能静默丢弃这些头。
- `actions.method` 会去除空白并转换为大写；留空时保持原方法。非法 token 会在校验与执行阶段报 `method-invalid`。
- 最终方法为 `GET` 或 `HEAD` 且原请求带正文时，结果会移除 `body`、`content-type` 和 `content-length`，并把 `bodyRemoved` 设为 `true`。

### 请求体模式

| `body.mode` | 行为 |
| --- | --- |
| `keep` | 保持请求体 |
| `fields` | 按点分隔路径修改 JSON 对象字段 |
| `replace` | 用 `text` 整段替换请求体，校验阶段要求非空文本为合法 JSON |
| `raw` | 用 `text` 原样替换请求体，不校验 JSON |

`fields` 模式会深拷贝并重新序列化 JSON 对象。原请求体为空时按 `{}` 处理，`bodyUnavailable: true` 时抛出 `body-not-json`。字段路径只支持点分隔对象属性，数组下标、引号、方括号和 `__proto__`、`prototype`、`constructor` 都会被拒绝。`set` 的 `value` 是 JSON 文本，布尔值写 `'true'`，字符串写 `'"text"'`。

最终方法为 `GET` 或 `HEAD` 时，请求体动作不会写入正文。

### 脚本模式与校验

`actions.script` 中任一字段填写非空内容后会启用脚本模式。此时 `hasScriptActions` 为真，`applyRequestActions()` 只返回当前输入的基线结果，不执行任何结构化动作。高级脚本由宿主执行，`simulate()` 会把这类请求标记为 `changesUnknown: true`。

`validateRequestActions(actions, sample?)` 返回问题列表，不抛出异常。传入 `sample` 时还会实际计算一次动作，从而发现原正文无法解析等运行期问题。`RequestActionError.code` 可能为以下值。

- `url-invalid`
- `url-has-query`
- `method-invalid`
- `header-name`
- `header-value`
- `body-not-json`
- `body-path`
- `body-json`

错误对象的 `index` 可定位到具体请求头或请求体操作行（`remove` 请求头不校验未使用的 `value`）；同一问题在静态检查与 `sample` 计算中都会出现时只返回一次。`requestActionCounts(actions)` 按有效操作行生成摘要（空名称行、`keep` 模式与缺少 `url` 的 `querySource` 不计数），`createRequestActions()` 返回空动作对象。`fields` 模式下 `remove` 不存在的嵌套路径是无操作，不会创建中间对象。

## 捕获样本推演

### 候选与完整推演

`listParentCandidates(groups, pageUrl, sample)` 按全局顺序列出 URL、方法和页面范围可能命中的父规则，并为每条候选给出顺序号和 `active` 状态。它不计算父规则 `filters`，也没有执行方案条件，因此适合做候选预览。

`simulate({ groups, pageUrl, sample, draft?, statusAssume? })` 使用与宿主相同的选择函数和动作算法，给出保存规则或草稿后这次样本的预计分支。传入 `draft` 时会对规则列表做 JSON 深拷贝，再在内存中拼接草稿，不修改调用方数据。传入草稿的规则应能通过 JSON 序列化。

`branch` 的含义如下。

| 分支 | 含义 |
| --- | --- |
| `inactive` | 目标父规则或草稿未参与选择 |
| `mock` | 静态 Mock 命中并短路 |
| `rewrite` | 静态 Mock 未命中，请求改写方案命中 |
| `real` | 静态 Mock 与请求改写均未命中，请求按原样发送 |

静态 Mock 和请求改写同时命中时，`branch` 为 `mock`，结果包含 `mock-shadows-request` 警告，`changes` 不计算。`statusAssume` 用于模拟真实响应状态并选择转换方案。未传 `statusAssume` 时，`transformPending` 为 `true`，`transform` 保持为空。

JavaScript 转换发生在真实响应返回后，因此即使 `statusAssume` 选中了转换方案，`branch` 仍保持 `rewrite` 或 `real`。脚本模式会设置 `changesUnknown`，结构化动作失败时会在 `changesError` 中给出错误码。

`headersUnknown` 表示样本没有捕获到请求头，`bodyUnknown` 对应 `bodyUnavailable: true`。这些标记用于提示试演结果不完整。

### 遮挡诊断

`simulate()` 会返回以下警告。

- `parent-shadowed`，更靠前的父规则会先命中。
- `parent-disabled`，目标父规则处于关闭状态。
- `parent-inactive`，目标父规则没有可生效的方案。
- `request-lane-off`，请求分区关闭。
- `mock-shadows-request`，同一规则中的静态 Mock 会先于请求改写短路。

`coveringMockOf(rule, requestScheme, transport?)` 用于判断请求方案是否被同一规则内的静态 Mock 完全覆盖。它只识别确定关系，要求两边 `conditionMode` 都为 `all`，且 Mock 的每条非 `status` 条件都出现在请求方案中。流 Mock（SSE / WebSocket）还需通过可选的 `transport` 确认兼容，未传 `transport` 时不报确定覆盖；其余布尔组合需要结合实际样本使用 `simulate()` 判断。

`subjectOfSample(sample)` 会把缺失的 `protocol` 设为 `'http'`，并用 `queryOf(sample.url)` 生成结构化 query，便于直接交给 `selectParent()` 和方案选择函数。

## 公开导出

### 默认值与常量

`defaultInterface`、`defaultRequestScheme`、`defaultAjaxDataList`、`defaultVariant`、`createLanes`、`createRequestActions`、`newVariantId`、`HTTP_METHOD_MAP`、`COLOR_MAP`

### 两分区、类型与归一化

`isCurrentRule`、`requestSchemesOf`、`responseSchemesOf`、`hasScriptActions`、`hasRequestActions`、`isRequestSchemeConfigured`、`isResponseSchemeConfigured`、`ruleHasActiveScheme`、`laneSummaryOf`、`dropLegacyRules`、`ruleKindOf`、`variantKindOf`、`isJavaScriptLanguage`、`executionModeForLanguage`、`executionModeOf`、`RULE_KIND_LABEL`、`languageToStreamKind`、`ruleKindToLanguage`、`normalizeRule`、`normalizeRules`、`hasVariantContent`、`binaryKeysOf`

### URL、页面与条件匹配

`testRegExp`、`strToRegExp`、`matchRuleUrl`、`matchPageUrl`、`isValidRegex`、`parsePath`、`getByPath`、`normalizeBody`、`queryOf`、`headerOf`、`valueOfFilter`、`matchesFilter`、`matchFilters`、`splitFilters`、`hasInvalidRegex`、`sanitizePageFilters`、`groupMatchesPage`、`unmatchedGroupCount`、`isValidStatusCode`、`parseStatusCode`、`statusCodeState`

常量包括 `FILTER_FIELDS`、`VARIANT_FILTER_FIELDS`、`PAGE_FILTER_FIELDS`、`KEYED_FIELDS`、`VALUELESS_OPS` 和 `FILTER_OPS`。

### 方案选择

`parentFilters`、`parentFiltersPass`、`ruleMatchesRequest`、`parentMatches`、`selectParent`、`pickRequestScheme`、`mockCompatibleWithTransport`、`pickStaticMock`、`pickTransform`

### 请求动作

`RESTRICTED_REQUEST_HEADER`、`isRestrictedRequestHeader`、`applyRequestActions`、`validateRequestActions`、`requestActionCounts`、`RequestActionError`

### 捕获推演

`subjectOfSample`、`listParentCandidates`、`simulate`、`coveringMockOf`

### 主要类型

模型类型包括 `Rule`、`RuleGroup`、`DefaultInterfaceObject`、`AjaxDataListObject`、`RuleLanes`、`RuleFilter`、`RuleCondition`、`RequestScheme`、`RequestRewriteScheme`、`ResponseVariant`、`ResponseScheme`、`SchemeExecutionMode`、`RequestActions`、`RequestScriptActions`、`RequestBodyAction`、`RequestBodyMode`、`QueryOperation`、`HeaderOperation`、`BodyFieldOperation`、`FilterField`、`FilterOp`、`FilterMode` 和 `BinaryMetaInfo`。

辅助类型包括 `LaneSummary`、`RuleKind`、`KindFields`、`FilterSubject`、`StatusCodeState`、`RuleCandidate`、`RuleMatchContext`、`EffectiveRequestInput`、`RequestChange`、`RequestActionResult`、`RequestActionIssueCode`、`RequestActionIssue`、`SampleRequest`、`SchemeDraft`、`SimulationInput`、`SimulationWarning`、`Simulation` 和 `ParentCandidate`。

入口采用显式导出，新增公开成员需要主动维护。类型契约在 `test/api.types.ts`，运行期导出由 `mock/verify-package-api.mjs` 校验。

## 使用边界

- 规则方法比较使用大小写敏感字符串，`selectParent()` 和 `simulate()` 会按传入值求值。调用方应传入大写请求方法，并保持规则 `matchMethod` 与之一致。
- `host`、`path`、`hash` 和 `protocol` 条件依赖绝对 URL 解析。相对 URL 可用于 `queryOf()` 的 query 读取，不适合依赖完整 URL 分层的条件。
- 请求和响应脚本由宿主编译执行，`applyRequestActions()` 只计算结构化动作。
- `simulate()` 面向捕获样本预检，结果依赖样本是否完整。真实浏览器行为、网络状态和脚本执行结果仍由运行环境决定。
- `normalizeRule()` 会修改传入对象。需要保留原数据时，调用方应先自行克隆。
- 旧规则没有 `lanes` 时不会参与选择，也不会被自动迁移。
