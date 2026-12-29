import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import pluginImports from './eslint/plugin-imports.js';
import runtimeLine from './eslint/runtime-line.js';

export default defineConfig(
  { ignores: ['**/dist/'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  { files: ['**/*.{js,mjs}'], languageOptions: { globals: globals.node } },
  {
    plugins: {
      netrobot: { rules: { 'plugin-imports': pluginImports, 'runtime-line': runtimeLine } },
    },
    rules: {
      'netrobot/plugin-imports': 'error',
      'netrobot/runtime-line': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' },
      ],
    },
  },
);
