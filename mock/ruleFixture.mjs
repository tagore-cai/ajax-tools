/**
 * 存量套件的夹具适配器：把旧形状的规则升级成当前模型（lanes + responses）。
 *
 * 为什么需要它：请求改写 v1.1 之后，没有 lanes 的规则在读取入口直接被丢弃（旧数据不解释、不执行），
 * 而几十个套件的历史夹具都还是旧形状（规则级 responseText / replacementUrl / requestPayloadText ...）。
 * 与其逐个手改几百条夹具（容易改错，也看不出原本在测什么），
 * 不如在「写进 storage 之前」统一升级一次——每个套件只需要在种数据的地方套一层。
 *
 * 映射关系与旧引擎的实际行为一一对应：
 *   - 没有 responses 的规则：规则级 responseText / language / replacementStatusCode / streamKind /
 *     binaryKey ... 就是旧引擎的「兜底方案」→ responses 里的一条方案
 *       · JavaScript = 先发真实请求再转换（transform），其余内容形态都是静态 Mock
 *       · 响应体与状态码都为空 = 旧引擎不动响应（只做请求改写）→ 响应区没有方案
 *   - 已经带 responses 的规则：逐条升级方案；旧引擎读取时会把「已配置的无条件方案」挪到最后，这里照做
 *   - replacementUrl / replacementMethod / headers(JSON) / requestPayloadText
 *     → 请求改写方案的进阶脚本模式（actions.script），语义与旧版完全一致
 *
 * 已经是当前模型（带 lanes）的规则原样返回，所以新老夹具可以混用。
 */

const STREAM_LANGUAGES = new Set(['sse', 'websocket', 'ws']);

function isJavaScript(language) {
  const value = String(language ?? '').toLowerCase();
  return value === 'javascript' || value === 'js';
}

/**
 * 这段文本是「响应头行」（k: v 多行）还是「请求头 JSON」。
 * 旧规则的 rule.headers 两种含义都有过，旧引擎靠同一个判定把它们分到响应侧 / 请求侧。
 */
function looksLikeHeaderLines(text) {
  const source = String(text ?? '').trim();
  if (!source) return false;
  try {
    JSON.parse(source);
    return false;
  } catch {
    /* 不是 JSON，继续按 k: v 判断 */
  }
  return source.split(/\r?\n/).some((line) => /^\s*[^:\s]+:\s*\S/.test(line));
}

/** 按内容形态推导执行方式：JavaScript（HTTP）= 转换，其余（含 SSE / WS / 二进制）= 静态 Mock */
function executionModeOf(fields) {
  const language = String(fields.language ?? '').toLowerCase();
  const stream =
    !!fields.binaryKey || fields.streamKind === 'ws' || fields.streamKind === 'sse' || STREAM_LANGUAGES.has(language);
  return !stream && isJavaScript(language) ? 'transform' : 'mock';
}

/** 方案有没有会生效的内容（与引擎 isResponseSchemeConfigured 同义） */
export function hasContent(variant) {
  return !!(
    variant &&
    (variant.bodyMode === 'replace' ||
      variant.responseText?.length ||
      variant.binaryKey ||
      String(variant.statusCode ?? '').trim() ||
      String(variant.responseHeaders ?? '').trim())
  );
}

/**
 * 旧形状的响应方案 → 当前模型：补上 executionMode，其余字段原样保留。
 * 旧版的 passthrough =「真实响应体透传，只改状态码与响应头」：新模型里只有 JS 转换拿得到真实响应，
 * 所以升级成一条空脚本的转换方案（状态码 / 响应头照旧生效，正文不动），行为与旧引擎一致。
 */
export function upgradeVariant(variant, index = 0, key = 'v') {
  if (
    variant.bodyMode === 'passthrough' &&
    !variant.binaryKey &&
    !variant.streamKind &&
    !STREAM_LANGUAGES.has(String(variant.language ?? '').toLowerCase())
  ) {
    const rest = { ...variant };
    delete rest.responseText;
    return {
      id: variant.id ?? `${key}-${index}`,
      open: true,
      conditions: [],
      conditionMode: 'all',
      ...rest,
      language: 'javascript',
      executionMode: 'transform',
    };
  }
  const executionMode = variant.executionMode ?? executionModeOf(variant);
  return {
    id: variant.id ?? `${key}-${index}`,
    open: true,
    conditions: [],
    conditionMode: 'all',
    ...variant,
    executionMode,
  };
}

/**
 * 旧形状的规则 → 当前模型。带 lanes 的规则原样返回。
 * 只做结构升级，不碰匹配范围（request / matchType / matchMethod / filters）。
 */
export function upgradeRule(rule) {
  if (!rule || rule.lanes) return rule;

  const {
    replacementUrl = '',
    replacementMethod = '',
    headers = '',
    requestPayloadText = '',
    responseText = '',
    language = 'json',
    replacementStatusCode = '',
    responses,
    bodyMode,
    streamKind,
    sseKeepOpen,
    binaryKey,
    binaryMeta,
    ...rest
  } = rule;

  /* ---------- 请求侧：旧版四个请求改写字段 → 进阶脚本模式 ---------- */
  const script = {};
  if (String(replacementUrl ?? '').trim()) {
    script.url = replacementUrl;
  }
  if (String(replacementMethod ?? '').trim()) {
    script.method = replacementMethod;
  }
  if (String(headers ?? '').trim() && !looksLikeHeaderLines(headers)) {
    script.headers = headers;
  }
  if (String(requestPayloadText ?? '').trim()) {
    script.body = requestPayloadText;
  }
  const requestSchemes = Object.keys(script).length
    ? [{ id: `${rule.key}-request`, enabled: true, conditions: [], conditionMode: 'all', actions: { script } }]
    : [];

  /* ---------- 响应侧 ---------- */
  let variants;
  if (Array.isArray(responses) && responses.length) {
    variants = responses.map((variant, index) => upgradeVariant(variant, index, rule.key));
    // 旧引擎读取时把「已配置的无条件方案」当作兜底挪到最后，存量用例的命中预期都建立在这个顺序上
    const fallbackIndex = variants.findLastIndex(
      (variant) => !(variant.conditions ?? []).length && hasContent(variant),
    );
    if (fallbackIndex >= 0 && fallbackIndex !== variants.length - 1) {
      const [fallback] = variants.splice(fallbackIndex, 1);
      variants.push(fallback);
    }
  } else {
    variants = [];
    const fallback = {};
    if (bodyMode === 'passthrough') {
      // 旧版透传：正文不动，只保留状态码 / 响应头 → 空脚本的 JS 转换
      Object.assign(fallback, { language: 'javascript', bodyMode });
    } else if (responseText || bodyMode === 'replace') {
      Object.assign(fallback, { responseText, language, ...(bodyMode ? { bodyMode } : {}) });
    }
    if (replacementStatusCode) {
      fallback.statusCode = String(replacementStatusCode);
    }
    if (streamKind) {
      fallback.streamKind = streamKind;
    }
    if (sseKeepOpen !== undefined) {
      fallback.sseKeepOpen = sseKeepOpen;
    }
    if (binaryKey) {
      fallback.binaryKey = binaryKey;
      if (binaryMeta) {
        fallback.binaryMeta = binaryMeta;
      }
    }
    // 老数据里被写成「响应头行」的 rule.headers → 方案的 responseHeaders
    if (looksLikeHeaderLines(headers)) {
      fallback.responseHeaders = headers;
    }
    if (hasContent(fallback)) {
      variants = [upgradeVariant({ ...fallback, id: `${rule.key}-response` }, 0, rule.key)];
    }
  }

  return {
    // 扁平响应字段不再被引擎与界面读写，留空占位只为导入导出结构稳定
    replacementStatusCode: '',
    responseText: '',
    language: 'json',
    sseKeepOpen: false,
    ...rest,
    lanes: { request: { enabled: true, schemes: requestSchemes }, response: { enabled: true } },
    responses: variants,
  };
}

/** 升级一个分组列表里的全部规则（写进 storage 之前用） */
export function upgradeGroups(groups) {
  return (groups ?? []).map((group) =>
    Array.isArray(group?.interfaceList) ? { ...group, interfaceList: group.interfaceList.map(upgradeRule) } : group,
  );
}
