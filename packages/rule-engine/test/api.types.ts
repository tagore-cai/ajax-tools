/** 规则模型公开 API 的类型契约；只编译，不运行。 */
import {
  applyRequestActions,
  createLanes,
  defaultInterface,
  executionModeOf,
  normalizeRule,
  parseStatusCode,
  queryOf,
  selectParent,
  simulate,
} from '../src/index';
import type {
  AjaxDataListObject,
  DefaultInterfaceObject,
  FilterSubject,
  RequestScheme,
  ResponseScheme,
  Rule,
  RuleCandidate,
  RuleGroup,
  RuleMatchContext,
  SimulationInput,
} from '../src/index';

const rule: Rule = defaultInterface();
const group: RuleGroup = {
  id: 'g',
  summaryText: 'g',
  headerClass: '',
  collapseActiveKeys: [],
  interfaceList: [rule],
};
const list: AjaxDataListObject[] = [group];

const scheme: RequestScheme = {
  id: 's',
  enabled: true,
  conditions: [{ id: 'c', field: 'query', key: 'id', op: 'eq', value: '7' }],
  conditionMode: 'all',
  actions: { url: 'https://qa.test/orders', querySource: 'original', method: 'POST' },
};

const responseScheme: ResponseScheme = {
  id: 'v',
  open: true,
  conditions: [],
  conditionMode: 'all',
  executionMode: 'mock',
  responseText: '{"ok":true}',
  language: 'json',
};

const normalized: DefaultInterfaceObject = normalizeRule(rule);
const lanes = createLanes();
const mode = executionModeOf(responseScheme);
const status = parseStatusCode('201');
const next = applyRequestActions(
  { url: 'https://api.test/orders?x=1', method: 'GET', headers: {}, body: '{"id":7}' },
  scheme.actions,
);

const subject: FilterSubject = { url: 'https://api.test/orders', method: 'POST', protocol: 'fetch' };
const structuredSubject: FilterSubject = {
  url: 'https://app.test/#/orders?tag[]=a&tag[]=b',
  query: queryOf('https://app.test/#/orders?tag[]=a&tag[]=b'),
};
const structuredQuery: Record<string, unknown> | undefined = structuredSubject.query;
const candidate: RuleCandidate = { rule, group };
const context: RuleMatchContext = { pageUrl: 'https://app.test/', requestUrl: subject.url, method: 'POST', subject };
const hit = selectParent([candidate], context);

const input: SimulationInput = {
  groups: list,
  pageUrl: context.pageUrl,
  sample: { url: subject.url, method: 'POST' },
  draft: { kind: 'request', target: 'new', scheme },
};
const simulation = simulate(input);

// @ts-expect-error executionMode 只有 mock / transform
const wrongMode: ResponseScheme = { ...responseScheme, executionMode: 'live' };
// @ts-expect-error request body mode 只有 keep / fields / replace / raw
const wrongBodyMode: RequestScheme = { ...scheme, actions: { body: { mode: 'merge' } } };
// @ts-expect-error querySource 只有 original / target
const wrongQuery: RequestScheme = { ...scheme, actions: { querySource: 'both' } };
// @ts-expect-error 父规则必须带完整的两分区（新模型标记）
const legacy: Rule = { ...defaultInterface(), lanes: 'legacy' };
// @ts-expect-error FilterSubject.protocol 是字符串
const wrongSubject: FilterSubject = { url: subject.url, method: 'GET', protocol: 42 };

void [
  normalized,
  lanes,
  mode,
  status,
  next,
  hit,
  simulation,
  structuredQuery,
  wrongMode,
  wrongBodyMode,
  wrongQuery,
  legacy,
  wrongSubject,
];
