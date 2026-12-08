import { defineConfig } from 'vitest/config';

// 技術驗證 51：不放進一般的測試，要另外指定這個設定才跑（只用假的模型伺服器）
export default defineConfig({
  test: {
    include: ['spikes/51-finish-reason/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
