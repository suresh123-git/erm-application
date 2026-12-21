import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { env } from './env.js';

/** Recreates the test database and applies every migration, exactly as production deploys do. */
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: env.adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${env.dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${env.dbName}`);
  await admin.end();
  execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'scripts/migrate.ts'], {
    env: { ...process.env, DATABASE_OWNER_URL: env.ownerUrl, APP_DB_PASSWORD: env.appPassword },
    stdio: 'inherit',
  });
}
