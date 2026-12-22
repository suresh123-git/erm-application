import { randomBytes } from 'node:crypto';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Fresh secrets for every test run. Set here, in the main process, so the global setup and every
// test worker see the same values. A caller may pass its own TEST_* values instead.
for (const name of ['TEST_APP_DB_PASSWORD', 'TEST_AUTH_DEV_SECRET', 'TEST_PLATFORM_API_KEY', 'TEST_INTEGRATION_SECRET_KEY', 'TEST_METRICS_TOKEN', 'TEST_CONFIG_TRANSPORT_KEY']) {
  process.env[name] ||= randomBytes(32).toString('base64url');
}

// SWC compiles decorators with metadata, which Nest's dependency injection needs.
const plugins = [swc.vite({ module: { type: 'es6' } })];

export default defineConfig({
  test: {
    projects: [
      { plugins, test: { name: 'unit', environment: 'node', include: ['src/**/*.spec.ts'] } },
      {
        plugins,
        test: {
          name: 'e2e',
          environment: 'node',
          include: ['test/**/*.e2e.test.ts'],
          globalSetup: ['test/global-setup.ts'],
          fileParallelism: false,
          hookTimeout: 60_000,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
