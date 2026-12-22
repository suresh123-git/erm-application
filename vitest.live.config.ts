import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Only the live adapter checks: no database, so no global setup.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: { environment: 'node', include: ['test/live-adapters.e2e.test.ts'], testTimeout: 120_000, hookTimeout: 330_000 },
});
