/**
 * 测试用 TS 解析钩子：Node 26 原生剥离类型，但仓库里的 import 不带扩展名，
 * 这里只补「相对路径 + 无扩展名 → .ts」这一条规则，让测试能直接加载 src/utils。
 */
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WORKSPACE_PACKAGES = {
  '@ajax-tools/interceptor-core': '../packages/interceptor-core/src/index.ts',
  '@ajax-tools/rule-engine': '../packages/rule-engine/src/index.ts',
  '@ajax-tools/common-utils': '../packages/common-utils/src/index.ts',
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    // 工作区包直接指向 TS 源码：测试不需要先构建
    if (WORKSPACE_PACKAGES[specifier]) {
      return { url: new URL(WORKSPACE_PACKAGES[specifier], import.meta.url).href, shortCircuit: true };
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier)) {
      for (const suffix of ['.ts', '/index.ts']) {
        try {
          const url = new URL(specifier + suffix, context.parentURL);
          if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
        } catch {
          /* 尝试下一个后缀 */
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
