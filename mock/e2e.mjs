#!/usr/bin/env node
/**
 * 端到端测试：真实浏览器 + 真实扩展 + 真实 mock 服务。
 *
 * 流程：起 mock 服务 → 用「加载了扩展」的浏览器打开测试页 → 写入规则 → 逐个用例点按钮 → 收集页面自己的判定。
 *
 * 用法：
 *   node mock/e2e.mjs                 # 全部用例
 *   node mock/e2e.mjs --group status   # 只跑某组
 *   node mock/e2e.mjs --only json-simple,xhr-sync
 *   HEADLESS=0 node mock/e2e.mjs       # 强制有头浏览器（默认优先无头）
 *
 * 前置：pnpm build（产物在 .output/chrome-mv3）
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CASES, buildRuleConfig } from './cases.mjs';
import { e2eExitCode, failedE2EResults } from './e2eResult.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, '.output/chrome-mv3');
const PORT = Number(process.env.PORT || 5178);
// 末尾斜杠会让 `${BASE}/` 变成 `//`，服务端按目录处理直接 404；统一去掉
const BASE = (process.env.BASE || `http://localhost:${PORT}`).replace(/\/+$/, '');
const BROWSER_BIN = process.env.BROWSER_BIN || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';

const argv = process.argv.slice(2);
const argValue = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const onlyIds = argValue('--only')
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const onlyGroup = argValue('--group');

const C = {
  dim: '\x1b[2m',
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  bold: '\x1b[1m',
};

/* ------------------------------------------------------------------ 服务 */

async function ping(base) {
  try {
    const res = await fetch(`${base}/__ping`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await ping(BASE)) return { spawned: false, port: PORT };
  const port = PORT;
  const child = spawn(process.execPath, [path.join(ROOT, 'mock/server.mjs')], {
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 150));

    if (await ping(BASE)) return { spawned: true, child, port };
  }
  child.kill();
  throw new Error(`mock 服务启动失败（${BASE}）`);
}

/* ------------------------------------------------------------------ 浏览器 */

async function launch(headless) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajax-tools-e2e-'));
  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      executablePath: BROWSER_BIN,
      headless,
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-features=Translate',
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        // Chromium 137+ 需要该开关才允许命令行加载扩展
        '--enable-unsafe-extension-debugging',
      ],
    });
    return { context, userDataDir };
  } catch (error) {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw error;
  }
}

async function waitForServiceWorker(context, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const workers = context.serviceWorkers();
    if (workers.length) return workers[0];

    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/* ------------------------------------------------------------------ 主流程 */

async function main() {
  let context;
  let userDataDir;
  let spawnedServer = false;
  let serverChild;

  try {
    if (!fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) {
      throw new Error(`找不到扩展产物 ${EXT_DIR}，请先执行 pnpm build`);
    }
    if (!fs.existsSync(BROWSER_BIN)) {
      throw new Error(`找不到浏览器：${BROWSER_BIN}（可用 BROWSER_BIN 指定 Chromium 内核浏览器）`);
    }

    const server = await ensureServer();
    spawnedServer = server.spawned;
    serverChild = server.child;
    console.log(`${C.dim}mock 服务：${BASE}${spawnedServer ? '（本次启动）' : '（复用已运行）'}${C.reset}`);

    const headlessPref = process.env.HEADLESS !== '0';
    let launched = await launch(headlessPref);
    context = launched.context;
    userDataDir = launched.userDataDir;
    let worker = await waitForServiceWorker(context, headlessPref ? 6000 : 10000);

    if (!worker && headlessPref) {
      console.log(`${C.yellow}无头模式下扩展未启动，改用有头模式${C.reset}`);
      await context.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
      launched = await launch(false);
      context = launched.context;
      userDataDir = launched.userDataDir;
      worker = await waitForServiceWorker(context, 12000);
    }
    if (!worker) throw new Error('扩展没有加载成功（service worker 未启动）');

    const extensionId = new URL(worker.url()).host;
    console.log(`${C.dim}扩展 id：${extensionId}${C.reset}`);

    // 写入规则：直接进 storage，等价于「面板里导入 JSON」
    const rules = buildRuleConfig(BASE);
    await worker.evaluate(async (ajaxDataList) => {
      await chrome.storage.local.set({
        ajaxDataList,
        ajaxToolsSwitchOn: true,
        ajaxToolsSwitchOnNot200: true,
        ajaxToolsTopLevelOnly: true,
        iframeVisible: false,
      });
    }, rules);
    console.log(`${C.dim}已写入 ${rules[0].interfaceList.length} 条规则${C.reset}`);

    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    let currentCase = '';
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      consoleErrors.push({ case: currentCase, text: message.text().slice(0, 400) });
    });
    page.on('pageerror', (error) => pageErrors.push({ case: currentCase, text: String(error.message).slice(0, 400) }));

    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__MOCK_TESTS__, null, { timeout: 15000 });

    // 等 pageScript 拿到规则：content 在脚本 load 后广播，稍等一下更稳
    await page.waitForFunction(() => window.__ajaxToolsPageScript === true, null, { timeout: 10000 });
    await page.waitForTimeout(500);

    let selected = CASES;
    if (onlyGroup) {
      selected = selected.filter((item) => item.group === onlyGroup);
    }
    if (onlyIds?.length) {
      selected = selected.filter((item) => onlyIds.includes(item.id));
    }
    if (!selected.length) throw new Error('没有匹配的用例，检查 --group / --only');

    console.log(`${C.bold}开始执行 ${selected.length} 个用例${C.reset}\n`);

    const results = [];
    for (const item of selected) {
      const transports = item.transports ?? ['fetch', 'xhr'];
      for (const transport of transports) {
        currentCase = `${item.id}:${transport}`;
        const before = consoleErrors.length;
        let outcome;
        try {
          outcome = await withTimeout(
            page.evaluate(([id, t]) => window.__MOCK_TESTS__.run(id, t), [item.id, transport]),
            25000,
            `${item.id}:${transport} 超时（25s）`,
          );
        } catch (error) {
          outcome = { state: 'error', detail: `执行失败：${error?.message ?? error}`, status: 0, ms: 0, body: '' };
        }
        const newErrors = consoleErrors.slice(before).map((entry) => entry.text);
        results.push({ ...outcome, id: item.id, title: item.title, transport, consoleErrors: newErrors });
        printResult(results.at(-1));
      }
    }

    /* ---------------- 汇总 ---------------- */
    const counts = results.reduce((acc, item) => {
      acc[item.state] = (acc[item.state] ?? 0) + 1;
      return acc;
    }, {});

    console.log(`\n${C.bold}汇总${C.reset}`);
    for (const state of ['pass', 'fail', 'miss', 'error']) {
      if (!counts[state]) continue;
      const color = { pass: C.green, fail: C.red, miss: C.yellow, error: C.magenta }[state];
      console.log(`  ${color}${state}${C.reset}  ${counts[state]}`);
    }

    const problems = failedE2EResults(results, CASES);
    if (problems.length) {
      console.log(`\n${C.bold}${C.red}未通过用例${C.reset}`);
      for (const item of problems) {
        console.log(`  ${C.red}✗${C.reset} ${item.id} ${C.dim}(${item.transport})${C.reset} ${item.detail}`);
      }
    }

    const missed = results.filter((item) => item.state === 'miss');
    if (missed.length) {
      console.log(
        `\n${C.bold}${C.yellow}未命中规则${C.reset}${C.dim}（多数是无规则用例，若该用例有规则则是真问题）${C.reset}`,
      );
      for (const item of missed) {
        const hasRule = CASES.find((c) => c.id === item.id)?.rule;
        console.log(
          `  ${hasRule ? C.red : C.dim}${hasRule ? '!' : '-'}${C.reset} ${item.id} ${C.dim}(${item.transport})${C.reset} ${item.detail}`,
        );
      }
    }

    if (pageErrors.length) {
      console.log(`\n${C.bold}${C.red}页面未捕获异常${C.reset}`);
      for (const error of pageErrors.slice(0, 20)) console.log(`  ${error.case || '-'} ${error.text}`);
    }

    const reportPath = path.join(ROOT, 'mock/report.json');
    fs.writeFileSync(
      reportPath,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          base: BASE,
          extensionId,
          counts,
          results,
          pageErrors,
        },
        null,
        2,
      ),
    );
    console.log(`\n${C.dim}报告：${reportPath}${C.reset}`);

    process.exitCode = e2eExitCode(results, CASES, pageErrors);
  } finally {
    await context?.close().catch(() => undefined);
    if (userDataDir) {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
    if (spawnedServer && serverChild) {
      serverChild.kill();
    }
  }
}

function printResult(item) {
  const color = { pass: C.green, fail: C.red, miss: C.yellow, error: C.magenta }[item.state] ?? C.reset;
  const mark = { pass: '✓', fail: '✗', miss: '·', error: '!' }[item.state] ?? '?';
  const meta = `${item.status ?? 0} ${item.ms ?? 0}ms`.padEnd(12);
  console.log(
    `${color}${mark}${C.reset} ${String(item.id).padEnd(32)} ${C.dim}${item.transport.padEnd(11)}${C.reset} ${meta} ${item.detail ?? ''}`,
  );
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

main().catch((error) => {
  console.error(`${C.red}${error?.stack ?? error}${C.reset}`);
  process.exitCode = 1;
});
