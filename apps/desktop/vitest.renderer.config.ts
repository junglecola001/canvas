import { defineConfig } from 'vitest/config';

/** 渲染层独立测试配置（jsdom）。与 vitest.config.ts 中的 projects 配置等价，便于单独运行与排查。 */
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/renderer/**/*.test.{ts,tsx}'],
    setupFiles: ['./test/setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    pool: 'forks',
    fileParallelism: false,
    maxWorkers: 1
  }
});
