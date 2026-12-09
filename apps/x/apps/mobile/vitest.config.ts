import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests for the app's own logic (2026-12-01): the modules under src/lib that
// import no React Native, run in Node as the other packages' tests are.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
