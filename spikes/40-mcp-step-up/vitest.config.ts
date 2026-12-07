import { defineConfig } from 'vitest/config';

// 技術驗證 40：不放進一般的測試，要另外指定這個設定才跑；一個一個檔案跑（OAuth 回呼用固定的埠）
export default defineConfig({
  test: {
    include: ['spikes/40-mcp-step-up/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
  },
});
