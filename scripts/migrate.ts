// Applies db/migrations/*.sql in order, each in its own transaction, as the schema owner.
// Records a checksum per file and refuses to run if an applied file was edited afterwards.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

const shared = process.env.DATABASE_OWNER_URL;
if (!shared) {
  console.error('DATABASE_OWNER_URL is required');
  process.exit(1);
}
const dir = join(import.meta.dirname, '..', 'db', 'migrations');

// Dedicated databases (ENT-01): DB_CLUSTERS names them; DATABASE_OWNER_URL__<NAME> is each owner address.
// Every database gets the same migrations, then records its own name so it knows which tenants are its own.
const targets: { name: string; url: string }[] = [{ name: 'shared', url: shared }];
for (const name of (process.env.DB_CLUSTERS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  const url = process.env[`DATABASE_OWNER_URL__${name.toUpperCase().replace(/-/g, '_')}`];
  if (!url) {
    console.error(`DATABASE_OWNER_URL__${name.toUpperCase().replace(/-/g, '_')} is required for database "${name}"`);
    process.exit(1);
  }
  targets.push({ name, url });
}

for (const target of targets) {
  if (targets.length > 1) console.log(`database ${target.name}:`);
  await migrate(target.name, target.url);
}

async function migrate(name: string, url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();

  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Map<string, string>(
      (await client.query('SELECT version, checksum FROM schema_migrations')).rows.map((r) => [r.version, r.checksum]),
    );
    const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    for (const file of files) {
      const sql = await readFile(join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const done = applied.get(file);
      if (done) {
        if (done !== checksum) throw new Error(`${file} was changed after it was applied; add a new migration instead`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [file, checksum]);
        await client.query('COMMIT');
        console.log(`applied ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`${file} failed: ${(err as Error).message}`);
      }
    }
    const password = process.env.APP_DB_PASSWORD;
    if (password && /change-?me|^(password|postgres)$/i.test(password)) {
      throw new Error('APP_DB_PASSWORD still holds a placeholder value; run `npm run env:init` or set a real password');
    }
    if (password) {
      const { rows } = await client.query("SELECT format('ALTER ROLE erm_app LOGIN PASSWORD %L', $1::text) AS sql", [password]);
      await client.query(rows[0].sql);
    }
    await client.query('UPDATE cluster_identity SET name = $1', [name]);
    console.log('migrations up to date');
  } finally {
    await client.end();
  }
}
