# 响应头与请求头：headers 字段的语义歧义

## 结论先行

\`headers\` 这个字段名在代码里承载了**两种完全不同的语义**，存量数据里无法区分。本文记录歧义现状与处理决定：**只留文档说明，不动数据**。

## 两种语义

| 字段 | 位置 | 实际作用 |
| --- | --- | --- |
| \`rule.headers\` | \`DefaultInterfaceObject.headers\` | **请求头覆写**。pageScript 的 \`request()\` 阶段读它，合并进 \`request.headers\` |
| \`variant.responseHeaders\` | \`ResponseVariant.responseHeaders\` | **响应头覆写**。\`response()\` 阶段读它，合并进 \`response.headers\` |

关键代码：

\`\`\`ts
// 请求头：改的是发出去的请求
if (headers) {
  request.headers = { ...request.headers, ...override };
}

// 响应头：改的是页面拿到的响应
const overrideHeaders = parseHeaderText(matched.headers);
if (overrideHeaders) {
  response.headers = { ...response.headers, ...overrideHeaders };
}
\`\`\`

## 歧义从哪来

早期版本 UI 上把 \`rule.headers\` 标成「响应头」，但引擎一直按**请求头**处理。结果是：

- 用户以为自己改的是响应头，实际改的是请求头
- 改完发现"没生效"（因为响应头确实没变），但请求头已经被改掉了

这个语义错位在引入响应变体后才被拆开：变体有自己的 \`responseHeaders\`，语义明确是响应头。

## 处理决定

**不动存量数据。** 理由：

1. 存量 \`headers\` 可能有值，且用户已经按"当时以为的语义"配好了。做迁移脚本无法判断用户当初的意图——强行搬去 \`responseHeaders\` 会让原本生效的请求头覆写失效。
2. 语义歧义只在**老数据**上存在。新数据两条路径已经分开，UI 上也分别标了「响应头」（变体）与请求头覆写（规则弹窗的「请求」页）。
3. 迁移风险大于收益：改错会丢用户已配的规则，而歧义本身不会导致新错误。

## 给后续维护者的提示

- 看到 \`headers\` 字段，先确认它属于 \`rule\` 还是 \`variant\`，不要按字段名猜语义
- 新增 header 相关功能时，一律用带方向的名字：\`requestHeaders\` / \`responseHeaders\`
- 如果要清理存量歧义，必须先有「如何判断用户意图」的方案，不能只按字段名搬

## 响应头覆写的实现要点

响应头能生效依赖两处配合，改动时不要漏：

1. **pageScript 的 \`response()\`**：把 \`matched.headers\` 解析后合并进 \`response.headers\`
2. **XHR 拦截器的 \`getResponseHeader\`**：真实 XHR 的响应头已经定死改不了，必须在 wrapper 上放一份合成结果，读取时优先用它

漏掉第 2 点会表现为：规则配了响应头，\`response.headers\` 里也确实有，但页面调 \`xhr.getResponseHeader()\` 拿到的还是 \`null\`。

mock 路径（流式 / 二进制）不发真实请求，真实 XHR 上没有任何响应头，同样依赖 wrapper 上的 \`__headers\`。
