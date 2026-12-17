#!/usr/bin/env node
/**
 * 全量回归串行 runner。
 *
 * 为什么必须串行：每个套件都会启动一个本地 HTTP 服务并拉起带扩展的 Chromium，
 * 并行跑会抢同一个端口 / 抢同一个扩展加载目录，表现为「某几个套件莫名崩溃」，
 * 而单独跑又全过 —— 这种假失败比真失败更费时间。
 *
 * 用法：
 *   node mock/run-all.mjs                 # 全部套件
 *   node mock/run-all.mjs sidebar         # 只跑名字匹配的套件
 *   node mock/run-all.mjs sidebar,variants,veditor   # 逗号分隔 = 多个名字
 *   node mock/run-all.mjs --browser       # 只跑浏览器套件；--pure 只跑纯逻辑套件
 *   SUITE_TIMEOUT=180000 node mock/run-all.mjs       # 单个套件超时（毫秒，默认 10 分钟）
 * 前置：pnpm build（产物在 .output/chrome-mv3）
 *
 * 单个套件超时后整个进程组会被杀掉（套件自己拉起的浏览器、mock 服务一起），
 * 否则一个卡死的套件会让全量回归永远跑不完，还留下一堆残留进程。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const SUITES = [
  { name: 'e2e-result', file: 'mock/verify-e2e-result.mjs', pure: true },
  { name: 'sse-parser', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-sse-parser.mjs'], pure: true },
  { name: 'xhr-request', file: 'mock/verify-xhr-request.mjs' },
  {
    name: 'rule-import-plan',
    cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-rule-import-plan.mjs'],
    pure: true,
  },
  { name: 'capture-bodies', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-capture-bodies.mjs'], pure: true },
  { name: 'request-body', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-request-body.mjs'], pure: true },
  {
    name: 'captured-foundation',
    cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-captured-foundation.mjs'],
    pure: true,
  },
  { name: 'rule-mutations', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-rule-mutations.mjs'], pure: true },
  { name: 'package-api', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-package-api.mjs'], pure: true },
  {
    name: 'package-regressions',
    cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-package-regressions.mjs'],
    pure: true,
  },
  { name: 'request-rewrite', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-request-rewrite.mjs'], pure: true },
  { name: 'request-rewrite-e2e', file: 'mock/verify-request-rewrite-e2e.mjs' },
  { name: 'request-rewrite-ui', file: 'mock/verify-request-rewrite-ui.mjs' },
  { name: 'response-plan', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-response-plan.mjs'], pure: true },
  {
    name: 'captured-add-plan',
    cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-captured-add-plan.mjs'],
    pure: true,
  },
  { name: 'rule-copy-plan', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-rule-copy-plan.mjs'], pure: true },
  { name: 'rule-history', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-rule-history.mjs'], pure: true },
  { name: 'common-utils', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-common-utils.mjs'], pure: true },
  { name: 'filters', cmd: ['--import', './mock/ts-loader.mjs', 'mock/verify-filters.mjs'], pure: true },
  { name: 'filter', file: 'mock/verify-filter.mjs' },
  { name: 'json', file: 'mock/verify-json.mjs' },
  { name: 'har', file: 'mock/verify-har.mjs' },
  { name: 'settings', file: 'mock/verify-settings.mjs' },
  { name: 'backup', file: 'mock/verify-backup.mjs' },
  { name: 'layout', file: 'mock/verify-layout.mjs' },
  { name: 'dnr-save', file: 'mock/verify-dnr-save.mjs' },
  { name: 'sidebar', file: 'mock/verify-sidebar.mjs' },
  { name: 'tab-panel', file: 'mock/verify-tab-panel.mjs' },
  { name: 'panel-layout', file: 'mock/verify-panel-layout.mjs' },
  { name: 'empty-responses', file: 'mock/verify-empty-responses.mjs' },
  { name: 'unmatched', file: 'mock/verify-unmatched-editable.mjs' },
  { name: 'variants', file: 'mock/verify-variants.mjs' },
  { name: 'templates', file: 'mock/verify-templates.mjs' },
  { name: 'fullscreen-editor', file: 'mock/verify-fullscreen-editor.mjs' },
  { name: 'identity', file: 'mock/verify-identity.mjs' },
  { name: 'inline', file: 'mock/verify-inline-edit.mjs' },
  { name: 'headers', file: 'mock/verify-response-headers.mjs' },
  { name: 'fnargs', file: 'mock/verify-fn-args.mjs' },
  { name: 'sse', file: 'mock/verify-sse.mjs' },
  { name: 'streams-page', file: 'mock/verify-streams-page.mjs' },
  { name: 'stream-tabs', file: 'mock/verify-stream-tabs.mjs' },
  { name: 'veditor', file: 'mock/verify-variant-editor.mjs' },
  { name: 'e2e', file: 'mock/e2e.mjs' },
  { name: 'unetwork', file: 'mock/e2e-unetwork.mjs' },
];

const args = process.argv.slice(2);
const only = args.find((arg) => arg === '--pure' || arg === '--browser');
const filter = args.find((arg) => !arg.startsWith('--')) ?? '';
const names = filter
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);
let suites = SUITES;
if (only === '--pure') {
  suites = suites.filter((suite) => suite.pure);
}
if (only === '--browser') {
  suites = suites.filter((suite) => !suite.pure);
}
if (names.length) {
  suites = suites.filter((suite) => names.some((name) => suite.name.includes(name)));
}
if (!suites.length) {
  console.error('没有匹配的套件：' + (filter || only));
  process.exit(1);
}
// 单个套件的超时；非纯逻辑套件默认更宽（要起浏览器）
const TIMEOUT_MS = Number(process.env.SUITE_TIMEOUT ?? 0) || 10 * 60 * 1000;

// 浏览器解析顺序：显式 BROWSER_BIN → 常见安装位置探测（chromium / Brave / Chrome）。
// 之前写死 /usr/bin/chromium，把各套件自带的 Brave 默认值覆盖成了不存在的路径。
const CANDIDATES = [
  '/usr/bin/chromium',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const BROWSER = process.env.BROWSER_BIN ?? CANDIDATES.find((p) => existsSync(p)) ?? '';
const started = Date.now();
const results = [];

function run(suite) {
  return new Promise((resolve) => {
    const args = suite.cmd ?? [suite.file];
    // detached：套件独占一个进程组，超时时连同它拉起的浏览器 / mock 服务一起杀
    const child = spawn(process.execPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...(BROWSER ? { BROWSER_BIN: BROWSER } : {}) },
      detached: true,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, TIMEOUT_MS);
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // 去掉 ANSI 颜色码：e2e 用 chalk 输出，带码的正则匹配不到摘要
      // eslint-disable-next-line no-control-regex -- 这里就是要剥 ANSI 转义序列（\x1b 是字面意图）
      const clean = out.replace(/\u001b\[[0-9;]*m/g, '');
      const lines = clean.trim().split('\n');
      const summary = lines
        .filter((l) => /全部通过|全部检查通过|项失败|个问题|^\s*pass\s+\d+|fail\s+\d+/.test(l))
        .slice(-2)
        .map((l) => l.trim());
      const failures = lines.filter((line) => /^\s*✘|(?:Error|AssertionError|TimeoutError):|at .*mock\//.test(line));
      const timeoutLine = timedOut ? [`⏱ 超时（${TIMEOUT_MS / 1000}s），进程组已终止`] : [];
      resolve({
        name: suite.name,
        code: timedOut ? 124 : code,
        summary: timedOut ? timeoutLine : summary,
        tail: [...timeoutLine, ...new Set([...failures, ...lines.slice(-6)])].slice(-18),
      });
    });
  });
}

for (const suite of suites) {
  process.stdout.write(('▶ ' + suite.name).padEnd(14));
  const t0 = Date.now();
  const result = await run(suite);
  const ms = ((Date.now() - t0) / 1000).toFixed(1);
  const ok = result.code === 0;
  results.push({ ...result, ok, ms });
  console.log((ok ? '✔' : '✘') + ' ' + ms + 's  ' + (result.summary.join(' | ') || '(无摘要)'));
  if (!ok) {
    for (const line of result.tail) console.log('    ' + line);
  }
}

const failed = results.filter((r) => !r.ok);
const total = ((Date.now() - started) / 1000).toFixed(0);
console.log(
  '\n' +
    (failed.length === 0
      ? '全部通过 · ' + results.length + ' 个套件 · ' + total + 's'
      : failed.length + ' 个套件失败：' + failed.map((r) => r.name).join(', ')),
);
process.exit(failed.length === 0 ? 0 : 1);
