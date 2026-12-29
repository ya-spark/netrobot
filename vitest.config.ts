import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Hosted Windows runners can be several times slower than the others.
    testTimeout: 20_000,
    // Starting a whole server before the tests of a file takes just as long there.
    hookTimeout: 30_000,
    include: ['{apps,packages,plugins,eslint,tests}/**/*.test.{js,ts,tsx}'],
    exclude: [...configDefaults.exclude, '**/dist/**'],
  },
});
