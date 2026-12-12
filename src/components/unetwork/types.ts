/** chrome.devtools.network 请求记录的结构（部分字段） */
export interface NetworkRecord {
  request: {
    url: string;
    method: string;
    httpVersion?: string;
    headers: { name: string; value: string }[];
    queryString: { name: string; value: string }[];
    postData?: { mimeType?: string; text?: string; params?: { name: string; value: string }[] };
  };
  response: {
    status: string | number;
    httpVersion?: string;
    headers: { name: string; value: string }[];
  };
  serverIPAddress?: string;
  _resourceType?: string;
  /** 请求总耗时（毫秒，devtools.network.Request.time） */
  time?: number;
  getContent?: (cb: (content: string, encoding?: string) => void) => void;
  /** 请求完成时立即预取的响应体（DevTools 之后可能释放 body，提前缓存更可靠） */
  cachedContent?: string;
  cachedEncoding?: string;
  responseBodyAvailability?: 'available' | 'empty' | 'unavailable' | 'truncated';
  requestHeadersKnown?: boolean;
  requestBodyAvailability?: 'available' | 'empty' | 'unavailable' | 'truncated';
  responseBodySource?: 'record' | 'devtools' | 'capture';
  bodyAssociation?: 'own' | 'unique' | 'ambiguous';
  /** 请求发起时所在页面，用于预览页面范围规则 */
  pageUrl?: string;
  /** 这条响应来自规则引擎的静态 Mock：没有经过真实网络（列表里标 Mock） */
  mock?: boolean;
}
