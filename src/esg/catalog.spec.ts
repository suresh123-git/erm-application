import { describe, expect, it } from 'vitest';
import { loadConfig } from '../common/config.js';
import { BRSR_ATTRIBUTES, derive, ESG_METRICS } from './catalog.js';

describe('ESG catalog', () => {
  it('derives ratios only from complete inputs', () => {
    const v = new Map<string, number | null>([['A', 30], ['B', 20], ['T', 250], ['Z', 0], ['N', null]]);
    expect(derive({ num: ['A', 'B'], den: ['T'] }, v)).toBe(0.2);
    expect(derive({ num: ['B'], den: ['A'], scale: 100 }, v)).toBeCloseTo(66.667, 3);
    expect(derive({ num: ['A'], den: ['Z'] }, v)).toBeNull();
    expect(derive({ num: ['A', 'N'], den: ['T'] }, v)).toBeNull();
    expect(derive({ num: ['A'] }, v)).toBe(30);
  });

  it('covers all nine BRSR Core attributes; derived metrics use collected inputs only', () => {
    expect(new Set(ESG_METRICS.map((m) => m.brsrAttribute).filter(Boolean))).toEqual(new Set(Object.keys(BRSR_ATTRIBUTES).map(Number)));
    const inputs = new Set(ESG_METRICS.filter((m) => !m.formula).map((m) => m.code));
    for (const m of ESG_METRICS.filter((x) => x.formula)) for (const c of [...m.formula!.num, ...(m.formula!.den ?? [])]) expect(inputs.has(c), `${m.code} uses ${c}`).toBe(true);
    expect(new Set(ESG_METRICS.map((m) => m.code)).size).toBe(ESG_METRICS.length);
  });
});

describe('enterprise settings', () => {
  const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost/db', PLATFORM_API_KEY: 'k'.repeat(40), AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://login.example.in' };
  it('needs an address for every dedicated database and reads them by name', () => {
    expect(() => loadConfig({ ...base, DB_CLUSTERS: 'acme' })).toThrow(/DATABASE_URL__ACME is required/);
    expect(() => loadConfig({ ...base, DB_CLUSTERS: 'shared' })).toThrow(/not a valid database name/);
    const c = loadConfig({ ...base, DB_CLUSTERS: 'acme, big-bank', DATABASE_URL__ACME: 'postgres://a@db1/erm', DATABASE_URL__BIG_BANK: 'postgres://b@db2/erm' });
    expect(c.DB_CLUSTER_URLS).toEqual({ acme: 'postgres://a@db1/erm', 'big-bank': 'postgres://b@db2/erm' });
  });
  it('refuses test drivers in production and live push without credentials', () => {
    expect(() => loadConfig({ ...base, PUSH_PROVIDER: 'live' })).toThrow(/needs FCM_SERVICE_ACCOUNT_JSON/);
    expect(() => loadConfig({ ...base, PUSH_PROVIDER: 'live', APNS_KEY_P8: '-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----' })).toThrow(/APNS_KEY_ID/);
    expect(() => loadConfig({ ...base, FCM_SERVICE_ACCOUNT_JSON: '{"project_id":"p"}' })).toThrow(/Firebase service account/);
    // Terraform's placeholder for an operator-entered key means "not set".
    expect(() => loadConfig({ ...base, PUSH_PROVIDER: 'live', FCM_SERVICE_ACCOUNT_JSON: 'set-me', APNS_KEY_P8: 'set-me' })).toThrow(/needs FCM_SERVICE_ACCOUNT_JSON/);
  });
});
