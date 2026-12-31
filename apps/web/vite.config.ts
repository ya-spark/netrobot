import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Files are asked for beside the page, so that it also works under a public address.
  base: './',
  server: { proxy: { '/api': 'http://127.0.0.1:4310' } },
});
