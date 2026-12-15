# `@ajax-tools/common-utils`

规则引擎、拦截器和面板共用的底层工具包。当前先收纳 URL/query 解析，后续跨包通用纯函数也可继续放在这里，避免在各消费方重复实现。

## URL / query 语义

- `parseUrlParts()` 负责拆分 URL。没有 `base` 时要求绝对 URL；`search` 和 `hash` 均保留前导符号。
- 只有 `#/...` 形式的 hash 会按路由拆分：`#/route?foo=1` 得到 `hashPath: '/route'`、`hashSearch: '?foo=1'`；普通片段 `#section?foo=1` 作为完整 fragment 保留，得到 `hashPath: 'section?foo=1'`、`hashSearch: ''`。
- `searchEntries` 与 `hashQueryEntries` 使用 `URLSearchParams` 读取，保留参数顺序、重复项和空值。
- `parseQueryString()` 使用 `qs@6.17.2` 解析数组与嵌套结构，并启用原型安全、深度、数组和参数数量限制。数组或参数数量超限、或解析异常时退回 `URLSearchParams` 浅层解析：重复键合并为数组，结果使用 null prototype，并返回可用的解析结果。
- `queryOf()` 合并标准 query 和 hash route query；顶层同名键以 hash route query 为准。
- `searchEntriesOf()` / `hashQueryEntriesOf()` 是面向有序 entries 消费方的便捷入口；未传 `base` 时与 `queryOf()` 一样使用占位 base 解析相对 URL，非法 URL 返回空数组。

请求改写继续使用有序 `QueryEntry`，并保留原始参数顺序。
