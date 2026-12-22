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

  it('treats blank lines from .env as unset', () => {
    const c = loadConfig({ ...base, AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://idp.example.com', METRICS_TOKEN: '', APP_BASE_URL: '' });
    expect(c.METRICS_TOKEN).toBeUndefined();
    expect(c.APP_BASE_URL).toBeUndefined();
  });

  it('refuses placeholder secrets outside tests', () => {
    const oidc = { AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://idp.example.com' };
    expect(() => loadConfig({ ...base, ...oidc, PLATFORM_API_KEY: 'dev-platform-key-change-me-at-least-32-chars' })).toThrow(/PLATFORM_API_KEY/);
    expect(() => loadConfig({ ...base, ...oidc, DATABASE_URL: 'postgres://erm_app:change-me-app@localhost/erm' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, ...oidc, NODE_ENV: 'test', PLATFORM_API_KEY: 'x-change-me-'.repeat(4) })).not.toThrow();
  });
});
