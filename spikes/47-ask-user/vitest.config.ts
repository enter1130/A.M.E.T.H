import { defineConfig } from 'vitest/config';

// 技術驗證 47：不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/47-ask-user/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
  },
});
