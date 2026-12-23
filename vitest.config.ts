import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,plugins,eslint,tests}/**/*.test.{js,ts}'],
    exclude: [...configDefaults.exclude, '**/dist/**'],
  },
});
