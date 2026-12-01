import { defineConfig } from 'vitest/config';

// 技術驗證 21：不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/21-suspend/spike.test.ts'],
    environment: 'node',
  },
});
