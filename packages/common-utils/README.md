# `@ajax-tools/common-utils`

规则引擎、拦截器和面板共用的底层工具包，收纳 URL/query 与 header 等跨包通用纯函数，避免在各消费方重复实现。

## URL / query 语义

- `parseUrlParts()` 负责拆分 URL。没有 `base` 时要求绝对 URL；`search` 和 `hash` 均保留前导符号；`base` 为协议、userinfo（若存在）、主机与路径的组合，不含 query / hash，供 URL 重写保留凭据。
- 只有 `#/...` 形式的 hash 会按路由拆分：`#/route?foo=1` 得到 `hashPath: '/route'`、`hashSearch: '?foo=1'`；普通片段 `#section?foo=1` 作为完整 fragment 保留，得到 `hashPath: 'section?foo=1'`、`hashSearch: ''`。
- `searchEntries` 与 `hashQueryEntries` 使用 `URLSearchParams` 读取，保留参数顺序、重复项和空值。
- `parseQueryString()` 使用 `qs@6.17.2` 解析数组与嵌套结构，并启用原型安全、深度、数组和参数数量限制。数组或参数数量超限、或解析异常时退回 `URLSearchParams` 浅层解析：重复键合并为数组，结果使用 null prototype，并返回可用的解析结果。
- `queryOf()` 合并标准 query 和 hash route query；顶层同名键以 hash route query 为准。
- `searchEntriesOf()` / `hashQueryEntriesOf()` 是面向有序 entries 消费方的便捷入口；未传 `base` 时与 `queryOf()` 一样使用占位 base 解析相对 URL，非法 URL 返回空数组。

请求改写继续使用有序 `QueryEntry`，并保留原始参数顺序。

## Header 工具

- `isValidHeaderName(name)`：RFC 7230 token 校验（header 名与 HTTP method 共用）。
- `headerValue(headers, name)`：大小写不敏感读取；兼容普通对象、`Headers`/`Map`、`[name, value]` 与 `{ name, value }` 数组。
- `hasHeader(headers, name)`：区分「不存在」与「存在但为空串」。
- `normalizeHeaders(headers)`：归一化为小写 key 的纯对象；同名重复项按 `Headers` 语义用 `, ` 合并。
- `setHeader` / `removeHeader`：大小写不敏感地设置（写入小写 key）或移除单个 header。
- `mergeHeaders(base, override)`：`override` 中的同名项大小写不敏感地覆盖 `base`，返回新对象。
- `parseHeaderLines(text)`：解析 `Name: value` 多行文本（值内可含逗号），忽略非法行。

拦截器的 `formatHeaders`、规则引擎的条件 `header` 匹配与请求头改写、页面脚本的响应头覆盖都复用这一套实现。
