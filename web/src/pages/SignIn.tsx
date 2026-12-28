import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { tokenExpiry, useAuth } from '../auth/AuthProvider';
import { Mark } from '../shell/icons';
import { Button } from '../ui/Button';
import { TextAreaField } from '../ui/Field';
import { ErrorState, Loading } from '../ui/States';
import type { AppConfig } from '../auth/config';

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main id="content" style={{ minHeight: '100%', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div style={{ width: 'min(460px, 100%)', display: 'grid', gap: 20 }}>
        <Mark size={40} />
        {children}
      </div>
    </main>
  );
}

export function SignInPage({ config }: { config: AppConfig }) {
  const { t } = useTranslation();
  const auth = useAuth();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string>();
  const returnTo = new URLSearchParams(window.location.search).get('returnTo') ?? '/';

  if (auth.status === 'signedIn') return <Navigate to={returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/'} replace />;

  if (auth.mode === 'dev') {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      const v = token.trim();
      if (!/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(v)) return setError(t('signin.devInvalid'));
      const exp = tokenExpiry(v);
      if (exp && exp < Date.now()) return setError(t('signin.devExpired'));
      auth.useDevToken(v);
    };
    return (
      <Frame>
        <h1>{t('signin.devTitle')}</h1>
        <p style={{ color: 'var(--text-2)' }}>{t('signin.devIntro')}</p>
        <form onSubmit={submit} noValidate style={{ display: 'grid', gap: 16 }}>
          <TextAreaField
            label={t('signin.devToken')}
            hint={t('signin.devTokenHint')}
            required
            spellCheck={false}
            autoComplete="off"
            value={token}
            error={error}
            onChange={(e) => {
              setToken(e.target.value);
              setError(undefined);
            }}
          />
          <div>
            <Button type="submit" variant="primary">
              {t('signin.devButton')}
            </Button>
          </div>
        </form>
      </Frame>
    );
  }

  return (
    <Frame>
      <h1>{t('signin.title', { product: config.productName })}</h1>
      {config.oidc.authority ? (
        <>
          <p style={{ color: 'var(--text-2)' }}>{t('signin.intro')}</p>
          <div>
            <Button variant="primary" onClick={() => void auth.signIn(returnTo)}>
              {t('signin.button')}
            </Button>
          </div>
        </>
      ) : (
        <p role="alert">{t('signin.notConfigured')}</p>
      )}
    </Frame>
  );
}

export function AuthCallbackPage() {
  const { t } = useTranslation();
  const auth = useAuth();
  const navigate = useNavigate();
  const [failed, setFailed] = useState<unknown>();
  useEffect(() => {
    auth.completeSignIn().then((to) => navigate(to, { replace: true }), setFailed);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Frame>
      {failed ? (
        <>
          <ErrorState title={t('signin.failed')} error={new Error(t('signin.failedBody'))} />
          <div>
            <Button variant="primary" onClick={() => void auth.signIn('/')}>
              {t('signin.again')}
            </Button>
          </div>
        </>
      ) : (
        <Loading label={t('signin.completing')} />
      )}
    </Frame>
  );
}

export function SignedOutPage() {
  const { t } = useTranslation();
  return (
    <Frame>
      <h1>{t('signin.signedOut')}</h1>
      <p style={{ color: 'var(--text-2)' }}>{t('signin.signedOutBody')}</p>
      <div>
        <a className="btn btn--primary" href="/signin">
          {t('signin.again')}
        </a>
      </div>
    </Frame>
  );
}
