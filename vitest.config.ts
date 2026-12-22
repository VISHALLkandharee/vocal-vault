import path from 'node:path';
import { defineConfig } from 'vitest/config';

const alias = {
  '@core': path.resolve('core/index.ts'),
  'npm:@supabase/supabase-js@2.49.4': path.resolve('tests/support/supabase-js.ts'),
};
export default defineConfig({
  resolve: { alias },
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/{core,compat,server,repo}/**/*.test.ts'] } },
      // Needs `npm run build` first, and a browser: `npx playwright install chromium`, or CHROMIUM_PATH.
      { extends: true, test: { name: 'browser', include: ['tests/browser/**/*.test.ts'], fileParallelism: false } },
    ],
  },
});
