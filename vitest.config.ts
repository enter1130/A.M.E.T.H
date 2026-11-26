import { defineConfig } from 'vitest/config';

// 單元測試：packages 和 apps/desktop/src/main 裡的 *.test.ts
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/desktop/src/main/**/*.test.ts'],
    environment: 'node',
  },
});
