import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = { DATABASE_URL: 'postgres://u@localhost/db', PLATFORM_API_KEY: 'k'.repeat(32) };

describe('loadConfig', () => {
  it('refuses dev authentication in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', AUTH_MODE: 'dev', AUTH_DEV_SECRET: 's'.repeat(32) })).toThrow(
      /not allowed in production/,
    );
  });

  it('requires an issuer for OIDC and a long platform key', () => {
    expect(() => loadConfig({ ...base, AUTH_MODE: 'oidc' })).toThrow(/OIDC_ISSUER/);
    expect(() => loadConfig({ ...base, PLATFORM_API_KEY: 'short', AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://idp' })).toThrow(/PLATFORM_API_KEY/);
  });

  it('applies defaults', () => {
    const c = loadConfig({ ...base, AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://idp.example.com' });
    expect(c.PORT).toBe(3000);
    expect(c.TENANT_CLAIM).toBe('tid');
  });
});
