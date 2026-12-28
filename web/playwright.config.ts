import { defineConfig } from '@playwright/test';

/**
 * UI end-to-end tests (ULV-01) against a running API and web dev server.
 * Each run seeds its own sandbox tenant (global-setup.ts), so tests never depend on earlier runs.
 *   API:  npm start (repo root, AUTH_MODE=dev)   Web: npx vite --port 5173 (web/)
 *   Run:  npx playwright test    (E2E_CHROME=/path/to/chrome to use an installed browser)
 */
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : {},
  },
  // The audit runs after the workflows so every kind of record exists to look at.
  projects: [
    { name: 'workflows', testMatch: /(core-workflows|resilience-workflows|governance-workflows|analytics-workflows|ai-workflows|f10-workflows|operator-workflows)\.spec\.ts/ },
    { name: 'accessibility', testMatch: /accessibility\.spec\.ts/, dependencies: ['workflows'] },
  ],
});
