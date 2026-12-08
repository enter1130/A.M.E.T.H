import { defineConfig } from 'vitest/config';

// 技術驗證 44：不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/44-mcp-open-discovery/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
  },
});
