import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { configureAuth } from '../api/client';
import type { AppConfig } from './config';

/**
 * Sign-in (UFN-04).
 * - oidc: authorization code with PKCE against the tenant's identity provider; tokens live in sessionStorage
 *   (cleared with the tab), renewed silently before they expire; sign-out ends the IdP session too.
 * - dev: local development only (the API refuses AUTH_MODE=dev in production). Paste a token from `npm run token:dev`.
 */
export type AuthStatus = 'loading' | 'signedOut' | 'signedIn';

export interface Auth {
  status: AuthStatus;
  mode: AppConfig['authMode'];
  /** Starts sign-in; returns to `returnTo` afterwards. */
  signIn(returnTo?: string): Promise<void>;
  /** dev mode: use a pasted token. */
  useDevToken(token: string): void;
  signOut(): Promise<void>;
  /** Finishes the OIDC redirect on /auth/callback; resolves to the page to return to. */
  completeSignIn(): Promise<string>;
  expired: boolean;
}

const DEV_KEY = 'erm.devToken';
// Storage can be blocked (private modes, sandboxed frames); keep the token in memory too.
let memoryToken: string | null = null;
export const devToken = {
  get: () => {
    try {
      return sessionStorage.getItem(DEV_KEY);
    } catch {
      return memoryToken;
    }
  },
  set: (t: string | null) => {
    memoryToken = t;
    try {
      if (t) sessionStorage.setItem(DEV_KEY, t);
      else sessionStorage.removeItem(DEV_KEY);
    } catch {
      /* memory only */
    }
  },
};
const Ctx = createContext<Auth | null>(null);

export function useAuth(): Auth {
  const a = useContext(Ctx);
  if (!a) throw new Error('useAuth outside AuthProvider');
  return a;
}

/** Reads the exp claim without verifying; the API verifies. Used only to know when to ask again. */
export function tokenExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return payload.exp ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [expired, setExpired] = useState(false);
  const tokenRef = useRef<string | null>(null);

  const manager = useMemo(() => {
    if (config.authMode !== 'oidc' || !config.oidc.authority) return null;
    const origin = window.location.origin;
    return new UserManager({
      authority: config.oidc.authority,
      client_id: config.oidc.clientId,
      redirect_uri: `${origin}/auth/callback`,
      post_logout_redirect_uri: `${origin}/signed-out`,
      response_type: 'code',
      scope: config.oidc.scope,
      automaticSilentRenew: true,
      userStore: new WebStorageStateStore({ store: window.sessionStorage }),
      extraQueryParams: { ...(config.oidc.audience ? { audience: config.oidc.audience } : {}), ...config.oidc.extraQuery },
    });
  }, [config]);

  const accept = useCallback((token: string | null) => {
    const exp = token ? tokenExpiry(token) : null;
    if (token && exp && exp < Date.now()) token = null;
    tokenRef.current = token;
    setExpired(false);
    setStatus(token ? 'signedIn' : 'signedOut');
  }, []);

  useEffect(() => {
    if (manager) {
      const onUser = (u: User) => accept(u.access_token);
      manager.events.addUserLoaded(onUser);
      manager.events.addAccessTokenExpired(() => setExpired(true));
      manager.events.addSilentRenewError(() => setExpired(true));
      manager.getUser().then((u) => accept(u && !u.expired ? u.access_token : null), () => accept(null));
      return () => manager.events.removeUserLoaded(onUser);
    }
    accept(config.authMode === 'dev' ? devToken.get() : null);
    return undefined;
  }, [manager, config.authMode, accept]);

  useEffect(() => {
    configureAuth(
      async () => tokenRef.current,
      () => setExpired(true),
    );
  }, []);

  const value: Auth = {
    status,
    mode: config.authMode,
    expired,
    async signIn(returnTo = window.location.pathname + window.location.search) {
      if (!manager) return;
      await manager.signinRedirect({ state: { returnTo } });
    },
    useDevToken(token) {
      const t = token.trim();
      devToken.set(t);
      accept(t);
    },
    async signOut() {
      devToken.set(null);
      tokenRef.current = null;
      if (manager) {
        await manager.removeUser();
        await manager.signoutRedirect().catch(() => setStatus('signedOut'));
      } else setStatus('signedOut');
    },
    async completeSignIn() {
      if (!manager) return '/';
      const user = await manager.signinCallback();
      if (user) accept(user.access_token);
      const returnTo = (user?.state as { returnTo?: string } | undefined)?.returnTo;
      // Only same-site paths, never a full URL from the state parameter.
      return returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
    },
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
