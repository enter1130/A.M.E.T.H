import { defineConfig } from 'vitest/config';

// 技術驗證 18 第 3 段（e2e.test.ts）：會呼叫公司的 LLM，所以不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/18-skills/e2e.test.ts'],
    environment: 'node',
  },
});
