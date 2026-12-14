import { defineConfig } from 'vitest/config';

// 技術驗證 76：只用假伺服器，但不放進一般的測試（要另外指定這個設定才跑）
export default defineConfig({
  test: {
    include: ['spikes/76-om-sync-threshold/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 300_000,
    hookTimeout: 60_000,
  },
});
