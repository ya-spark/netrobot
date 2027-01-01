import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The part that the server uses to draw an artefact for printing. It is never sent to a browser. */
export default defineConfig({
  plugins: [react()],
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: 'src/print.tsx',
    outDir: '../server/dist/print',
    emptyOutDir: true,
    assetsInlineLimit: 10_000_000,
  },
});
