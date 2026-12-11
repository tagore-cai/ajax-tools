/** 与拦截规则相关的数据结构，迁移自 html/iframePage/common/value.ts */

/** 筛选条件字段：请求 URL / 方法 / 协议 / 请求头 / 查询参数 / 请求体 / 状态码 */
/**
 * 筛选字段分两类：
 * - 请求维度（规则级条件用）：url / method / protocol / header / query / body / status
 * - 页面维度（组匹配用）：host / path / hash —— 页面级拿不到 method/header/body，
 *   这几个字段只在规则条件里有意义。
 */
export type FilterField =
  | 'url' | 'method' | 'protocol' | 'header' | 'query' | 'body' | 'status'
  | 'host' | 'path' | 'hash';

/** 筛选关系：等于 / 不等于 / 包含 / 不包含 / 大于 / 小于 / 正则 */
/**
 * 关系运算。
 * starts / ends：前缀 / 后缀匹配（页面路径最常用，避免「包含」误伤 /my-order/）
 * exists / nexists：只看 key 在不在，用于 ?debug 这类无值参数
 */
export type FilterOp =
  | 'eq' | 'neq' | 'contains' | 'ncontains'
  | 'starts' | 'ends' | 'exists' | 'nexists'
  | 'gt' | 'lt' | 'regex';

/** 逗号分隔的条件组合方式 */
export type FilterMode = 'all' | 'any';

/** 单条筛选条件（规则级附加匹配 / 组级页面规则共用） */
export interface RuleFilter {
  id: string;
  field: FilterField;
  /** header 名 / query 参数名 / body 的 jq 风格路径（a.b[0].c） */
  key?: string;
  op: FilterOp;
  value: string;
}

/** 二进制规则的轻量元信息（Blob 本体在 IndexedDB） */
export interface BinaryMetaInfo {
  name: string;
  size: number;
  mime: string;
}

/**
 * 一个响应变体：同一条 URL 在不同请求条件下返回不同内容。
 *
 * 为什么要有它：过去一条规则只能有一个响应，条件只能挂在规则上，
 * 「同一个接口按参数返回不同结果」只能靠复制多条规则绕过，复制出来的规则
 * 又各自维护 URL/方法，改一处要改 N 处。
 *
 * 语义：命中规则 URL 之后，按数组顺序取**第一个条件满足**的变体；
 * 没有条件的变体是兜底（等价于改造前的行为）。
 */
/**
 * 响应变体的执行策略（双通道规则的响应侧）。
 * - static：响应体是静态数据，请求阶段声明 mock 短路，不发真实请求
 * - script：响应体是函数体，短路不发真实请求，执行脚本生成数据
 * - script-real：发真实请求，脚本读 originalResponse 加工后替换
 * 老数据无此字段：读时按 responseText 是否合法 JSON 补齐（见 variant.ts）。
 */
export type ResponseStrategy = 'static' | 'script' | 'script-real';

export interface ResponseVariant {
  /** 稳定标识：变体重排 / 复制时定位用 */
  id: string;
  /** 变体名称（"库存不足" / "默认响应"），空时按序号显示 */
  name?: string;
  /** 启用开关：关掉的变体不参与匹配 */
  open: boolean;
  /** 触发条件：全部满足才选中该变体（mode=all）或任一满足（mode=any） */
  conditions: RuleFilter[];
  /** 条件组合方式，缺省 all */
  conditionMode?: FilterMode;
  /** 响应体 */
  responseText: string;
  bodyMode?: 'replace' | 'passthrough';
  /** 响应语言（json / javascript / sse / websocket / text / html / ... / binary） */
  language: string;
  /** 流类型（sse / ws），普通响应无此字段 */
  streamKind?: 'ws' | 'sse';
  /** SSE：true=发完保持连接 */
  sseKeepOpen?: boolean;
  /** 二进制：指向 IDB blob 记录的 key */
  binaryKey?: string;
  binaryMeta?: BinaryMetaInfo;
  /** 响应头覆写：形如 "content-type: application/json" 的多行文本 */
  responseHeaders?: string;
  /** 状态码覆写（空 = 200） */
  statusCode?: string;
  /** 执行策略：静态短路 / 脚本短路 / 脚本基于真实。缺省时读时补齐 */
  strategy?: ResponseStrategy;
}

/**
 * 请求变体：双通道规则的请求侧。同一 URL 按条件把请求改成不同样子。
 * 条件在请求阶段求值（不含 status），且基于**原始请求**——改写只有一次机会，
 * 第一条改写会影响后续判定，不能用改后请求再选请求变体。
 */
export interface RequestVariant {
  /** 稳定标识：变体重排 / 复制时定位用 */
  id: string;
  /** 名称（"VIP 请求" / "测试环境"），空时按序号显示 */
  name?: string;
  open: boolean;
  conditions: RuleFilter[];
  conditionMode?: FilterMode;
  /** 替换为 URL / 方法 / 请求头覆写（JSON）/ 请求体改写（函数体） */
  replacementUrl?: string;
  replacementMethod?: string;
  headers?: string;
  requestPayloadText?: string;
}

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
  bodyMode?: 'replace' | 'passthrough';
  language: string; // json | javascript
  /** 流类型标记：ws/sse 规则只拦截对应协议，不误伤 HTTP（普通规则无此字段） */
  streamKind?: 'ws' | 'sse';
  /** SSE 规则：true=发完后保持连接；false/未设置=发完立即结束（默认，避免页面一直 loading） */
  sseKeepOpen?: boolean;
  /**
   * 响应变体列表：命中本规则 URL 后按顺序取第一个条件满足的变体。
   * 空数组 = 使用下方旧的单响应字段（responseText / language / binaryKey ...），
   * 由 normalizeRule() 在读取时补齐，老数据无需迁移即可继续工作。
   */
  responses?: ResponseVariant[];
  /** 二进制文件规则：指向 IDB entries store 里 type='blob' 的记录 key（不存 base64，避免膨胀） */
  binaryKey?: string;
  /** 二进制文件的名称 / 大小 / mime，用于列表与预览（Blob 本体仍在 IDB） */
  binaryMeta?: BinaryMetaInfo;
  /** 别名：行头展示，空时回退 requestDes */
  alias?: string;
  /** 捕获时的完整 URL（含查询串），仅用于展示完整路径 */
  sourceUrl?: string;
  /** 附加匹配条件：与 request/matchType/matchMethod 同时满足（AND） */
  filters?: RuleFilter[];
  /** 条件组合方式，缺省 all */
  filterMode?: FilterMode;
  /**
   * 条目级「页面 URL」正则：只有当前**访问页面**的 URL 命中才拦截这条规则（空 = 不限）。
   * 注意与 request 区分：request 匹配的是被拦截的**请求 URL**。
   */
  pageUrlFilter?: string;
  /** 双通道：请求修改通道总开关。缺省时按是否有请求改写字段推断 */
  requestModifyOn?: boolean;
  /** 双通道：响应修改通道总开关。缺省 true（等价于老行为） */
  responseModifyOn?: boolean;
  /** 双通道：请求变体列表。缺省时由老的请求改写扁平字段归一化而来 */
  requestVariants?: RequestVariant[];
  [key: string]: unknown;
}

export interface AjaxDataListObject {
  id?: string;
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
  /** 组规则：附加页面级筛选条件（对当前页面 URL 求值） */
  filter?: RuleFilter[];
  /** 组规则组合方式，缺省 all */
  filterMode?: FilterMode;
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
