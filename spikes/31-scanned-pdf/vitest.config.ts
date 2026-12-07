import { defineConfig } from 'vitest/config';

// 技術驗證 31：不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/31-scanned-pdf/*.test.ts'],
    environment: 'node',
    // A、B 照順序跑，不同時打伺服器
    sequence: { concurrent: false },
  },
});
