import js from '@eslint/js';
import pluginVue from 'eslint-plugin-vue';
import { defineConfigWithVueTs, vueTsConfigs } from '@vue/eslint-config-typescript';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';

/**
 * ESLint 扁平配置（ESLint 9）。
 *
 * 目标：
 *   1. 正确性：JS + TS + Vue 的推荐规则，只保留项目真正需要的例外（见下方注释）。
 *   2. 格式化：用 @stylistic 统一 JS/TS 与 Vue 模板的排版，保存时由编辑器自动修复。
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
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/views/**', '**/components/**', '@/views/**', '@/components/**'],
          message: 'utils 层不能依赖 views/components；共享逻辑留在 utils，共享类型放 src/types.ts。',
        }],
      }],
    },
  },

  {
    name: 'app/boundary-components',
    files: ['src/components/**/*.{ts,vue}'],
    rules: {
      // 共享组件不能知道具体页面；页面私有 UI 放 src/views/<入口>/。
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/views/**', '@/views/**'],
          message: 'components 是共享组件层，不能依赖 views；页面私有组件放 src/views/<入口>/。',
        }],
      }],
    },
  },

  {
    name: 'app/vue',
    files: ['**/*.vue'],
    rules: {
      // 项目约定：SFC 顶层块顺序
      'vue/block-order': ['error', { order: ['template', 'script', 'style'] }],
      // 项目约定：script 必须 lang="ts"，style 必须 lang="scss"
      'vue/block-lang': ['error', { script: { lang: 'ts' }, style: { lang: 'scss' } }],
      // 模板里用 v-html 注入内联 SVG 是 AppIcon 的既定实现
      'vue/no-v-html': 'off',
      // 组件就叫 App.vue / AppIcon.vue，不强制多单词
      'vue/multi-word-component-names': 'off',
      // 现有模板列对齐风格（单行多属性）保留，不做强制换行
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/multiline-html-element-content-newline': 'off',
      // 格式化：模板缩进与闭合括号
      'vue/html-indent': ['error', 2, {
        attribute: 1,
        baseIndent: 1,
        closeBracket: 0,
        alignAttributesVertically: true,
      }],
      'vue/html-closing-bracket-newline': ['error', {
        singleline: 'never',
        multiline: 'always',
      }],
      'vue/html-closing-bracket-spacing': ['error', {
        startTag: 'never',
        endTag: 'never',
        selfClosingTag: 'always',
      }],
      'vue/mustache-interpolation-spacing': ['error', 'always'],
      'vue/html-self-closing': ['error', {
        html: { void: 'always', normal: 'never', component: 'always' },
        svg: 'always',
        math: 'always',
      }],
    },
  },

  {
    name: 'app/style',
    plugins: { '@stylistic': stylistic },
    rules: {
      '@stylistic/indent': ['error', 2, { SwitchCase: 1, ignoredNodes: ['ConditionalExpression'] }],
      '@stylistic/quotes': ['error', 'single', { avoidEscape: true, allowTemplateLiterals: 'always' }],
      '@stylistic/semi': ['error', 'always'],
      '@stylistic/comma-dangle': ['error', 'always-multiline'],
      '@stylistic/comma-spacing': ['error', { before: false, after: true }],
      '@stylistic/arrow-parens': ['error', 'always'],
      '@stylistic/arrow-spacing': ['error', { before: true, after: true }],
      '@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: true }],
      '@stylistic/block-spacing': ['error', 'always'],
      '@stylistic/object-curly-spacing': ['error', 'always'],
      '@stylistic/array-bracket-spacing': ['error', 'never'],
      '@stylistic/computed-property-spacing': ['error', 'never'],
      '@stylistic/space-in-parens': ['error', 'never'],
      '@stylistic/function-call-spacing': ['error', 'never'],
      '@stylistic/template-curly-spacing': ['error', 'never'],
      '@stylistic/key-spacing': ['error', { beforeColon: false, afterColon: true }],
      '@stylistic/keyword-spacing': ['error', { before: true, after: true }],
      '@stylistic/space-before-blocks': ['error', 'always'],
      '@stylistic/space-before-function-paren': ['error', {
        anonymous: 'always',
        named: 'never',
        asyncArrow: 'always',
      }],
      '@stylistic/space-infix-ops': 'error',
      '@stylistic/space-unary-ops': ['error', { words: true, nonwords: false }],
      '@stylistic/semi-spacing': ['error', { before: false, after: true }],
      '@stylistic/no-whitespace-before-property': 'error',
      '@stylistic/no-trailing-spaces': 'error',
      '@stylistic/eol-last': ['error', 'always'],
      '@stylistic/no-multiple-empty-lines': ['error', { max: 1, maxBOF: 0, maxEOF: 0 }],
      '@stylistic/padded-blocks': ['error', 'never'],
      '@stylistic/quote-props': ['error', 'as-needed'],
      // 长行在该项目里常见（内联样式、URL、i18n 文案），不限制宽度
      '@stylistic/max-len': 'off',
    },
  },

  {
    name: 'app/typescript-style',
    files: ['**/*.{ts,mts,cts,vue}'],
    rules: {
      // interface 成员用分号结尾（与 src/types.ts 现状一致）
      '@stylistic/member-delimiter-style': ['error', {
        multiline: { delimiter: 'semi', requireLast: true },
        singleline: { delimiter: 'semi', requireLast: false },
      }],
      '@stylistic/type-annotation-spacing': 'error',
      '@stylistic/type-generic-spacing': 'error',
      '@stylistic/type-named-tuple-spacing': 'error',
    },
  },

  {
    // vendored 拦截引擎：保留其原有写法，不套本项目风格
    name: 'app/vendored-lib',
    files: ['src/lib/**', 'packages/interceptor-core/**'],
    rules: {
      '@typescript-eslint/no-this-alias': 'off',
      'no-prototype-builtins': 'off',
      '@stylistic/indent': 'off',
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
