#!/usr/bin/env node
/**
 * 统一 Vue SFC 顶层块顺序：<template> -> <script> -> <style>
 *
 * 用法：
 *   node scripts/sort-sfc-blocks.mjs            # 就地整理 src/ 下所有 .vue
 *   node scripts/sort-sfc-blocks.mjs --check    # 只检查，不写文件；顺序不对时退出码 1
 *   node scripts/sort-sfc-blocks.mjs src mock   # 指定目录或文件
 *
 * 规则：
 *   - 模板块永远在最前，脚本块居中，样式块在最后；其他自定义块保持在末尾。
 *   - 同类块有多个时（如 <script setup> + <script>），保持它们原来的相对顺序。
 *   - 块内部的代码一字不改，只调整块之间的相对位置，块之间恰好一个空行。
 *   - 块的开始/结束标签按 SFC 约定写在行首（第 0 列）。
 */
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', '.output', '.wxt', 'dist', 'coverage']);
const OPEN_RE = /^<(template|script|style)(\s|>)/;
const DEFAULT_TARGETS = ['src'];

/** 从行首的 <script ...> 开始，找到开标签真正的结束位置（跳过引号内的 >），返回 { end, tag }。 */
function readOpenTag(source, start) {
  const m = OPEN_RE.exec(source.slice(start));
  if (!m) return null;
  const tag = m[1];
  let i = start + tag.length + 1; // 跳过 "<tag"
  let quote = null;
  for (; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return { end: i + 1, tag };
    }
  }
  throw new Error('开标签没有闭合的 ">"');
}

/** 找到独占一行的结束标签位置；块内缩进的同名标签（如模板里的 <template #icon>）不会被误判。 */
function findBlockClose(source, tag, from) {
  const closeTag = '</' + tag + '>';
  let idx = from;
  while (idx < source.length) {
    idx = source.indexOf(closeTag, idx);
    if (idx === -1) return -1;
    const atLineStart = idx === 0 || source[idx - 1] === '\n';
    const rest = source.slice(idx + closeTag.length);
    const cleanTail = /^[ \t]*(?:\n|$)/.test(rest);
    if (atLineStart && cleanTail) return idx;
    idx += closeTag.length;
  }
  return -1;
}

/** 解析 SFC 顶层块。返回 preamble（第一个块之前的注释/空行）与按出现顺序排列的块。 */
function parseSfc(source) {
  const blocks = [];
  let preamble = '';
  let i = 0;
  let lastEnd = 0;

  while (i < source.length) {
    const lineStart = i === 0 || source[i - 1] === '\n';
    if (lineStart) {
      const open = readOpenTag(source, i);
      if (open) {
        const closeTag = '</' + open.tag + '>';
        const closeAt = findBlockClose(source, open.tag, open.end);
        if (closeAt === -1) throw new Error('缺少独占一行的 ' + closeTag);
        const between = source.slice(lastEnd, i);
        if (blocks.length === 0) {
          preamble = between;
        } else {
          blocks[blocks.length - 1].trailing = between;
        }
        blocks.push({ tag: open.tag, text: source.slice(i, closeAt + closeTag.length), trailing: '' });
        i = closeAt + closeTag.length;
        lastEnd = i;
        continue;
      }
    }
    i += 1;
  }

  const epilogue = blocks.length ? source.slice(lastEnd) : source;
  return { preamble: preamble, blocks: blocks, epilogue: epilogue };
}

/** 将块按 template -> script -> style 重排，块间恰好一个空行，文件以单个换行结尾。 */
function renderSfc(parsed) {
  const grouped = { template: [], script: [], style: [] };
  const others = [];
  for (const block of parsed.blocks) {
    if (grouped[block.tag]) {
      grouped[block.tag].push(block);
    } else {
      others.push(block);
    }
  }
  const ordered = grouped.template.concat(grouped.script, grouped.style, others);
  const pieces = ordered.map((block) => (block.text + (block.trailing || '')).replace(/\s+$/, ''));
  const chunks = [];
  if (parsed.preamble.trim()) {
    chunks.push(parsed.preamble.replace(/\s+$/, ''));
  }
  chunks.push(...pieces);
  // 最后一个块之后的注释/内容原样保留在文件末尾
  if (parsed.epilogue.trim()) {
    chunks.push(parsed.epilogue.trim());
  }
  return chunks.join('\n\n') + '\n';
}

/** 递归收集 .vue 文件；参数是文件时直接用，是目录时递归，跳过 SKIP_DIRS。 */
async function collectVueFiles(target) {
  const info = await stat(target);
  if (info.isFile()) return target.endsWith('.vue') ? [target] : [];
  const entries = await readdir(target, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      files.push(...(await collectVueFiles(full)));
    } else if (entry.name.endsWith('.vue')) {
      files.push(full);
    }
  }
  return files.sort();
}

async function main() {
  const argv = process.argv.slice(2);
  const checkOnly = argv.includes('--check');
  const targets = argv.filter((arg) => !arg.startsWith('--'));
  const roots = targets.length ? targets : DEFAULT_TARGETS;

  const files = [];
  for (const root of roots) {
    try {
      files.push(...(await collectVueFiles(root)));
    } catch (error) {
      console.error('[sort-sfc] 无法读取 ' + root + '：' + error.message);
      process.exitCode = 2;
      return;
    }
  }

  const badlyOrdered = [];
  const changed = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    let next;
    try {
      next = renderSfc(parseSfc(source));
    } catch (error) {
      console.error('[sort-sfc] ' + path.relative(process.cwd(), file) + '：' + error.message);
      process.exitCode = 2;
      continue;
    }
    if (next === source) continue;
    if (checkOnly) {
      badlyOrdered.push(path.relative(process.cwd(), file));
    } else {
      await writeFile(file, next, 'utf8');
      changed.push(path.relative(process.cwd(), file));
    }
  }

  if (checkOnly) {
    if (badlyOrdered.length) {
      console.error('[sort-sfc] 以下文件的块顺序不是 template -> script -> style：');
      for (const file of badlyOrdered) console.error('  - ' + file);
      console.error('运行 pnpm fmt:sfc 自动修复。');
      process.exitCode = 1;
    } else {
      console.log('[sort-sfc] 已检查 ' + files.length + ' 个 .vue 文件，块顺序全部正确。');
    }
    return;
  }

  console.log('[sort-sfc] 共 ' + files.length + ' 个 .vue 文件，调整 ' + changed.length + ' 个。');
  for (const file of changed) console.log('  ✓ ' + file);
}

main().catch((error) => {
  console.error('[sort-sfc] 执行失败：' + (error && error.stack ? error.stack : error));
  process.exitCode = 2;
});
