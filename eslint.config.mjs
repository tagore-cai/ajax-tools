import js from '@eslint/js';
import pluginVue from 'eslint-plugin-vue';
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript';
import prettierPlugin from 'eslint-plugin-prettier';
import prettierConfig from 'eslint-config-prettier';
import localRules from './scripts/eslint-local-rules.mjs';
import globals from 'globals';

/**
 * ESLint 扁平配置（ESLint 9）。
 *
 * 目标：
 *   1. 正确性：JS + TS + Vue 的推荐规则，只保留项目真正需要的例外（见下方注释）。
 *   2. 格式化：Prettier 统一 JS / TS / Vue / SCSS 排版，ESLint 通过 eslint-plugin-prettier
 *      把格式问题报成 lint error；`pnpm lint:fix` 仍然是一键修复入口。
 *   3. 项目约定：SFC 顶层块顺序 template -> script -> style（与 scripts/sort-sfc-blocks.mjs 一致）。
 *
 * 说明：
 *   - 这是「格式化型」配置，不开启类型感知（typed linting），以保证保存时足够快；
 *     类型层面的问题交给 pnpm compile（vue-tsc）。
 *   - no-undef 对 TS / .vue 关闭：WXT 会自动注入 browser、defineBackground 等全局量，
 *     且未定义标识符已由 vue-tsc 兜底（typescript-eslint 官方也建议对 TS 关掉 no-undef）。
 */
export default defineConfigWithVueTs(
  {
    name: 'app/ignores',
    ignores: [
      'node_modules/**',
      '.output/**',
      '.wxt/**',
      '.shots/**',
      '.workbuddy/**',
      'assets/**',
      'public/**',
      'coverage/**',
    ],
  },

  js.configs.recommended,

  pluginVue.configs['flat/essential'],
  vueTsConfigs.recommended,

  {
    name: 'app/language-options',
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,vue}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },

  {
    name: 'app/typescript',
    files: ['**/*.{ts,mts,cts,vue}'],
    rules: {
      // WXT 自动导入的全局量（browser / defineBackground / defineContentScript ...）
      'no-undef': 'off',
      // 重构（组件拆分）留下了不少死代码，先用警告列出清单，逐步清理；
      // 下划线前缀表示「有意不用」。新写的代码按 0 警告要求处理。
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      // 存量代码里拦截器与 mock 数据有 37 处 any，先以警告提示，不阻塞 lint
      '@typescript-eslint/no-explicit-any': 'warn',
      // 空接口 / {} 在本项目里用于泛型占位，保持宽松
      '@typescript-eslint/no-empty-object-type': 'off',
      // 扩展与注入脚本会保留诊断日志，console 不做限制
      'no-console': 'off',
    },
  },

  {
    name: 'app/boundary-utils',
    files: ['src/utils/**/*.{ts,vue}'],
    rules: {
      // 层间依赖只允许 views -> components -> ui/editor -> utils -> packages。
      // utils 是纯逻辑层，不能反向依赖 UI；共享类型放 src/types.ts。
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/views/**', '**/components/**', '@/views/**', '@/components/**'],
              message: 'utils 层不能依赖 views/components；共享逻辑留在 utils，共享类型放 src/types.ts。',
            },
          ],
        },
      ],
    },
  },

  {
    name: 'app/boundary-components',
    files: ['src/components/**/*.{ts,vue}'],
    rules: {
      // 共享组件不能知道具体页面；页面私有 UI 放 src/views/<入口>/。
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/views/**', '@/views/**'],
              message: 'components 是共享组件层，不能依赖 views；页面私有组件放 src/views/<入口>/。',
            },
          ],
        },
      ],
    },
  },

  {
    name: 'app/vue',
    files: ['**/*.vue'],
    rules: {
      // 项目约定：SFC 顶层块顺序（Prettier 不重排块）
      'vue/block-order': ['error', { order: ['template', 'script', 'style'] }],
      // 项目约定：script 必须 lang="ts"，style 必须 lang="scss"
      'vue/block-lang': ['error', { script: { lang: 'ts' }, style: { lang: 'scss' } }],
      // 模板里用 v-html 注入内联 SVG 是 AppIcon 的既定实现
      'vue/no-v-html': 'off',
      // 组件就叫 App.vue / AppIcon.vue，不强制多单词
      'vue/multi-word-component-names': 'off',
    },
  },

  {
    name: 'app/prettier',
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,vue}'],
    // vendored 拦截内核保留原有写法，不参与 Prettier 重排
    ignores: ['packages/interceptor-core/**'],
    plugins: { prettier: prettierPlugin },
    rules: {
      'prettier/prettier': 'error',
      // 排版交给 Prettier 后，这两条会与它的输出互相打架
      'arrow-body-style': 'off',
      'prefer-arrow-callback': 'off',
    },
  },

  // 必须放最后：关闭 ESLint 中与 Prettier 冲突的排版规则
  prettierConfig,

  {
    // vendored 拦截引擎：保留其原有写法，不套本项目风格
    name: 'app/vendored-lib',
    files: ['packages/interceptor-core/**'],
    rules: {
      '@typescript-eslint/no-this-alias': 'off',
      'no-prototype-builtins': 'off',
    },
  },

  {
    name: 'app/control-flow',
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,vue}'],
    // vendored 内核保持原样
    ignores: ['packages/interceptor-core/**'],
    plugins: { local: localRules },
    rules: {
      // 单行 return/throw/break/continue 允许不加大括号；一旦 body 换行（例如行太长），必须补大括号
      curly: ['error', 'multi-line'],
      // 单行 if/else 只放简单控制流；赋值、调用等必须用块或改成三元表达式（规则自带修复）
      'local/require-braces-for-non-simple-if': 'error',
    },
  },

  {
    name: 'app/scripts',
    files: ['scripts/**/*.mjs', 'mock/**/*.mjs'],
    languageOptions: {
      globals: {
        ...globals.node,
        // 测试台通过 CDP 连真实浏览器，chrome.* 是调试协议对象
        chrome: 'readonly',
      },
    },
    rules: {
      'no-console': 'off',
    },
  },
);
