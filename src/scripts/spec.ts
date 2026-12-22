import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { buildOpenApi, createApp } from '../bootstrap.js';
import { loadConfig } from '../common/config.js';

/** Builds the app without a database or listener and returns its OpenAPI document. */
export async function currentSpec() {
  const config = loadConfig({
    DATABASE_URL: 'postgres://unused@localhost/unused',
    AUTH_MODE: 'dev',
    AUTH_DEV_SECRET: 'x'.repeat(32),
    PLATFORM_API_KEY: 'x'.repeat(32),
    ...process.env,
    NODE_ENV: 'development',
  } as NodeJS.ProcessEnv);
  const app = await createApp(config, { schedule: false, logger: false });
  await app.init();
  const doc = buildOpenApi(app);
  await app.close();
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  doc.info.version = pkg.version;
  return doc;
}
