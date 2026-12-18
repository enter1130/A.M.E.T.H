import { defineConfig } from 'vitest/config';

// 技術驗證 102：不放進一般的測試，要另外指定這個設定才跑（本機假模型，不連公司的 LLM）
export default defineConfig({
  test: {
    include: ['spikes/102-memory-approval/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 120_000,
  },
});
