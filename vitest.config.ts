import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['{apps,packages,plugins}/**/*.test.ts', '{eslint,tests}/**/*.test.{js,ts}'] },
});
