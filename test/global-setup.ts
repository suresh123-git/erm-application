import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { env } from './env.js';

/** Recreates the test databases (shared, and one dedicated) and applies every migration, as production deploys do. */
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: env.adminUrl });
  await admin.connect();
  for (const db of [env.dbName, env.dedName]) {
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${db}`);
  }
  await admin.end();
  execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'scripts/migrate.ts'], {
    env: { ...process.env, DATABASE_OWNER_URL: env.ownerUrl, APP_DB_PASSWORD: env.appPassword, DB_CLUSTERS: 'ded', DATABASE_OWNER_URL__DED: env.dedOwnerUrl },
    stdio: 'inherit',
  });
}
