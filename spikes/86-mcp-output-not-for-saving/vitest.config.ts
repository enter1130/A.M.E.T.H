import { defineConfig } from 'vitest/config';

// 技術驗證 86：不放進一般的測試（會呼叫公司的 LLM、跑 playwright MCP），要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/86-mcp-output-not-for-saving/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 3_600_000,
    hookTimeout: 180_000,
  },
});
