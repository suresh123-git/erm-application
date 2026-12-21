import 'reflect-metadata';
import { writeFile } from 'node:fs/promises';
import { buildOpenApi, createApp } from '../bootstrap.js';
import { loadConfig } from '../common/config.js';

// Builds the app without listening and writes openapi.json: the contract handed to the frontend team.
const config = loadConfig({
  DATABASE_URL: 'postgres://unused@localhost/unused',
  AUTH_MODE: 'dev',
  AUTH_DEV_SECRET: 'x'.repeat(32),
  PLATFORM_API_KEY: 'x'.repeat(32),
  ...process.env,
} as NodeJS.ProcessEnv);
const app = await createApp(config, { schedule: false, logger: false });
await app.init();
await writeFile('openapi.json', JSON.stringify(buildOpenApi(app), null, 2));
await app.close();
console.log('wrote openapi.json');
