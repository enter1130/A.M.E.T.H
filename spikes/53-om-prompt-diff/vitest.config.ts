import { defineConfig } from 'vitest/config';

// 技術驗證 53：不放進一般的測試，要另外指定這個設定才跑（只用假伺服器）
export default defineConfig({
  test: {
    include: ['spikes/53-om-prompt-diff/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
