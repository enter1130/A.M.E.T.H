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
  },
});
