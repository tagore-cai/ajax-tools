
[English](./README.md) | 简体中文

<img src="./public/icons/ajax-tools.png" width="350" alt="Ajax Interceptor Tools">

[![](https://img.shields.io/chrome-web-store/v/kphegobalneikdjnboeiheiklpbbhncm.svg?logo=Google%20Chrome&logoColor=white&color=blue&style=flat-square)](https://chrome.google.com/webstore/detail/ajax-interceptor-tools/kphegobalneikdjnboeiheiklpbbhncm)
[![](https://img.shields.io/chrome-web-store/users/kphegobalneikdjnboeiheiklpbbhncm.svg?logo=Google%20Chrome&logoColor=white&color=blue&style=flat-square)](https://chrome.google.com/webstore/detail/ajax-interceptor-tools/kphegobalneikdjnboeiheiklpbbhncm)
一个用于浏览器接口调试的 Chrome 扩展，可配置请求改写、静态响应 Mock 和真实响应转换。

**主要功能：**
- [x] 为 fetch 和 XMLHttpRequest 配置匹配规则
- [x] 改写出站 URL、方法、查询参数、请求头和请求体
- [x] 使用 JSON、文本、SSE、WebSocket 或二进制内容创建静态 Mock
- [x] 使用 JavaScript 基于真实响应进行转换
- [x] 在 DevTools 的 U-Network 面板查看 HTTP、SSE 与 WebSocket 流量，并从捕获记录创建规则
- [x] 支持导入/导出规则配置
- [x] 支持调整分组及规则顺序
- [x] 支持画中画打开配置页面
- [x] 支持使用declarativeNetRequest拦截网络配置页面


## 安装
谷歌商店：https://chrome.google.com/webstore/detail/ajax-interceptor-tools/kphegobalneikdjnboeiheiklpbbhncm  
直接下载：https://raw.githubusercontent.com/PengChen96/ajax-tools/master/kphegobalneikdjnboeiheiklpbbhncm.crx

扩展需要访问 HTTP 和 HTTPS 网站，才能在网页上下文中匹配并处理请求。规则与设置保存在扩展本地存储。U-Network 捕获内容保留在打开的面板会话中，清空按钮可立即清除当前记录。

页面拦截开关控制规则改写，U-Network 的录制开关单独控制捕获。请求正文可用于本地匹配、改写和捕获。保存为规则后，保存的内容会随规则保留。已保存的 DNR 动态规则由浏览器独立执行，暂停页面拦截后仍然生效。需要停用时，在 DNR 页面移除对应规则并保存。

## 使用
<img src="https://p9-juejin.byteimg.com/tos-cn-i-k3u1fbpfcp/a88c304eadc54915bd7a75ea2fe3ee86~tplv-k3u1fbpfcp-watermark.image?">
<!-- <img src="https://user-images.githubusercontent.com/16712630/224017778-c52aaa26-95ac-47b7-b653-c4c1a1975e99.png"> -->

视频: [https://www.youtube.com/watch?v=HPtQO0Fyb7I](https://www.youtube.com/watch?v=HPtQO0Fyb7I)

### 规则与请求处理

一条规则包含匹配范围、请求改写方案和响应处理方案。规则按全局可见顺序选择，规则内部的请求改写、静态 Mock 和 JavaScript 转换方案按各自列表顺序选择首个启用且满足条件的方案。

在筛选器中可用页面范围限制规则生效的网页。要同时改请求和响应，可在同一条规则中配置请求改写和 JavaScript 转换。先检查静态 Mock，未命中时才发送改写后的请求，再对服务端返回的真实响应执行转换。

- **静态 Mock** 使用编辑器中的 JSON、文本、SSE、WebSocket 或二进制内容直接构造响应。命中后不会发送真实网络请求。明确选择空响应（编辑器空响应 / `bodyMode: 'replace'`）会返回空正文，不表示透传；完全空的方案视为未配置。
- **JavaScript 转换** 会先发送真实请求，再把真实响应交给脚本处理。未命中转换方案时，原始响应正常返回。
- **请求改写** 支持改 URL、方法、查询参数、请求头和请求体。改为 GET 或 HEAD 时不会发送请求体。
- **U-Network** 可观察 HTTP 请求、SSE 事件和 WebSocket 帧，也可以从捕获记录创建响应规则或请求改写方案。保存规则不会重放当前请求。

HTTP Mock 用于 POST、PUT、PATCH 等请求时，服务端不会收到请求，因此也不会产生原有服务端副作用。旧版扁平规则不兼容当前双分区规则结构，需要重新创建。

### 使用 declarativeNetRequest 配置网络规则
<img width="500" src="./assets/DeclareNetRequestHtml.png" />  

#### 1. 阻止请求规则示例：
下面的规则将会阻止所有来自域名为“react.docschina.org”且 URL 中包含“main”子字符串的脚本请求
```js
[
  {
    "id" : 1,
    "priority": 1,
    "action" : { "type" : "block" },
    "condition" : {
      "urlFilter" : "main",
      "domains" : ["react.docschina.org"],
      "resourceTypes" : ["script"]
    }
  }
]
```
#### 2. 重定向请求规则示例：
下面的规则将会把所有来自域名为“react.docschina.org”且 URL 中包含“main”子字符串的脚本请求重定向到“new.react.docschina.org”
```js
[
  {
    "id": 1,
    "priority": 1,
    "action": {
      "type": "redirect",
      "redirect": {
        "transform": {
          "host": "new.react.docschina.org",
          "scheme": "https"
        }
      }
    },
    "condition": {
      "urlFilter": "main",
      "domains" : ["react.docschina.org"],
      "resourceTypes": ["script"]
    }
  }
]
```
#### 3. 完整配置
更多详细可查看文档
[declarativeNetRequest官方文档](https://developer.chrome.com/docs/extensions/reference/declarativeNetRequest/#build-rules)
[declarativeNetRequest中文文档](https://doc.yilijishu.info/chrome/declarativeNetRequest.html)
<details>
  <summary><b>完整配置</b> (点击展开)</summary>

```js
[
  {
    // 唯一标识规则的 id。必填项，应为 >= 1
    "id": 1,
    // 规则优先级。默认值为 1。指定时，应为 >= 1
    "priority": 1,
    // 匹配此规则时要执行的操作
    "action": {
      // 要执行的操作的类型。 block、redirect、allow、upgradeScheme、modifyHeaders、allowAllRequests
      "type": "redirect",
      // 描述应如何执行重定向。仅对重定向规则有效。
      "redirect": {
        // 重定向网址。不允许重定向到 JavaScript 网址。
        "url": "",
        // 要执行的 URL 转换。
        "transform": {
          // 请求的新方案。允许的值是“http”，“https”，“ftp”和“chrome扩展名”。
          "scheme": "https",
          // 请求的新主机。
          "host": "new.react.docschina.org",
          // 请求的新路径。如果为空，则清除现有路径。
          "path": "",
          // 请求的新端口。如果为空，则清除现有端口。
          "port": "",
          // 请求的新片段。应为空，在这种情况下，将清除现有片段;或应以“#”开头。
          "fragment": "",
          // 请求的新查询。应为空，在这种情况下，将清除现有查询;或者应该以“？”开头。
          "query": "",
          // 添加、删除或替换查询键值对。
          "queryTransform": {
            // 要添加或替换的查询键值对的列表
            "addOrReplaceParams": [
              {
                "key": "",
                "value": "",
                // 如果为 true，则仅当查询键已存在时，才会替换查询键。否则，如果缺少密钥，也会添加密钥。默认为 false。
                "replaceOnly": false,
              }
            ],
            // 要删除的查询键的列表。
            "removeParams": []
          },
          // 请求的新用户名
          "username": "",
          // 请求的新密码。
          "password": "",
        },
        // 相对于扩展目录的路径。应以“/”开头。
        "extensionPath": "",
        // 对于指定了 regexFilter 的规则，使用此替换模式。在 URL 中，regexFilter 的第一个匹配项将被替换为此模式。在 regexSubstitution 内部，可以使用反斜杠转义的数字（\1 到 \9）来插入相应的捕获组。\0 指的是整个匹配文本。
        "regexSubstitution": ""
      },
      // 要为请求修改的请求标头。仅当 RuleActionType 为 “modifyHeaders” 时才有效。
      "requestHeaders": [
        {
          // 要修改的标头的名称。
          "header": "",
          // 要对标头执行的操作。 append、set、remove
          "operation": "",
          // 标头的新值。必须为 和 set 操作 append 指定。
          "value": "",
        } 
      ],
      // 要为请求修改的响应标头。仅当 RuleActionType 为 “modifyHeaders” 时才有效。
      "responseHeaders": [
        {
          // 要修改的标头的名称。
          "header": "",
          // 要对标头执行的操作。 append、set、remove
          "operation": "",
          // 标头的新值。必须为 和 set 操作 append 指定。
          "value": "",
        } 
      ],
    },
    // 触发此规则的条件
    "condition": {
      // 与网络请求 URL 匹配的模式
      "urlFilter": "main",
      // 与网络请求 URL 匹配的正则表达式。这遵循 RE2 语法。
      "regexFilter": "", // 注： 只能指定 or regexFilter 中的一个 urlFilter 。
      // 该规则将仅匹配源自 列表 domains 的网络请求。 自 Chrome 101 起已弃用，改用 initiatorDomains
      "domains" : ["react.docschina.org"],
      // 【new】Chrome 101+ 该规则将仅匹配源自 列表 initiatorDomains 的网络请求。如果省略该列表，则该规则将应用于来自所有域的请求。不允许使用空列表。
      "initiatorDomains" : ["react.docschina.org"],
      // 该规则将不匹配源自列表 excludedDomains 的网络请求。 自 Chrome 101 起已弃用，改用 excludedInitiatorDomains
      "excludedDomains" : [""],
      // 【new】Chrome 101+ 该规则将不匹配源自 列表 excludedInitiatorDomains 的网络请求。如果列表为空或省略，则不排除任何域。这优先于 initiatorDomains 。
      "excludedInitiatorDomains": [""],
      // 规则可以匹配的资源类型列表。不允许使用空列表。 "main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object", "xmlhttprequest", "ping", "csp_report", "media", "websocket", "webtransport", "webbundle", or "other"
      "resourceTypes": ["script"],
      // 指定网络请求是其来源域的第一方还是第三方。如果省略，则接受所有请求。 firstParty、thirdParty
      "domainType": "",
      // 规则不匹配的请求方法列表。仅应指定 和 excludedRequestMethods 中的一个 requestMethods 。如果未指定它们，则匹配所有请求方法。
      "excludedRequestMethods": "", // "connect"、"delete"、"get"、"head"、"options"、"patch" 、"post"、"put"、"other"
      // 规则不匹配的资源类型列表。仅应指定 和 excludedResourceTypes 中的一个 resourceTypes 。如果未指定它们，则将阻止除“main_frame”之外的所有资源类型。
      "excludedResourceTypes": "", // "main_frame"、"sub_frame"、"stylesheet"、"script"、"image"、"font"、"object"、"xmlhttprequest"、"ping"、"csp_report"、"media"、"websocket"、"webtransport"、"webbundle"、"other"
      // 规则应匹配 tabs.Tab.id 的列表。匹配不是源自选项卡的请求的 tabs.TAB_ID_NONE ID。不允许使用空列表。仅会话范围的规则受支持。      
      "tabIds": [],
      // 规则不应匹配 tabs.Tab.id 的列表。的 tabs.TAB_ID_NONE ID 排除不是源自选项卡的请求。仅会话范围的规则受支持。  
      "excludedTabIds": [],
      // urlFilter 或 regexFilter （以指定者为准）是否区分大小写。默认值为 true。
      "isUrlFilterCaseSensitive": true,
      // 仅当域与 列表中的 requestDomains 网络请求匹配时，该规则才会匹配网络请求。如果省略该列表，则该规则将应用于来自所有域的请求。不允许使用空列表。
      "requestDomains": [],
      // 规则可以匹配的 HTTP 请求方法列表。不允许使用空列表。
      "requestMethods": [], // 注意：指定 requestMethods 规则条件也会排除非 HTTP（s） 请求，而指定 excludedRequestMethods 则不会。
    }
  }
]
```
</details>

### 四、快速添加请求进行修改
![快速添加请求进行修改.gif](./assets/QuicklyAddRequestsForModification.gif)

### 五、支持导入/导出规则配置
![导入导出规则配置.gif](./assets/SupportImportExportOfRuleConfigurations.gif)

### 六、文档画中画
![文档画中画](./assets/PictureInPicture.png)

## License
MIT License.
