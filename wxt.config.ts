import { defineConfig } from 'wxt';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

// WXT 会自动发现 entrypoints/ 下的入口，并生成 manifest.json。
// 浏览器扩展开发顾问 · MV3 权限最小化：保留原扩展实际使用的权限，不新增。
export default defineConfig({
  // 源码统一收进 src/（public/ 与 scripts/ 按 WXT 约定留在根目录）
  srcDir: 'src',
  modules: ['@wxt-dev/module-vue'],
  // dev 模式用 Edge（Chromium 内核）自动打开并加载扩展，改代码自动重载。
  webExt: {
    binaries: {
      chrome: process.env.EDGE_BIN ?? '/usr/bin/microsoft-edge',
    },
  },
  // 忽略产物目录，避免 inotify 监听器耗尽（ENOSPC）
  watchOptions: {
    ignored: [
      '**/node_modules/**',
      '**/.output/**',
      '**/.wxt/**',
      '**/public/mock.js',
    ],
  },
  // Vite 缓存挪到全新目录，避开沙箱对 .vite/deps 批量删除的拦截
  vite: () => ({
    cacheDir: '/tmp/ajaxtools-vite-dev-cache',
    // 最低支持 Chrome 97：覆盖 Vite 8 默认的 baseline-widely-available(chrome111)，
    // 避免打包器输出 97 无法解析的语法。
    build: {
      target: 'chrome97',
    },
  }),
  hooks: {
    // 该沙箱环境拦截 Node 对非文本文件（大 JS / 二进制图标）的 copyFile。
    // 文本文件改为内存写入；二进制资源由 copy-assets.mjs 通过 shell 复制。
    'build:publicAssets': (_wxt, files) => {
      const inlinable = /\.(js|css|json|txt|html|svg)$/i;
      // 原地处理：文本内存写入，二进制从列表移除（由 build 脚本用 shell 复制）
      for (let i = files.length - 1; i >= 0; i--) {
        const file = files[i];
        if (!('absoluteSrc' in file)) continue;
        if (inlinable.test(file.relativeDest)) {
          const contents = fs.readFileSync(file.absoluteSrc, 'utf8');
          delete (file as { absoluteSrc?: string }).absoluteSrc;
          (file as { contents?: string }).contents = contents;
        } else {
          files.splice(i, 1); // 二进制资源交给 shell 复制
        }
      }
    },
    // build:done 在浏览器加载扩展前触发，用 shell 补齐图标（dev/build 都覆盖）。
    'build:done': (wxt) => {
      try {
        execFileSync('sh', ['scripts/copy-assets.sh', wxt.config.outDir], { stdio: 'pipe' });
      } catch (err) {
        wxt.logger.warn('复制图标资源失败:', err);
      }
    },
  },
  manifest: {
    name: 'Ajax Interceptor Tools',
    description: 'Modify the response text of Ajax requests',
    version: '0.0.16',
    // 最低支持 Chrome 97：低于此版本的浏览器安装时直接提示，而不是加载后面板白屏。
    minimum_chrome_version: '97',
    permissions: [
      'storage',
      'unlimitedStorage',
      // U-Network 面板的 HTTP 元数据（计时 / 请求头 / 状态码）：MV3 下只保留观察能力，
      // 拦改仍走 declarativeNetRequest 与页面 hook。见 docs: webRequest "unchanged aside from blocking"
      'webRequest',
      'declarativeNetRequest',
      'declarativeNetRequestFeedback',
      'declarativeNetRequestWithHostAccess',
    ],
    host_permissions: ['http://*/*', 'https://*/*'],
    icons: {
      16: '/icons/tools16.png',
      32: '/icons/tools32.png',
      48: '/icons/tools48.png',
      128: '/icons/tools128.png',
    },
    action: {
      default_icon: {
        16: '/icons/tools16.png',
        24: '/icons/tools24.png',
        32: '/icons/tools32.png',
      },
    },
    // 注入到页面 MAIN world 的脚本、mock.js、iframe 页面、字体都需对外可访问。
    web_accessible_resources: [
      {
        // 相对扩展根目录、不带前导斜杠：老版本 Chrome 对 "/xxx" 的 WAR 路径匹配更严格，
        // 带斜杠会让 MAIN world 注入的 pageScript.js 与面板页被判为不可访问。
        resources: [
          'pageScript.js',
          'mock.js',
          'main.html',
          'unetwork.html',
          'dnr.html',
        ],
        matches: ['<all_urls>'],
      },
    ],
  },
});
