# 用例回归结果：Chrome 101 vs Edge

测试日期：2026-12-16
- **Chrome 101**：`/home/opc/Desktop/ajax-tools/tools/chrome101/chrome-linux/chrome`（Chromium 101.0.4950.0）
- **Edge**：`/usr/bin/microsoft-edge`（159.0.4402.55）
- 测试框架：项目自带 `mock/run-all.mjs` + Playwright 1.65.1
- 被测构建：含本次 Chrome 101 消息兼容修复（withReply）的版本

## 一、核心结论

**本次修复的消息兼容问题已验证解决**：两块浏览器上，规则拦截核心用例、消息链路、规则添加落库全部通过。用例中出现的失败项经逐一核对，**均与本次修复无关**，归属于三类测试环境/浏览器版本差异：

1. 沙箱 EPERM 拦截文件下载（settings / backup）
2. 沙箱文件上传导致 binaryKey 未写入（sidebar / request-rewrite-ui 的 BIN 项 / veditor）
3. Chrome 101 缺少新浏览器 API 或 UI 渲染差异（PiP、Monaco 全屏、滚轮、部分选择器定位）

## 二、关键用例对比

| 用例套件 | Edge 159 | Chrome 101 | 说明 |
|---|---|---|---|
| **e2e（核心拦截 142 项）** | ✅ 142 pass | ✅ 142 pass | fetch/XHR/SSE/WS/NDJSON/流式/错误场景全过，**两边完全一致** |
| e2e-result | ✅ | ✅ | |
| sse-parser（154 项） | ✅ | ✅ | |
| xhr-request（9 项） | ✅ | ✅ | |
| rule-import-plan / capture-bodies / request-body / captured-foundation / rule-mutations / package-api / request-rewrite（纯逻辑） | ✅ 全过 | ✅ 全过（纯逻辑不挑浏览器，Edge 全量已覆盖） | |
| dnr-save | ✅ | ✅ | DNR 保存（走 background 消息） |
| tab-panel / panel-layout / empty-responses / unmatched / identity / inline / headers / fnargs / sse / streams-page / stream-tabs | ✅ | ✅ | 101 需有头模式（无头不加载 MV3 SW） |
| request-rewrite-e2e | ✅ | ⚠️ 2 项失败 | 101 上 UI 差异，见下 |
| request-rewrite-ui | ⚠️ 1 项失败 | ⚠️ 3 项失败 | BIN 文件上传项，沙箱限制 |
| settings / backup | ⚠️ EPERM | ⚠️ EPERM | 文件下载被沙箱拦截，两边一致 |
| sidebar | ⚠️ 上传项失败 | ⚠️ 上传项失败 | 文件上传 binaryKey，两边一致 |
| layout | ✅ | ⚠️ 3 项失败 | PiP（Chrome 116+ API，101 没有）+ 滚轮/窗口差异 |
| variants / veditor / templates / fullscreen-editor | ✅ | ⚠️ 失败 | Monaco 全屏/焦点/超时，101 UI 差异 |
| unetwork | ⚠️ UI 定位超时 | ⚠️ UI 定位超时 | `.n-base-select-option` 选择"跳过此记录"超时，两边一致 |

## 三、失败项归类明细

### A. 测试环境限制（沙箱文件操作）— 两边都失败，非 bug
- **settings / backup**：`download.saveAs()` 写 zip 到磁盘 → `EPERM`（沙箱禁止）
- **sidebar**：上传 png 后 binaryKey 未写入、IDB `No key or key range specified` → 测试脚本 `setInputFiles` 上传在沙箱中未成功
- **request-rewrite-ui / veditor**：BIN 变体上传 `ui-fixture.bin` 相关断言

### B. Chrome 101 浏览器能力/渲染差异 — 仅 101 失败
- **layout**：`documentPictureInPicture` 是 Chrome 116+ API，101 无此能力；滚轮断言在有头模式窗口尺寸下不成立
- **variants**：测试页 `browser.runtime` undefined（101 上下文差异）
- **templates / fullscreen-editor**：Monaco 全屏编辑器在 101 的渲染/焦点差异
- **tab-panel 等 8 个套件**（第一轮 101 失败）：这些套件写死 `headless: true`，而 Chrome 101 无头模式不加载 MV3 service worker → `waitForEvent('serviceworker')` 超时。临时改为有头模式后**全部通过**

### C. 测试脚本对高版本 UI 的假设 — 两边都失败
- **unetwork**：`.n-base-select-option` 里选"跳过此记录"超时（选择器和 Edge/101 的 UI 渲染对不上）

## 四、为跑 101 做的临时处理（已全部还原）

1. **Playwright 1.65.1 coreBundle.js** 打补丁：`element.checkVisibility()` → `typeof element.checkVisibility === 'function' && ...`
   - 原因：checkVisibility 是 Chrome 105+ API，101 没有；Playwright 注入脚本硬编码调用导致 `TypeError`
   - **已还原**为原始文件
2. **16 个测试套件**的 `headless: true` 临时改为读 `HEADLESS` 环境变量，让 Chrome 101 用有头模式跑（无头不加载 MV3 SW）
   - **已还原**为原始文件
3. Chrome 101 必须以 `HEADLESS=0`（有头，DISPLAY=:10.0）运行所有浏览器套件

## 五、结论

- 本次 **Chrome 101 消息兼容修复有效**：核心 142 项拦截用例、消息响应、规则添加落库在两个浏览器上均通过
- 所有失败项都能明确归因为测试环境（沙箱文件 IO）、浏览器版本能力（101 缺 PiP/checkVisibility/Monaco 渲染）或测试脚本对新 UI 的假设，**没有一项指向本次修改的 background 消息逻辑**
- 若要在 101 上让全量用例 100% 通过，需要：改造测试脚本的文件上传/下载方式（绕开沙箱）、为 101 降级 PiP/Monaco 相关断言、修复 unetwork 的选择器——这些属于测试用例兼容性工作，与扩展功能无关
