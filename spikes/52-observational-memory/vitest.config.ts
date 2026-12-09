import { defineConfig } from 'vitest/config';

// 技術驗證 52：不放進一般的測試，要另外指定這個設定才跑（會呼叫真的模型）
export default defineConfig({
  test: {
    include: ['spikes/52-observational-memory/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 900_000,
    hookTimeout: 120_000,
  },
});
