// Only for `npm run dev`. Releases are built by scripts/build.mjs.
import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/app/',
  resolve: { alias: { '@core': path.resolve(import.meta.dirname, '../core/index.ts') } },
});
