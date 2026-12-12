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
 * 语义：命中规则 URL 之后，按数组顺序取**第一个条件满足**的方案；没有条件的方案匹配全部请求。
 * 对用户统一称“响应方案”；数组名沿用历史的 responses。
 */
export interface ResponseVariant {
  /** 稳定标识：变体重排 / 复制时定位用 */
  id: string;
  /** 方案名称（"库存不足" / "默认响应"），空时按序号显示 */
  name?: string;
  /** 启用开关：关掉的方案不参与匹配 */
  open: boolean;
  /** 触发条件：全部满足才选中该方案（mode=all）或任一满足（mode=any） */
  conditions: RuleFilter[];
  /** 条件组合方式，缺省 all */
  conditionMode?: FilterMode;
  /**
   * 执行方式：mock = 静态内容，命中后直接返回、不发送真实网络；
   * transform = JavaScript，先发送真实请求再转换真实响应。
   * 由编辑器按内容形态写入的派生字段；引擎仍以语言 / 协议内容形态决定执行阶段。
   */
  executionMode?: SchemeExecutionMode;
  /** 响应体 */
  responseText: string;
  /** replace = 替换响应体（正文为空即明确返回空响应）；passthrough = 响应体透传，只改状态码与响应头 */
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
  /** 状态码覆写（空 = 不改；静态 Mock 缺省 200） */
  statusCode?: string;
}

/** 响应方案的执行方式：静态 Mock 或 JS 真实响应转换 */
export type SchemeExecutionMode = 'mock' | 'transform';

/** Query 操作：设置会把同名参数的全部旧值替换为一个值并保留首次出现位置；移除删除同名的全部值 */
export interface QueryOperation {
  op: 'set' | 'remove';
  name: string;
  value?: string;
}

/** 请求头操作：设置覆盖同名（大小写不敏感），移除按大小写不敏感删除 */
export interface HeaderOperation {
  op: 'set' | 'remove';
  name: string;
  value?: string;
}

/** JSON 字段操作：path 为对象字段路径（a.b），value 为 JSON 文本 */
export interface BodyFieldOperation {
  op: 'set' | 'remove';
  path: string;
  value?: string;
}

/** keep = 原样；fields = 按 JSON 路径改字段；replace = 整段 JSON；raw = 原文替换 */
export type RequestBodyMode = 'keep' | 'fields' | 'replace' | 'raw';

export interface RequestBodyAction {
  mode: RequestBodyMode;
  fields?: BodyFieldOperation[];
  text?: string;
}

/** 进阶脚本模式：沿用旧版请求改写语义，启用后替代结构化动作 */
export interface RequestScriptActions {
  /** 完整 URL 替换（不含“保留原 query”的默认） */
  url?: string;
  method?: string;
  /** 请求头：JSON 文本或返回对象的脚本 */
  headers?: string;
  /** 请求体脚本 */
  body?: string;
}

/** 请求改写动作：全部可选，未配置的部分保持原样 */
export interface RequestActions {
  /** 目标协议、主机与路径，不含 query；空 = 保持原 URL */
  url?: string;
  /** query 的基础来源：original = 保留原 query（默认）；target = 改用目标 URL 自带的 query */
  querySource?: 'original' | 'target';
  /** querySource = target 时的基础键值对（按出现顺序，允许重复） */
  queryBase?: Array<[string, string]>;
  /** 改写后的 method；空 = 保持原 method */
  method?: string;
  query?: QueryOperation[];
  headers?: HeaderOperation[];
  body?: RequestBodyAction;
  script?: RequestScriptActions;
}

/** 请求改写方案：一组条件 + 一组请求动作 */
export interface RequestScheme {
  id: string;
  enabled: boolean;
  name?: string;
  conditions: RuleFilter[];
  conditionMode?: FilterMode;
  actions: RequestActions;
}

/**
 * 规则的两个动作分区。它同时是新模型的标记：没有 lanes 的规则是旧结构数据，
 * 读取时按“没有规则”处理，不解释、不执行。
 * 响应方案数组沿用规则上的 responses 字段，这里只放响应分区的开关。
 */
export interface RuleLanes {
  request: { enabled: boolean; schemes: RequestScheme[] };
  response: { enabled: boolean };
}

export interface DefaultInterfaceObject {
  key: string;
  open: boolean;
  matchType: string; // normal | regex
  matchMethod: string; // GET/POST/... 空字符串表示任意
  request: string; // 匹配的 URL
  requestDes: string;
  /**
   * 请求改写 / 响应处理两个分区。新模型标记，新规则必须带；
   * 旧的规则级请求改写字段（replacementUrl / replacementMethod / headers / requestPayloadText）已移除，
   * 能力迁到请求方案的 actions.script。
   */
  lanes?: RuleLanes;
  /** 以下响应侧扁平字段不再被引擎与界面读写，仅为导入导出结构稳定而保留为空占位 */
  replacementStatusCode: string;
  responseText: string;
  bodyMode?: 'replace' | 'passthrough';
  language: string; // json | javascript
  /** 流类型标记：ws/sse 规则只拦截对应协议，不误伤 HTTP（普通规则无此字段） */
  streamKind?: 'ws' | 'sse';
  /** SSE 规则：true=发完后保持连接；false/未设置=发完立即结束（默认，避免页面一直 loading） */
  sseKeepOpen?: boolean;
  /**
   * 响应方案列表（响应处理区）：命中本规则后按顺序取第一个启用、已配置且条件满足的方案。
   * 空数组 = 响应处理区没有方案，不自动补兜底。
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

/** 规则的三个执行阶段：请求改写 / 静态 Mock / JS 真实响应转换 */
export type RulePhase = 'request' | 'mock' | 'transform';

/**
 * 一次规则执行失败：pageScript → content（节流合并）→ background（按规则汇总）→ 面板规则行。
 * 失败不会打断请求（已回滚为原始请求 / 响应，或跳过了该方案），所以走旁路异步上报。
 */
export interface RuleFailure {
  ruleKey: string;
  schemeId?: string;
  phase: RulePhase;
  /** rolled-back = 已回滚为原始请求 / 响应；skipped = 跳过该方案继续 */
  outcome: 'rolled-back' | 'skipped';
  message: string;
  url: string;
  at: number;
}

/** 同一规则连续失败时合并成一条：保留最后一次的现场，累加次数 */
export interface RuleFailureRecord extends RuleFailure {
  count: number;
}
