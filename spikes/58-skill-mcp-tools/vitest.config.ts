import { defineConfig } from 'vitest/config';

// 技術驗證 58：不放進一般的測試（會呼叫公司的 LLM），要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/58-skill-mcp-tools/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 1_800_000,
    hookTimeout: 60_000,
  },
});
