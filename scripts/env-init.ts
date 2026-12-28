/**
 * Creates a local .env from .env.example with a fresh random value for every secret.
 * The repository never holds a key: .env is git-ignored, and each developer gets their own.
 *
 *   npm run env:init            # writes .env (refuses to overwrite)
 *   npm run env:init -- --force # replaces an existing .env, generating new secrets
 *
 * Shared and production environments do not use .env: their secrets come from the secrets
 * manager as environment variables (docs/runbooks/operations.md).
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const force = process.argv.includes('--force');

// URL-safe so the database passwords can sit inside connection strings unescaped.
const random = (bytes = 32) => randomBytes(bytes).toString('base64url');

const values: Record<string, string> = {
  POSTGRES_PASSWORD: random(24),
  APP_DB_PASSWORD: random(24),
  AUTH_DEV_SECRET: random(),
  PLATFORM_API_KEY: random(),
  INTEGRATION_SECRET_KEY: random(),
  DOWNLOAD_SIGNING_SECRET: random(),
  CONFIG_TRANSPORT_KEY: random(),
  MOBILE_SIGNING_SECRET: random(),
  SESSION_SIGNING_SECRET: random(),
  METRICS_TOKEN: random(24),
};
values.DATABASE_URL = `postgres://erm_app:${values.APP_DB_PASSWORD}@localhost:5432/erm`;
values.DATABASE_OWNER_URL = `postgres://postgres:${values.POSTGRES_PASSWORD}@localhost:5432/erm`;

const filled = new Set<string>();
const out = readFileSync('.env.example', 'utf8')
  .split('\n')
  .map((line) => {
    const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
    const value = key ? values[key] : undefined;
    if (!key || value === undefined) return line;
    filled.add(key);
    return `${key}=${value}`;
  });
const missing = Object.keys(values).filter((k) => !filled.has(k));
if (missing.length) throw new Error(`.env.example has no line for: ${missing.join(', ')}`);

// 'wx' creates the file only if it does not exist, in one step, so an existing .env is never overwritten.
try {
  writeFileSync('.env', out.join('\n'), { mode: 0o600, flag: force ? 'w' : 'wx' });
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  console.error('.env already exists. Use `npm run env:init -- --force` to replace it with new secrets.');
  process.exit(1);
}
console.log(`Wrote .env with new secrets for ${filled.size} settings (file mode 600). Never commit it.`);
