# U-Network SSE 捕获稳定性

## 问题和原因

2026-12-07 排查“同类 SSE 请求有时出现、有时没有”，发现以下可复现问题。

| 场景 | 原因 | 修复 |
| --- | --- | --- |
| 已连接，但暂时只发注释或心跳 | 列表过滤掉了没有数据事件的连接；fetch 也没有上报连接开始 | 连接状态独立于数据事件展示，显示连接中、已连接、已结束、中断/重试中 |
| 刷新或重新打开面板后捕获变化 | background 的临时捕获控制会覆写全局录制偏好；初始化同时从 storage 和 background 恢复，存在互相覆盖 | 用户偏好仅由面板操作保存；页面实际捕获状态由该 tab 的 background 会话决定；异步查询有版本保护 |
| 页面向后台查询捕获状态 | 查询监听器直接返回普通对象，Chrome 消息应答不可靠 | 使用 sendResponse 显式应答 |
| fetch 的 CRLF 正好拆在两个网络块之间 | 把块尾的 CR 提前替换为 LF，下个块开头的 LF 被误判为事件分隔符 | 增量逐行解析，跨块保留 CRLF 状态 |
| 多行、空 data、自定义 open/error 事件 | 解析时 trim 改变有效空格；列表通过事件名和空 body 猜测控制事件 | 真实流解析严格遵守 SSE 字段和空行语义；控制状态使用独立字段，合法空数据事件完整保留 |
| XHR 实现的 SSE 一直不出现 | 只有 DONE 才进入响应捕获，持续流没有 DONE | 在 HEADERS_RECEIVED、LOADING、progress 时增量捕获，在完成、取消、失败时更新状态；完成响应不再重复捕获 |
| 页面刷新后同 URL 的连接混在一起 | 页面内序号重新从 1 开始，面板却仍保留旧记录 | SSE connectionId 带页面实例标识 |
| 一个活跃流刷出大量事件，别的连接消失 | SSE 分组完全由全局最近 500 个事件推导 | 独立保留最近创建的 100 条连接；数据仍最多保留 500 条，超限时展示历史裁剪提示 |
| 后台端口断开后一直抓不到 | 面板只更新 disconnected，没有重连 | 自动重连并重发本面板的录制意愿 |

补充：暂停捕获会取消 fetch 的克隆读取器，页面原响应流继续可读。旧读取器的异步结束消息不会混入新的录制会话。多行 SSE 添加规则时，每一行数据分别编码为 data 字段。

## 交互约定

- 连接没有数据，也显示连接记录及状态；不提供生成空规则的按钮。
- 数据帧与连接状态分开计数；自定义名为 open、error 的数据帧仍是数据事件。
- 筛选匹配 URL 后，不再因为连接暂时没有数据而隐藏连接。
- 关闭面板停止该标签页实际捕获，保存的录制偏好用于下次打开恢复。
- 新面板初始化不会先发送一次 false 来打断已存在面板的录制。

## 能力边界

- 应先打开录制，再发起目标请求；扩展注入和状态同步之前已经开始的请求，无法保证补抓。页面原先保存的原生 fetch/EventSource 引用也可能绕过包装。
- 原生 EventSource 捕获浏览器派发的 message、常见事件及页面通过 addEventListener 订阅的事件。原生 API 不提供任意事件名的通配订阅；服务端发出、但页面未订阅的任意自定义事件，无法保证获取原始帧。fetch/XHR SSE 按响应原文解析，不受这项限制。
- XHR 实时解析针对默认或 text responseType；二进制模式没有增量 responseText。
- 页面主动关闭、fetch 正常结束及 XHR 取消显示已结束；原生 EventSource 可自动重连，错误状态显示“连接中断 / 重试中”。不伪造 HTTP 失败原因。
- 真实 SSE 在空行处派发数据，流结束时没有完整分隔符的半帧不作为完整事件派发。mock 文本的便捷解析规则保持现有行为。
- 最近 100 条连接和最近 500 条事件是面板内存保留上限；清空操作会一起清除连接记录与事件。

## 验证

- `mock/verify-sse-parser.mjs`：每一个字符切分位置、逐字符输入、逐字节 UTF-8、CR/LF/CRLF、BOM、空 data、多行数据、空格保真、未知字段、未完成尾帧、原始响应不被消费、暂停后旧会话隔离、无正文响应。
- `mock/verify-sse.mjs`：真实扩展浏览器中的心跳空闲连接、主动关闭、分块 fetch、空 error 数据帧、持续 XHR、XHR 取消与完成去重、历史裁剪、Chrome 状态查询、模拟端口断开后的恢复、刷新分组隔离和重开面板恢复，共 17 项。
- `mock/e2e-unetwork.mjs`：原有 EventSource、同 URL 多连接、命名事件、GET/POST fetch、HTTP 500 SSE 及 HTTP/NDJSON 归类回归。

本轮全量回归 27 个套件通过；解析器专项 144 项通过。TypeScript 编译、生产构建、SFC 顺序和样式检查通过；ESLint 为 0 errors，保留原有 47 条 any 警告。

## 2026-12-08 归属与漏捕复查

复查发现 XHR SSE 的结束路径有重复上报缺陷：增量监听器已把流识别并送进 SSE，但结束时 `captureInterceptor` 只按 `content-type` 和 `Content-Type` 两种属性名查找 MIME。响应头合法但大小写不同会查不到，随后同一响应又被作为普通 HTTP 捕获。现已改为大小写无关读取，并在 `sseCaptured` 为真时直接结束 HTTP 捕获路径。

另一处漏捕原因是 XHR/fetch 都只凭响应 `Content-Type: text/event-stream` 识别流。对于响应头缺失但请求明确声明 `Accept: text/event-stream` 的长连接，XHR 没有 DONE 事件可上报 HTTP，fetch 则会等待整个 body，结果两个列表都没有记录。现在两种引擎都把请求头作为响应 MIME 缺失时的识别依据；U-Network 的 DevTools 与 webRequest 行使用同一分类规则，避免归属冲突。

之前的测试没有发现：旧 SSE 浏览器测试覆盖了标准 MIME 的 EventSource、fetch 和 XHR 事件捕获，但没有断言这些请求不出现在 HTTP 表；跨列表测试把 DevTools 响应头重建成规范的小写字段，且没有 XHR SSE 和无响应 MIME 场景。因此它能证明常见流帧可见，却没覆盖重复上报和双列表均漏失的分支。

本次新增 XHR SSE 重复上报逻辑断言、混合大小写响应头解析、无 Content-Type 但声明 Accept 的 XHR/fetch 长流真实浏览器回归，以及 HTTP 表排除断言。解析与分类套件 154 项通过，真实浏览器 SSE 套件 25 项通过，U-Network 综合浏览器套件全部通过，TypeScript 编译、生产构建、lint 和格式检查通过。

若一个自定义 fetch/XHR 同时缺少 `Content-Type`，也没有声明 `Accept: text/event-stream`，仅凭 HTTP 元数据无法可靠区分 SSE 与普通文本流；自动猜测正文格式可能误判正常 HTTP 内容。标准 EventSource 不受此限制，因为它的连接创建会直接进入 SSE 路径。
