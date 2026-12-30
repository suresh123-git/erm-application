import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { tokenExpiry, useAuth } from '../auth/AuthProvider';
import type { AppConfig } from '../auth/config';
import { Icon, Mark } from '../shell/icons';
import { useTheme, type ThemePreference } from '../theme/theme';
import { Button } from '../ui/Button';
import { TextAreaField } from '../ui/Field';
import { StatusChip } from '../ui/SeverityChip';
import { Loading } from '../ui/States';
import './signin.css';

/**
 * The sign-in screens (ADR-136): one glass panel on the terrain backdrop, used for signing in, finishing sign-in,
 * signing out and every reason the app can't open. Meridian never asks for a password: the button hands over to
 * the organisation's identity provider, and the panel says so.
 */

/** The meridian from the logo, drawn large in hairline. Decorative. */
function Meridian() {
  return (
    <svg className="auth__art" viewBox="0 0 600 600" aria-hidden="true" focusable="false">
      <circle cx="300" cy="300" r="260" />
      <circle cx="300" cy="300" r="200" className="auth__art-faint" />
      <circle cx="300" cy="300" r="140" className="auth__art-faint" />
      <path d="M300 40 V 560" className="auth__art-faint" />
      <path d="M40 300 H 560" className="auth__art-faint" />
      <path d="M42 330 C 160 410, 250 170, 360 250 S 520 300, 556 250" className="auth__art-line" />
    </svg>
  );
}

function ThemeSwitch() {
  const { t } = useTranslation();
  const theme = useTheme();
  const options: ThemePreference[] = ['light', 'dark', 'system'];
  return (
    <div className="seg auth__seg" role="group" aria-label={t('signin.theme')}>
      {options.map((p) => (
        <button key={p} type="button" aria-pressed={theme.preference === p} onClick={() => theme.setPreference(p)}>
          {t(`user.theme${p[0]!.toUpperCase()}${p.slice(1)}`)}
        </button>
      ))}
    </div>
  );
}

export function AuthFrame({ config, children, foot = true }: { config?: AppConfig; children: ReactNode; foot?: boolean }) {
  const { t } = useTranslation();
  const help = config?.workspace?.help;
  return (
    <main id="content" className="auth">
      <div className="auth__side">
        <section className="auth__card">
          <div className="auth__brand">
            <Mark size={28} />
            <span>{config?.productName ?? 'Meridian'}</span>
          </div>
          {children}
          {foot && <p className="auth__help">{help ? t('signin.help', { help }) : t('signin.helpPlain')}</p>}
        </section>
        <div className="auth__below">
          <ThemeSwitch />
          <a href="/operator">{t('signin.operatorLink')}</a>
        </div>
      </div>
      <div className="auth__view">
        <Meridian />
      </div>
    </main>
  );
}

function Notice({ tone = 'info', children }: { tone?: 'info' | 'critical'; children: ReactNode }) {
  return (
    <div className={`auth__notice auth__notice--${tone}`} role={tone === 'critical' ? 'alert' : 'status'}>
      <Icon name="info" size={16} />
      <span>{children}</span>
    </div>
  );
}

export function SignInPage({ config }: { config: AppConfig }) {
  const { t } = useTranslation();
  const auth = useAuth();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string>();
  const params = new URLSearchParams(window.location.search);
  const returnTo = params.get('returnTo') ?? '/';
  const expired = params.get('reason') === 'expired';
  const workspace = config.workspace?.name;
  const provider = config.workspace?.provider;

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
      <AuthFrame config={config} foot={false}>
        <span className="auth__badge">
          <StatusChip tone="warn">{t('signin.devBadge')}</StatusChip>
        </span>
        <h1 className="auth__title">{t('signin.devTitle')}</h1>
        <p className="auth__intro">{t('signin.devIntro')}</p>
        {expired && <Notice>{t('signin.expiredNotice')}</Notice>}
        <form onSubmit={submit} noValidate className="auth__form">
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
          <Button type="submit" variant="primary" className="auth__go">
            {t('signin.devButton')}
          </Button>
        </form>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame config={config}>
      <h1 className="auth__title">{workspace ? t('signin.title', { workspace }) : t('signin.titlePlain')}</h1>
      {config.oidc.authority ? (
        <>
          <p className="auth__intro">{provider ? t('signin.intro', { provider }) : t('signin.introPlain')}</p>
          {expired && <Notice>{t('signin.expiredNotice')}</Notice>}
          <Button variant="primary" className="auth__go" onClick={() => void auth.signIn(returnTo)}>
            <Icon name="signin" size={18} />
            {provider ? t('signin.button', { provider }) : t('signin.buttonPlain')}
          </Button>
          <ul className="auth__facts">
            <li>
              <Icon name="security" size={16} />
              {provider ? t('signin.passwordStays', { provider }) : t('signin.passwordStaysPlain')}
            </li>
            <li>
              <Icon name="data" size={16} />
              {t('signin.residency')}
            </li>
          </ul>
        </>
      ) : (
        <Notice tone="critical">{t('signin.notConfigured')}</Notice>
      )}
    </AuthFrame>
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
    <AuthFrame foot={!!failed}>
      {failed ? (
        <>
          <h1 className="auth__title">{t('signin.failed')}</h1>
          <p className="auth__intro">{t('signin.failedBody')}</p>
          <Button variant="primary" className="auth__go" onClick={() => void auth.signIn('/')}>
            {t('signin.again')}
          </Button>
        </>
      ) : (
        <Loading label={t('signin.completing')} />
      )}
    </AuthFrame>
  );
}

export function SignedOutPage() {
  const { t } = useTranslation();
  return (
    <AuthFrame foot={false}>
      <h1 className="auth__title">{t('signin.signedOut')}</h1>
      <p className="auth__intro">{t('signin.signedOutBody')}</p>
      <a className="btn btn--primary auth__go" href="/signin">
        {t('signin.again')}
      </a>
    </AuthFrame>
  );
}

export const ACCESS_CODES = ['user_not_provisioned', 'user_inactive', 'mfa_required', 'tenant_inactive'] as const;
export type AccessCode = (typeof ACCESS_CODES)[number];

/** Signed in at the identity provider, but the workspace refused: say which reason, and offer the way out. */
export function AccessProblemPage({ code, config }: { code: AccessCode; config?: AppConfig }) {
  const { t } = useTranslation();
  const auth = useAuth();
  const retry = code === 'mfa_required';
  return (
    <AuthFrame config={config}>
      <h1 className="auth__title">{t(`signin.access.${code}.title`)}</h1>
      <p className="auth__intro">{t(`signin.access.${code}.body`)}</p>
      <Button variant="primary" className="auth__go" onClick={() => void (retry ? auth.signIn('/') : auth.signOut())}>
        {retry ? t('signin.access.signInAgain') : t('signin.access.signOut')}
      </Button>
    </AuthFrame>
  );
}
