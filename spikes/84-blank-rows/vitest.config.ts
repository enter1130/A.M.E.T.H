import { defineConfig } from 'vitest/config';

// 技術驗證 84：不放進一般的測試（會呼叫公司的 LLM），要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/84-blank-rows/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 14_400_000,
    hookTimeout: 60_000,
  },
});
