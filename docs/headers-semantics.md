# 响应头与请求头：headers 字段的语义歧义

## 结论先行

\`headers\` 这个字段名在代码里承载了**两种完全不同的语义**，存量数据里无法区分。

**2026-12 更新：歧义已经修掉，不是只留文档。** 原判断「新数据两条路径已经分开」是错的——\`applyVariant()\` 把 \`variant.responseHeaders\` 铺进了同一个 \`headers\` 字段，于是**变体配的响应头会被当作请求头发给真实服务端**，反向也成立。现在两条路径真正分开（\`headers\` 只进 \`request()\`，响应头只走 \`responseHeaders\` 进 \`response()\`），存量按**格式**判别意图归位，见 §处理决定。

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

引入响应变体后变体有了语义明确的 \`responseHeaders\`，但 \`applyVariant()\` 又把它铺回 \`headers\` 供下游读取，错位因此从「字段名歧义」升级成「运行期互相污染」。

## 处理决定

**不写迁移脚本，但读时按格式判别归位**（\`normalizeRule()\`）：

两边要求的格式**互斥**，所以格式本身就是意图证据：

| 存量 \`rule.headers\` | 判别 | 去处 |
| --- | --- | --- |
| \`content-type: application/json\` 多行 | 响应头意图 | 兜底变体的 \`responseHeaders\` |
| \`{"x-token":"t"}\` 合法 JSON | 请求头意图 | 留在 \`rule.headers\` |

理由：

1. 存量 \`headers\` 是用户按"当时以为的语义"配的，批量改写 storage 一旦判错就是不可逆地改掉真实请求。读时判别可回滚、对旧版本无害。
2. 判别依据是格式而不是字段名，不需要猜——请求头覆写走 \`getOverrideText(..., toJson = true)\`（必须是 JSON 或 JS 函数体），响应头走 \`parseHeaderText\`（必须是 \`k: v\` 行）。写成 JSON 的不可能是响应头意图，反之亦然。
3. JS 函数体形式的请求头（\`return { ... }\`）不满足 \`k: v\` 行判定，留在原位，不会被误搬。

UI 侧：规则弹窗只剩「请求头覆写（JSON）」，响应头只在变体行与变体编辑器里，两处都写明格式。

## 给后续维护者的提示

- \`rule.headers\` 现在**只有一个语义**：请求头覆写。响应头一律 \`responseHeaders\`，不要新增不带方向的 \`headers\` 读取点
- 新增 header 相关功能时，一律用带方向的名字：\`requestHeaders\` / \`responseHeaders\`
- 如果要清理存量歧义，必须先有「如何判断用户意图」的方案，不能只按字段名搬

## 响应头覆写的实现要点

响应头能生效依赖两处配合，改动时不要漏：

1. **pageScript 的 \`response()\`**：把 \`matched.headers\` 解析后合并进 \`response.headers\`
2. **XHR 拦截器的 \`getResponseHeader\`**：真实 XHR 的响应头已经定死改不了，必须在 wrapper 上放一份合成结果，读取时优先用它

漏掉第 2 点会表现为：规则配了响应头，\`response.headers\` 里也确实有，但页面调 \`xhr.getResponseHeader()\` 拿到的还是 \`null\`。

mock 路径（流式 / 二进制）不发真实请求，真实 XHR 上没有任何响应头，同样依赖 wrapper 上的 \`__headers\`。
