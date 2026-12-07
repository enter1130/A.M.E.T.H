import { defineConfig } from 'vitest/config';

// 技術驗證 27：不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/27-mcp-output/*.test.ts'],
    environment: 'node',
  },
});
