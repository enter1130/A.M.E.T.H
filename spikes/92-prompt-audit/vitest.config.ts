import { defineConfig } from 'vitest/config';

// 技術驗證 92：不放進一般的測試（會跑 playwright MCP）；請求在送出前攔下，不呼叫模型
export default defineConfig({
  test: {
    include: ['spikes/92-prompt-audit/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 180_000,
  },
});
