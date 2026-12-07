import { defineConfig } from 'vitest/config';

// 技術驗證 34：不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/34-tool-image/*.test.ts'],
    environment: 'node',
  },
});
