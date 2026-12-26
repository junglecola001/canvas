import { defineConfig } from 'vitest/config';

/** 主进程（Node 环境）测试。渲染层测试使用 vitest.renderer.config.ts（jsdom）。 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/main/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks'
  }
});
