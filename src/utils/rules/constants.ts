/** 共享数据常量（编辑器示例代码见 examples.ts） */
import { createLanes } from './lanes';

/** 新建一条空规则：两个分区都启用、都没有方案；不自动生成任何响应 */
export const defaultInterface = (): import('../../types').DefaultInterfaceObject => ({
  key: '1',
  open: true,
  matchType: 'normal',
  matchMethod: '',
  request: '',
  requestDes: '',
  lanes: createLanes(),
  responses: [],
  replacementStatusCode: '',
  responseText: '',
  language: 'json',
  sseKeepOpen: false,
});

/** 新建一个请求改写方案：无条件、启用、没有任何动作 */
export const defaultRequestScheme = (): import('../../types').RequestScheme => ({
  id: '',
  enabled: true,
  name: '',
  conditions: [],
  conditionMode: 'all',
  actions: {},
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
