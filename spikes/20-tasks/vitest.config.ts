import { defineConfig } from 'vitest/config';

// 技術驗證 20：第 2 段會呼叫公司的 LLM，所以不放進一般的測試，要另外指定這個設定才跑
export default defineConfig({
  test: {
    include: ['spikes/20-tasks/spike.test.ts'],
    environment: 'node',
  },
});
