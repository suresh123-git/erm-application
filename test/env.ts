const host = process.env.TEST_DB_HOST ?? 'localhost';
const port = process.env.TEST_DB_PORT ?? '5432';
const user = process.env.TEST_DB_OWNER ?? 'postgres';
const pass = process.env.TEST_DB_OWNER_PASSWORD ? `:${process.env.TEST_DB_OWNER_PASSWORD}` : '';

export const env = {
  dbName: 'erm_test',
  appPassword: 'test-app-password',
  adminUrl: `postgres://${user}${pass}@${host}:${port}/postgres`,
  ownerUrl: `postgres://${user}${pass}@${host}:${port}/erm_test`,
  appUrl: `postgres://erm_app:test-app-password@${host}:${port}/erm_test`,
  devSecret: 'test-secret-test-secret-test-secret-1234',
  platformKey: 'test-platform-key-test-platform-key-1234',
};
