
English | [简体中文](./README-zh.md)

<img src="./public/icons/ajax-tools.png" width="350" alt="Ajax Interceptor Tools">

[![](https://img.shields.io/chrome-web-store/v/kphegobalneikdjnboeiheiklpbbhncm.svg?logo=Google%20Chrome&logoColor=white&color=blue&style=flat-square)](https://chrome.google.com/webstore/detail/ajax-interceptor-tools/kphegobalneikdjnboeiheiklpbbhncm)
[![](https://img.shields.io/chrome-web-store/users/kphegobalneikdjnboeiheiklpbbhncm.svg?logo=Google%20Chrome&logoColor=white&color=blue&style=flat-square)](https://chrome.google.com/webstore/detail/ajax-interceptor-tools/kphegobalneikdjnboeiheiklpbbhncm)
A Chrome extension for API debugging with request rewriting, static response mocks, and real-response transforms.

**Main features:**
- [x] Configure match rules for fetch and XMLHttpRequest
- [x] Rewrite outgoing URLs, methods, query parameters, headers, and bodies
- [x] Create static mocks with JSON, text, SSE, WebSocket, or binary content
- [x] Transform real responses with JavaScript
- [x] Inspect HTTP, SSE, and WebSocket traffic in the U-Network DevTools panel and create rules from captured requests
- [x] Support importing/exporting rule configurations.
- [x] Support adjusting the order of groups and rules.
- [x] Support picture-in-picture option for opening the configuration page.
- [x] Support intercepting network configuration pages using declarativeNetRequest.

## Install
https://chrome.google.com/webstore/detail/ajax-interceptor-tools/kphegobalneikdjnboeiheiklpbbhncm  

The extension needs access to HTTP and HTTPS sites to match and handle requests in page contexts. Rules and settings are stored locally by the extension. U-Network capture records stay in the open panel session and can be removed with Clear.

Page interception and U-Network recording have separate switches. Request bodies can be used locally for matching, rewriting, and capture. Content saved as a rule persists with that rule. The browser continues to apply saved dynamic DNR rules when page interception is paused. To disable a DNR rule, remove it in the DNR editor and save.

## Usage
<img src="https://p9-juejin.byteimg.com/tos-cn-i-k3u1fbpfcp/a88c304eadc54915bd7a75ea2fe3ee86~tplv-k3u1fbpfcp-watermark.image?">
<!-- <img src="https://user-images.githubusercontent.com/16712630/224017778-c52aaa26-95ac-47b7-b653-c4c1a1975e99.png"> -->

Video: [https://www.youtube.com/watch?v=HPtQO0Fyb7I](https://www.youtube.com/watch?v=HPtQO0Fyb7I)

### Rules and request handling

A rule has a match scope, request rewrite schemes, and response handling schemes. The page scope filter limits which pages a rule applies to. Rules follow their visible order. Within the selected rule, each stage uses its first enabled matching scheme.

To modify both sides of an exchange, configure a request rewrite and a JavaScript transform in the same rule. If no static mock matches, the extension sends the rewritten request and applies the transform to the server response.

- **Static Mock** returns configured JSON, text, SSE, WebSocket, or binary content directly. A match short-circuits the request, so the server is not contacted. An explicit empty response (editor "empty response" / `bodyMode: 'replace'`) returns an empty body, not pass-through; a completely empty scheme is treated as unconfigured.
- **JavaScript transform** sends the real request first, then gives the real response to the script. If no transform matches, the original response is returned.
- **Request rewrite** can change the URL, method, query parameters, headers, and body. GET and HEAD requests do not send a body.
- **U-Network** observes HTTP requests, SSE events, and WebSocket frames. You can create response rules or request rewrite schemes from captured traffic. Saving a rule does not replay the captured request.

When an HTTP Mock matches a POST, PUT, or PATCH request, the server does not receive it and its usual server-side effects do not happen. Rules from older flat configurations are incompatible with the current two-lane model and need to be recreated.

### Support blocking or modifying network requests using specified declarative rules through `chrome.declarativeNetRequest`
<img width="500" src="./assets/DeclareNetRequestHtml.png" />  

#### 1. Blocking Request Rule Example：
The following rule will block all script requests coming from the domain 'react.docschina.org' and containing the 'main' substring in the URL.  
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
#### 2. Redirect Request Rule Example：
The following rule will redirect all script requests coming from the domain 'react.docschina.org' and containing the 'main' substring in the URL to 'new.react.docschina.org'.  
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
#### 3. Complete Configuration
For more details, please refer to the documentation.
[declarativeNetRequest Documentation](https://developer.chrome.com/docs/extensions/reference/declarativeNetRequest/#build-rules)
<details>
  <summary><b>Complete Configuration</b> (click to show)</summary>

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

### Quickly Add Requests for Modification
![QuicklyAddRequestsForModification.gif](./assets/QuicklyAddRequestsForModification.gif)

### Support Import/Export of Rule Configurations
![SupportImportExportOfRuleConfigurations.gif](./assets/SupportImportExportOfRuleConfigurations.gif)

### Document Picture In Picture
![PictureInPicture](./assets/PictureInPicture.png)

## License
MIT License.
