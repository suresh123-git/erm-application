import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPECTED_MIGRATION } from './schema.js';

describe('EXPECTED_MIGRATION', () => {
  it('names the newest migration file, so readiness fails on a stale database', () => {
    const files = readdirSync(new URL('../../db/migrations', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
    expect(EXPECTED_MIGRATION).toBe(files.at(-1));
  });
});
