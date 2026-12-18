import { defineConfig } from 'vitest/config';

// 單元測試：packages、apps/desktop/src/main 和畫面（renderer，只測純函式）裡的 *.test.ts
export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/desktop/src/main/**/*.test.ts',
      'apps/desktop/src/renderer/**/*.test.ts',
    ],
    environment: 'node',
    // 整合測試要跑真的 Mastra、假的 LLM 和 MCP 伺服器：逾時只在這裡設一個（等條件的時間由 testing/kit.ts 的 until 管）
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
