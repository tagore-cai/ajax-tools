# URL 与 Query 统一语义

规则匹配、拦截器、页面脚本、捕获展示和请求改写共用 `@ajax-tools/common-utils`。该包负责完整 URL 分层与无损参数读取，`qs` 只承担结构化 query 解析。

## URL 分层

`parseUrlParts(url, base?)` 基于浏览器标准 `URL` 拆分地址。`#/route?foo=1&foo=2` 的结果如下。

| 字段 | 值 |
| --- | --- |
| `hash` | `#/route?foo=1&foo=2` |
| `hashPath` | `/route` |
| `hashSearch` | `?foo=1&foo=2` |
| `hashQueryEntries` | `foo=1`、`foo=2` 两条有序记录 |

只有 `#/...` 会按 hash 路由处理。普通片段 `#section?foo=1` 作为完整 fragment 保留。

`searchEntries` 与 `hashQueryEntries` 使用 `URLSearchParams`，完整保留顺序、重复键、空值、`+` 和 `%xx` 的解码结果。

## 查询合并与优先级

规则条件中的 `query` 使用 `queryOf(url)`。标准 query 与 hash route query 分别解析后做顶层合并，hash route query 的同名键覆盖标准 query。

```text
https://app.test/orders?source=outer&keep=1#/route?source=route&tag=a&tag=b
```

最终查询值为 `{ source: 'route', keep: '1', tag: ['a', 'b'] }`，`hash` 字段值为 `/route`。

## 结构化参数

`qs@6.17.2` 将 query 解析成数组和嵌套对象。

| 输入 | 解析结果 |
| --- | --- |
| `tag=a&tag=b` | `tag: ['a', 'b']` |
| `tag[]=a&tag[]=b` | `tag: ['a', 'b']` |
| `ids[0]=a&ids[1]=b` | `ids: ['a', 'b']` |
| `filter[user][id]=1` | `filter: { user: { id: '1' } }` |

条件里的 `tag`、`filter.user.id` 和 `filter[user][id]` 都能读取对应值。条件路径只访问对象自身的属性。

## 多值匹配

query 条件针对数组值时，正向操作 `eq`、`contains`、`starts`、`ends`、`gt`、`lt`、`regex` 只要任一元素命中即成立。负向操作 `neq`、`ncontains` 要求所有元素都不命中，与原始单值语义保持互补。

`exists` 和 `nexists` 只判断 key 是否存在。`?debug=` 与 `#/route?debug=` 中的空值参数都算存在。

## 读取与写回边界

捕获列表、捕获快照与请求改写使用 `searchEntriesOf(url)`，读取 `#` 之前的实际 HTTP query。请求改写基于有序 pairs 执行 Set、Remove，保留未操作参数的顺序、重复项和首次位置。目标 URL 中的 hash 原样保留，HTTP query 改写作用于 `#` 之前的参数。

页面条件、拦截器 `params`、规则试算与高级脚本的 `queryStringParameters` 使用 `queryOf(url)`，因此能读取数组和嵌套结构。高级脚本中的查询对象使用 null prototype，常规属性读取、`Object.keys`、展开和 `Object.assign` 均可正常工作。

## 安全与降级

`qs` 固定使用以下限制，参数和原型安全选项由共享包集中管理。

| 选项 | 值 |
| --- | --- |
| `duplicates` | `combine` |
| `allowPrototypes` | `false` |
| `plainObjects` | `true` |
| `depth` | `8` |
| `arrayLimit` | `200` |
| `parameterLimit` | `2000` |
| `throwOnLimitExceeded` | `true` |

数组或参数数量超限、解析异常时，共享包降级为 `URLSearchParams` 浅层解析，重复裸键仍合并为数组，并继续使用 null prototype。原型污染字段会被过滤，`Object.prototype` 保持干净。

## 回归覆盖

- `pnpm test:common-utils` 覆盖 URL 分层、hash route、普通 fragment、重复键、数组、嵌套对象、合并优先级、原型安全和超限降级。
- `pnpm test:filters` 覆盖结构化 query 条件、多值操作符、普通与 hash query 合并及安全路径读取。
- `pnpm test:rewrite` 覆盖请求改写的有序 pairs、重复参数和 hash 原样保留。
- `captured-foundation`、`request-rewrite-e2e`、`request-rewrite-ui` 与 `verify-fn-args` 覆盖捕获、真实拦截链路、编辑器和高级脚本参数。
