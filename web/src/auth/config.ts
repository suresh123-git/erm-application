/**
 * Runtime configuration, read from /config.json at start-up so one build runs in every environment.
 * It holds only public values: an OIDC public client uses PKCE and has no secret.
 */
export interface AppConfig {
  authMode: 'oidc' | 'dev';
  oidc: { authority: string; clientId: string; scope: string; audience?: string; extraQuery?: Record<string, string> };
  productName: string;
}

const DEFAULTS: AppConfig = {
  authMode: 'oidc',
  oidc: { authority: '', clientId: 'erm-web', scope: 'openid profile email' },
  productName: 'Meridian',
};

export async function loadConfig(): Promise<AppConfig> {
  try {
    const res = await fetch('/config.json', { cache: 'no-store' });
    if (!res.ok) return DEFAULTS;
    const c = (await res.json()) as Partial<AppConfig>;
    return { ...DEFAULTS, ...c, oidc: { ...DEFAULTS.oidc, ...c.oidc } };
  } catch {
    return DEFAULTS;
  }
}
