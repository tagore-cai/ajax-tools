/**
 * 测试用 TS 解析钩子：Node 26 原生剥离类型，但仓库里的 import 不带扩展名，
 * 这里只补「相对路径 + 无扩展名 → .ts」这一条规则，让测试能直接加载 src/utils。
 */
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier)) {
      try {
        const url = new URL(specifier + '.ts', context.parentURL);
        if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
      } catch { /* fall through */ }
    }
    return nextResolve(specifier, context);
  },
});
