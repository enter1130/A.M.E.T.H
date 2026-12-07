import { defineConfig } from 'vitest/config';

// 技術驗證 33：不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/33-attachments-workspace/*.test.ts'],
    environment: 'node',
  },
});
