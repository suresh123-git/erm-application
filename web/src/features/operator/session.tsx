import createClient, { type Middleware } from 'openapi-fetch';
import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppConfig } from '../../auth/config';
import { retryingFetch } from '../../api/client';
import { toProblem } from '../../api/problem';
import type { paths } from '../../api/schema';

/**
 * The operator console's own session (ADR-128). It never shares the staff sign-in: operators sign in
 * with the operator client and audience, tokens live in this tab's sessionStorage under their own key,
 * and the console's API client sends only the operator token.
 */
const DEV_KEY = 'erm.operator.dev-token';
let current: string | null = null;
let expired: () => void = () => {};

const conventions: Middleware = {
  async onRequest({ request }) {
    if (current) request.headers.set('Authorization', `Bearer ${current}`);
    request.headers.set('Accept', 'application/json, application/problem+json');
    if (request.method === 'POST' && !request.headers.has('Idempotency-Key')) request.headers.set('Idempotency-Key', crypto.randomUUID());
    return new Request(request, { cache: 'no-store' });
  },
  async onResponse({ response }) {
    if (response.ok) return response;
    const problem = await toProblem(response);
    if (response.status === 401) expired();
    throw problem;
  },
};

/** The console's API client: same contract as the app's, operator token only. */
export const opApi = createClient<paths>({ baseUrl: window.location.origin, fetch: retryingFetch });
opApi.use(conventions);

export interface OperatorSession {
  status: 'loading' | 'signedOut' | 'signedIn';
  mode: 'oidc' | 'dev';
  expired: boolean;
  signIn(): Promise<void>;
  useDevToken(token: string): void;
  signOut(): Promise<void>;
  completeSignIn(): Promise<string>;
}
const Ctx = createContext<OperatorSession | null>(null);
export const useOperatorSession = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error('useOperatorSession outside OperatorSessionProvider');
  return s;
};

const exp = (t: string) => {
  try {
    const p = JSON.parse(atob(t.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return p.exp ? p.exp * 1000 : null;
  } catch {
    return null;
  }
};

export function OperatorSessionProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  const [status, setStatus] = useState<OperatorSession['status']>('loading');
  const [isExpired, setExpired] = useState(false);
  const ref = useRef<string | null>(null);
  const manager = useMemo(() => {
    if (config.authMode !== 'oidc' || !config.operator.authority) return null;
    const origin = window.location.origin;
    return new UserManager({
      authority: config.operator.authority,
      client_id: config.operator.clientId,
      redirect_uri: `${origin}/operator/callback`,
      post_logout_redirect_uri: `${origin}/operator`,
      response_type: 'code',
      scope: config.operator.scope,
      automaticSilentRenew: true,
      userStore: new WebStorageStateStore({ store: window.sessionStorage, prefix: 'erm.operator.' }),
      stateStore: new WebStorageStateStore({ store: window.sessionStorage, prefix: 'erm.operator.state.' }),
      extraQueryParams: config.operator.audience ? { audience: config.operator.audience } : {},
    });
  }, [config]);

  const accept = useCallback((t: string | null) => {
    const e = t ? exp(t) : null;
    if (t && e && e < Date.now()) t = null;
    ref.current = current = t;
    setExpired(false);
    setStatus(t ? 'signedIn' : 'signedOut');
  }, []);

  useEffect(() => {
    expired = () => setExpired(true);
    if (manager) {
      const onUser = (u: User) => accept(u.access_token);
      manager.events.addUserLoaded(onUser);
      manager.events.addAccessTokenExpired(() => setExpired(true));
      manager.getUser().then(
        (u) => accept(u && !u.expired ? u.access_token : null),
        () => accept(null),
      );
      return () => manager.events.removeUserLoaded(onUser);
    }
    let t: string | null = null;
    try {
      t = config.authMode === 'dev' ? sessionStorage.getItem(DEV_KEY) : null;
    } catch {
      t = null;
    }
    accept(t);
    return undefined;
  }, [manager, config.authMode, accept]);

  const value: OperatorSession = {
    status,
    mode: config.authMode,
    expired: isExpired,
    async signIn() {
      if (manager) await manager.signinRedirect();
    },
    useDevToken(token) {
      const t = token.trim();
      try {
        sessionStorage.setItem(DEV_KEY, t);
      } catch {
        // storage refused: the token lives for this page only
      }
      accept(t);
    },
    async signOut() {
      try {
        sessionStorage.removeItem(DEV_KEY);
      } catch {
        // nothing stored
      }
      ref.current = current = null;
      if (manager) {
        await manager.removeUser();
        await manager.signoutRedirect().catch(() => setStatus('signedOut'));
      } else setStatus('signedOut');
    },
    async completeSignIn() {
      if (!manager) return '/operator';
      const user = await manager.signinCallback();
      if (user) accept(user.access_token);
      return '/operator';
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
