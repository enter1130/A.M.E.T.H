import { defineConfig } from 'vitest/config';

// 技術驗證 113：不放進一般的測試（會開兩個 playwright 的瀏覽器），要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/113-same-mcp-two-profiles/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 1_800_000,
    hookTimeout: 60_000,
  },
});
