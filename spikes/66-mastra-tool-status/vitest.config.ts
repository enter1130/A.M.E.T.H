import { defineConfig } from 'vitest/config';

// 技術驗證 66：不放進一般的測試，要另外指定這個設定才跑（只用本機的假模型伺服器）
export default defineConfig({
  test: {
    include: ['spikes/66-mastra-tool-status/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 120_000,
  },
});
