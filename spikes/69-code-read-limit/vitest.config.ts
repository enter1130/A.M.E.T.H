import { defineConfig } from 'vitest/config';

// 技術驗證 69：不放進一般的測試（不呼叫模型），要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/69-code-read-limit/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 3_600_000,
    hookTimeout: 60_000,
  },
});
