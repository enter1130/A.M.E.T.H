import { defineConfig } from 'vitest/config';

// 技術驗證 80：不放進一般的測試，要另外指定這個設定才跑（只用假 LLM，不連公司的伺服器）
export default defineConfig({
  test: {
    include: ['spikes/80-mcp-image-resize/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
