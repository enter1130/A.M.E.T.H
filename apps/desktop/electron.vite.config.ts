// electron-vite：一次建置 Main（含 Agent 的進入點）、preload、畫面
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          // Agent：Main 用 utilityProcess.fork 啟動 out/main/agent.js
          agent: resolve(import.meta.dirname, '../../packages/core/src/agent-main.ts'),
          // 測試用的 MCP 伺服器（--selftest 用 Electron 的 Node 模式啟動）
          'fake-mcp': resolve(import.meta.dirname, '../../packages/core/src/testing/fake-mcp-server.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      // 視窗開了 sandbox，preload 要是單一個 CommonJS 檔
      rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    plugins: [react()],
    // 兩個頁面：主視窗、懸浮球（09 §10）
    build: {
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/renderer/index.html'),
          ball: resolve(import.meta.dirname, 'src/renderer/ball.html'),
        },
      },
    },
  },
});
