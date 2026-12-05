import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import pkg from './package.json';
import { designStyleScopePlugin } from './src/renderer/features/design/host/style-scope';

// 合并说明：dev 曾为手工 multi-input 显式复刻默认 external（nodeExternal）。
// 本分支已改用 `?modulePath` 独立构建 agent worker、main 保持官方单入口，
// 默认 external 自然生效，nodeExternal 随之成为死代码，故一并移除。

// remote 只在 Main 使用；共享协议源码必须打进产物而非 external。
const remoteAlias = path.resolve(__dirname, 'packages/remote/src/index.ts');

export default defineConfig({
  main: {
    build: {
      // Agent utilityProcess 走 `?modulePath` isolated build；Main 保持官方单入口，
      // 避免手工 multi-input 把无 export 的启动入口 tree-shake 成 0B facade。
      externalizeDeps: true,
      rollupOptions: {
        // externalizeDeps 只认 dependencies；node-llama-cpp 在 optionalDependencies 里，
        // 被打进 bundle 后它对 .node 绑定的动态 require 会失效。
        external: ['node-llama-cpp'],
      },
    },
    resolve: {
      alias: {
        '@shared': path.resolve(__dirname, 'src/shared'),
        '@enso/remote': remoteAlias,
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: true,
    },
    resolve: {
      alias: {
        '@shared': path.resolve(__dirname, 'src/shared'),
      },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss(), designStyleScopePlugin()],
    define: {
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(pkg.version),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src/renderer'),
        '@shared': path.resolve(__dirname, 'src/shared'),
        '@vetta-org/plugin-sdk': path.resolve(
          __dirname,
          'src/renderer/features/design/host/sdk.ts'
        ),
        '@design-engine': path.resolve(__dirname, 'resources/design/engine'),
        '@design-agent': path.resolve(__dirname, 'resources/design'),
      },
    },
    // diff 高亮 worker（@pierre/diffs）含动态 import，iife 格式打不了，需 es
    worker: { format: 'es' },
    build: {
      // electron-vite renderer 默认 minify:false，未压缩的 mermaid/shiki chunk 有十几 MB
      minify: 'esbuild',
      rollupOptions: {
        input: {
          index: path.resolve(__dirname, 'src/renderer/index.html'),
          settings: path.resolve(__dirname, 'src/renderer/settings.html'),
          design: path.resolve(__dirname, 'src/renderer/design.html'),
        },
      },
    },
  },
});
