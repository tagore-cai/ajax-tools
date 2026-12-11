/** 共享数据常量（编辑器示例代码见 examples.ts） */

export const defaultInterface = (): import('../../types').DefaultInterfaceObject => ({
  key: '1',
  open: true,
  matchType: 'normal',
  matchMethod: '',
  request: '',
  requestDes: '',
  replacementMethod: '',
  replacementUrl: '',
  replacementStatusCode: '200',
  headers: '',
  requestPayloadText: '',
  responseText: '',
  language: 'json',
  sseKeepOpen: false,
  // 双通道默认：响应侧开（等价老行为），请求侧关；变体列表由 normalizeRule 补齐
  responseModifyOn: true,
  requestModifyOn: false,
});

export const defaultAjaxDataList = (): import('../../types').AjaxDataListObject[] => [
  {
    summaryText: 'Group Name (Editable)',
    collapseActiveKeys: ['1'],
    headerClass: 'ajax-tools-color-volcano',
    interfaceList: [{ ...defaultInterface() }],
  },
];

export const HTTP_METHOD_MAP = [
  'GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE', 'PATCH',
];

export const COLOR_MAP = [
  'ajax-tools-color-volcano', 'ajax-tools-color-red',
  'ajax-tools-color-orange', 'ajax-tools-color-gold',
  'ajax-tools-color-green', 'ajax-tools-color-cyan',
  'ajax-tools-color-blue', 'ajax-tools-color-geekblue',
  'ajax-tools-color-purple', 'ajax-tools-color-magenta',
];
