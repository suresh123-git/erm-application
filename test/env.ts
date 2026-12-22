// Test settings. Every key and password is generated fresh for each run in vitest.config.ts (or
// supplied by the caller as TEST_* variables), so the repository holds no secret, not even a test one.
const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set; run the tests through vitest (vitest.config.ts generates it)`);
  return v;
};

const host = process.env.TEST_DB_HOST ?? 'localhost';
const port = process.env.TEST_DB_PORT ?? '5432';
const user = process.env.TEST_DB_OWNER ?? 'postgres';
const pass = process.env.TEST_DB_OWNER_PASSWORD ? `:${encodeURIComponent(process.env.TEST_DB_OWNER_PASSWORD)}` : '';
const appPassword = need('TEST_APP_DB_PASSWORD');

export const env = {
  dbName: 'erm_test',
  appPassword,
  adminUrl: `postgres://${user}${pass}@${host}:${port}/postgres`,
  ownerUrl: `postgres://${user}${pass}@${host}:${port}/erm_test`,
  // A second database that plays a dedicated tenant database (ENT-01).
  dedName: 'erm_test_ded',
  dedOwnerUrl: `postgres://${user}${pass}@${host}:${port}/erm_test_ded`,
  dedAppUrl: `postgres://erm_app:${appPassword}@${host}:${port}/erm_test_ded`,
  appUrl: `postgres://erm_app:${appPassword}@${host}:${port}/erm_test`,
  devSecret: need('TEST_AUTH_DEV_SECRET'),
  platformKey: need('TEST_PLATFORM_API_KEY'),
  integrationKey: need('TEST_INTEGRATION_SECRET_KEY'),
  metricsToken: need('TEST_METRICS_TOKEN'),
  transportKey: need('TEST_CONFIG_TRANSPORT_KEY'),
};
