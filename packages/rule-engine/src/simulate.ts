/**
 * 样本推演与候选父规则预检。
 *
 * 给一条捕获样本，回答两个问题：
 *   1. 活动规则集里哪些父规则可能命中它（按侧栏顺序）；
 *   2. 把草稿方案保存进去之后，这次请求会走哪个分支。
 *
 * 推演用的是与引擎同一套选择函数（select.ts）和同一套动作算法（requestActions.ts），
 * 只是把“保存后的规则列表”在内存里拼出来再跑一遍——不写规则、不发请求。
 * 所以结果只能说“会 / 预计”，不能当成网络层保证。
 */
import type { AjaxDataListObject, DefaultInterfaceObject, RequestScheme, ResponseVariant, RuleFilter } from './types';
import { queryOf, type FilterSubject } from './filter';
import { executionModeOf, variantKindOf } from './kind';
import { defaultInterface } from './constants';
import { hasScriptActions, isResponseSchemeConfigured, responseSchemesOf, ruleHasActiveScheme } from './lanes';
import { applyRequestActions, RequestActionError, type RequestActionResult } from './requestActions';
import {
  mockCompatibleWithTransport,
  pickRequestScheme,
  pickStaticMock,
  pickTransform,
  ruleMatchesRequest,
  selectParent,
  type RuleCandidate,
} from './select';

/** 一条用来推演的请求样本（通常来自捕获记录；字段缺失就是“未知”） */
/** JSON 深拷贝：推演不改动调用方的规则对象 */
function cloneJson<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value;
}

export interface SampleRequest {
  url: string;
  method: string;
  protocol?: string;
  /** 未捕获时为 undefined：请求头相关的条件与试算都按未知处理 */
  headers?: Record<string, string>;
  body?: unknown;
  bodyUnavailable?: boolean;
  transport?: string;
}

/** 草稿方案保存后所属的位置 */
export interface SchemeDraft {
  kind: 'request' | 'response';
  /** new = 新建父规则；否则是目标父规则的 key */
  target: 'new' | string;
  /** target = new 时：放进哪个分组（没有则新建）、匹配范围是什么 */
  groupId?: string;
  newGroupName?: string;
  match?: Pick<DefaultInterfaceObject, 'matchMethod' | 'matchType' | 'request' | 'pageUrlFilter'>;
  scheme: RequestScheme | ResponseVariant;
}

export interface SimulationInput {
  groups: AjaxDataListObject[];
  pageUrl?: string;
  sample: SampleRequest;
  draft?: SchemeDraft;
  /** 手动指定的真实响应 status；不传表示“等待真实响应” */
  statusAssume?: number;
}

export type SimulationWarning =
  'parent-shadowed' | 'parent-disabled' | 'parent-inactive' | 'request-lane-off' | 'mock-shadows-request';

export interface Simulation {
  /** 草稿方案（或无草稿时的赢家）所属的父规则 */
  parent?: RuleCandidate;
  /** 新建出来的父规则 */
  created: boolean;
  /** 草稿方案所在的父规则在全局顺序里排第几 */
  order?: number;
  /** 按全局顺序会先命中的父规则；它不是草稿的父规则时，草稿可能不生效 */
  winner?: RuleCandidate;
  requestLane: boolean;
  responseLane: boolean;
  request?: RequestScheme;
  mock?: ResponseVariant;
  transform?: ResponseVariant;
  /** 没有指定真实 status，JS 转换要等响应回来才能判定 */
  transformPending: boolean;
  branch: 'inactive' | 'mock' | 'rewrite' | 'real';
  /** 请求改写的计算结果；脚本模式无法静态计算，changesUnknown = true */
  changes?: RequestActionResult;
  changesUnknown?: boolean;
  changesError?: string;
  /** 样本的请求头 / 请求体没有被捕获，对应的试算结果不完整 */
  headersUnknown?: boolean;
  bodyUnknown?: boolean;
  warnings: SimulationWarning[];
}

export interface ParentCandidate {
  rule: DefaultInterfaceObject;
  group: AjaxDataListObject;
  /** 命中候选中的顺序号（分组从上到下、组内从上到下），从 1 开始 */
  order: number;
  /** 当前是否参与选择（开关、是否有会生效的方案） */
  active: boolean;
}

export function subjectOfSample(sample: SampleRequest): FilterSubject {
  return {
    url: sample.url,
    method: sample.method,
    protocol: sample.protocol ?? 'http',
    headers: sample.headers,
    body: sample.body,
    bodyUnavailable: sample.bodyUnavailable,
    query: queryOf(sample.url),
  };
}

function flatten(groups: AjaxDataListObject[]): RuleCandidate[] {
  return groups.flatMap((group) => (group.interfaceList ?? []).map((rule) => ({ rule, group })));
}

/** 活动规则集里可能命中这条样本的父规则，按侧栏顺序排列（不看开关与方案，只看匹配范围） */
export function listParentCandidates(
  groups: AjaxDataListObject[],
  pageUrl: string | undefined,
  sample: Pick<SampleRequest, 'url' | 'method'>,
): ParentCandidate[] {
  const context = { pageUrl: pageUrl ?? '', requestUrl: sample.url, method: sample.method };
  const result: ParentCandidate[] = [];
  let order = 0;
  for (const candidate of flatten(groups)) {
    if (!ruleMatchesRequest(candidate, context)) continue;
    order += 1;
    result.push({ ...candidate, order, active: candidate.rule.open !== false && ruleHasActiveScheme(candidate.rule) });
  }
  return result;
}

/** 在内存里把草稿方案拼进规则列表：新建父规则（排在分组末尾）或追加到已有父规则的对应分区末尾 */
function applyDraft(groups: AjaxDataListObject[], draft: SchemeDraft, sample: SampleRequest): string {
  const scheme = cloneJson(draft.scheme);
  if (draft.target !== 'new') {
    for (const group of groups) {
      const rule = group.interfaceList.find((entry) => entry.key === draft.target);
      if (!rule) continue;
      rule.lanes = rule.lanes ?? { request: { enabled: true, schemes: [] }, response: { enabled: true } };
      if (draft.kind === 'request') {
        rule.lanes.request.schemes = [...(rule.lanes.request.schemes ?? []), scheme as RequestScheme];
      } else {
        rule.responses = [...(rule.responses ?? []), scheme as ResponseVariant];
      }
      return rule.key;
    }
    return '';
  }
  const rule: DefaultInterfaceObject = {
    ...defaultInterface(),
    key: 'draft-rule',
    open: true,
    matchMethod: draft.match?.matchMethod ?? sample.method,
    matchType: draft.match?.matchType ?? 'normal',
    request: draft.match?.request ?? sample.url,
    pageUrlFilter: draft.match?.pageUrlFilter,
    // 新建父规则只启用草稿所在的分区，另一个分区未配置
    lanes: {
      request: {
        enabled: draft.kind === 'request',
        schemes: draft.kind === 'request' ? [scheme as RequestScheme] : [],
      },
      response: { enabled: draft.kind === 'response' },
    },
    responses: draft.kind === 'response' ? [scheme as ResponseVariant] : [],
  };
  let group = groups.find((entry) => entry.id === draft.groupId);
  if (!group) {
    group = {
      id: 'draft-group',
      summaryText: draft.newGroupName ?? '',
      headerClass: 'ajax-tools-color-blue',
      collapseActiveKeys: [],
      interfaceList: [],
    };
    groups.push(group);
  }
  group.interfaceList.push(rule);
  return rule.key;
}

export function simulate(input: SimulationInput): Simulation {
  const { sample } = input;
  const subject = subjectOfSample(sample);
  let groups = input.groups;
  let parentKey: string | undefined;
  if (input.draft) {
    groups = cloneJson(input.groups);
    parentKey = applyDraft(groups, input.draft, sample);
  }
  const candidates = flatten(groups);
  const context = {
    pageUrl: input.pageUrl ?? '',
    requestUrl: sample.url,
    method: sample.method,
    subject,
    transport: sample.transport,
  };
  const winner = selectParent(candidates, context);
  const target = parentKey ? candidates.find((candidate) => candidate.rule.key === parentKey) : winner;
  const simulation: Simulation = {
    created: !!parentKey && input.draft?.target === 'new',
    requestLane: !!target?.rule.lanes?.request.enabled,
    responseLane: !!target?.rule.lanes?.response.enabled,
    transformPending: true,
    branch: 'inactive',
    warnings: [],
    headersUnknown: sample.headers === undefined,
    bodyUnknown: sample.bodyUnavailable === true,
  };
  if (!target) return simulation;
  simulation.parent = target;
  simulation.order = candidates.indexOf(target) + 1;
  if (winner && winner !== target) {
    simulation.winner = winner;
    simulation.warnings.push('parent-shadowed');
  }
  if (target.rule.open === false) {
    simulation.warnings.push('parent-disabled');
  } else if (winner !== target && !ruleHasActiveScheme(target.rule)) {
    simulation.warnings.push('parent-inactive');
  }
  if (!simulation.requestLane) {
    simulation.warnings.push('request-lane-off');
  }
  if (winner !== target) return simulation;

  const { rule } = winner;
  const request = pickRequestScheme(rule, subject);
  const mock = pickStaticMock(rule, subject, sample.transport);
  if (request) {
    simulation.request = request;
  }
  if (mock) {
    simulation.mock = mock;
    simulation.branch = 'mock';
    if (request) {
      simulation.warnings.push('mock-shadows-request');
    }
  } else {
    simulation.branch = request ? 'rewrite' : 'real';
    if (input.statusAssume !== undefined) {
      simulation.transformPending = false;
      const transform = pickTransform(rule, subject, input.statusAssume);
      if (transform) {
        simulation.transform = transform;
      }
    }
    if (request) {
      if (hasScriptActions(request.actions)) {
        simulation.changesUnknown = true;
      } else {
        try {
          simulation.changes = applyRequestActions(
            {
              url: sample.url,
              method: sample.method,
              headers: sample.headers ?? {},
              body: sample.body,
              bodyUnavailable: sample.bodyUnavailable,
            },
            request.actions,
          );
        } catch (error) {
          simulation.changesError = error instanceof RequestActionError ? error.code : 'unknown';
        }
      }
    }
  }
  return simulation;
}

function sameCondition(left: RuleFilter, right: RuleFilter): boolean {
  return (
    left.field === right.field &&
    (left.key ?? '') === (right.key ?? '') &&
    left.op === right.op &&
    String(left.value ?? '') === String(right.value ?? '')
  );
}

/**
 * 规则内遮挡：请求改写方案的条件被同一父规则下某个启用的静态 Mock 完全覆盖时，
 * 这个请求方案永远不会执行（Mock 总是先短路）。只做“条件是子集”这一种确定性判断；
 * 流 Mock 还需匹配传输层（不传 transport 时不把它们视为确定覆盖）。
 */
export function coveringMockOf(
  rule: Partial<DefaultInterfaceObject> | undefined | null,
  scheme: Partial<RequestScheme> | undefined | null,
  transport?: string,
): ResponseVariant | undefined {
  if (!rule?.lanes?.response?.enabled || (scheme?.conditionMode ?? 'all') !== 'all') return undefined;
  const own = (scheme?.conditions ?? []).filter((row) => row.field !== 'status');
  return responseSchemesOf(rule).find((mock) => {
    if (
      mock.open === false ||
      executionModeOf(mock) !== 'mock' ||
      !isResponseSchemeConfigured(mock) ||
      (mock.conditionMode ?? 'all') !== 'all'
    ) {
      return false;
    }
    const kind = variantKindOf(mock);
    if ((kind === 'ws' || kind === 'sse') && (!transport || !mockCompatibleWithTransport(mock, transport))) {
      return false;
    }
    return (mock.conditions ?? [])
      .filter((row) => row.field !== 'status')
      .every((row) => own.some((mine) => sameCondition(mine, row)));
  });
}
