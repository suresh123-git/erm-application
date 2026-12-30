/**
 * Runtime configuration, read from /config.json at start-up so one build runs in every environment.
 * It holds only public values: an OIDC public client uses PKCE and has no secret.
 */
export interface AppConfig {
  authMode: 'oidc' | 'dev';
  oidc: { authority: string; clientId: string; scope: string; audience?: string; extraQuery?: Record<string, string> };
  /** The operator console's own sign-in (ADR-128): a separate client and audience. */
  operator: { authority: string; clientId: string; scope: string; audience?: string };
  productName: string;
  /**
   * What the sign-in screen tells people before they leave for the identity provider (ADR-136). All optional and
   * public: the workspace's name, the provider's name as people know it ("Microsoft Entra ID"), and who to ask for help.
   */
  workspace?: { name?: string; provider?: string; help?: string };
}

const DEFAULTS: AppConfig = {
  authMode: 'oidc',
  oidc: { authority: '', clientId: 'erm-web', scope: 'openid profile email' },
  operator: { authority: '', clientId: 'erm-operator-console', scope: 'openid profile email', audience: 'erm-operator' },
  productName: 'Meridian',
};

export async function loadConfig(): Promise<AppConfig> {
  try {
    const res = await fetch('/config.json', { cache: 'no-store' });
    if (!res.ok) return DEFAULTS;
    const c = (await res.json()) as Partial<AppConfig>;
    return { ...DEFAULTS, ...c, oidc: { ...DEFAULTS.oidc, ...c.oidc }, operator: { ...DEFAULTS.operator, ...c.operator } };
  } catch {
    return DEFAULTS;
  }
}
