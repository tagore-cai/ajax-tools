/** 与拦截规则相关的数据结构，迁移自 html/iframePage/common/value.ts */

export interface DefaultInterfaceObject {
  key: string;
  open: boolean;
  matchType: string; // normal | regex
  matchMethod: string; // GET/POST/... 空字符串表示任意
  request: string; // 匹配的 URL
  requestDes: string;
  replacementMethod: string;
  replacementUrl: string;
  replacementStatusCode: string;
  headers: string;
  requestPayloadText: string;
  responseText: string;
  language: string; // json | javascript
  /** 流类型标记：ws/sse 规则只拦截对应协议，不误伤 HTTP（普通规则无此字段） */
  streamKind?: 'ws' | 'sse';
  /** SSE 规则：true=发完后保持连接；false/未设置=发完立即结束（默认，避免页面一直 loading） */
  sseKeepOpen?: boolean;
  /** 二进制文件规则：指向 IDB entries store 里 type='blob' 的记录 key（不存 base64，避免膨胀） */
  binaryKey?: string;
  /**
   * 条目级「页面 URL」正则：只有当前**访问页面**的 URL 命中才拦截这条规则（空 = 不限）。
   * 注意与 request 区分：request 匹配的是被拦截的**请求 URL**。
   */
  pageUrlFilter?: string;
  [key: string]: unknown;
}

export interface AjaxDataListObject {
  summaryText: string;
  /** 组内规则编辑器的展开状态（规则级，不是分组级） */
  collapseActiveKeys: string[];
  /** 分组级折叠：true 时整组只显示组头，规则行全部隐藏 */
  collapsed?: boolean;
  headerClass: string;
  interfaceList: DefaultInterfaceObject[];
  /**
   * 组级「页面 URL」正则：整组规则只在这些页面上生效（空 = 不限）。
   * 生效条件 = 全局开关 && 组页面正则命中 && 条目页面正则命中 && request 命中请求 URL && 方法命中。
   */
  pageUrlFilter?: string;
}

export interface ExampleItem {
  egTitle?: string;
  egText: string;
  egType?: string;
}

/** 主面板与 uNetwork 面板之间传递的消息类型 */
export interface UpdatePageMessage {
  type: 'ajaxTools_updatePage';
  to: 'mainSettingSidePage';
  ajaxDataList: AjaxDataListObject[];
}

/** 需要实时同步到页面 MAIN world 的 storage 键（唯一来源，勿在别处再写一遍字符串） */
export type PageSyncKey =
  | 'ajaxDataList'
  | 'ajaxToolsSwitchOn'
  | 'ajaxToolsSwitchOnNot200'
  | 'ajaxToolsCaptureOn';

/** 发往页面 MAIN world 脚本的消息 */
export interface PageScriptMessage {
  type: 'ajaxTools';
  to: 'pageScript';
  key: PageSyncKey;
  value: unknown;
}
