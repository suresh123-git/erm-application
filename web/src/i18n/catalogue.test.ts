import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from './en.json';

/** Every literal t('key') in the app has English text, so no screen ever shows a raw key. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?)$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });
}

function has(key: string): boolean {
  let node: unknown = en;
  const parts = key.split('.');
  for (let i = 0; i < parts.length; i++) {
    const obj = node as Record<string, unknown>;
    const last = i === parts.length - 1;
    if (last && (parts[i]! in obj || Object.keys(obj).some((k) => k.startsWith(`${parts[i]}_`)))) return true;
    node = obj?.[parts[i]!];
    if (node === undefined) return false;
  }
  return true;
}

describe('English catalogue', () => {
  it('has text for every key the screens use', () => {
    const src = resolve(__dirname, '..');
    const used = new Set<string>();
    for (const f of files(src)) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g)) used.add(m[1]!);
    const missing = [...used].filter((k) => !has(k));
    expect(missing).toEqual([]);
    expect(used.size).toBeGreaterThan(500);
  });
});
