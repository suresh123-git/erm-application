import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { AuthProvider } from '../auth/AuthProvider';
import { SignInPage } from '../pages/SignIn';
import { ThemeProvider } from '../theme/theme';
import { App } from '../app/App';
import { devToken } from '../auth/AuthProvider';
import type { AppConfig } from '../auth/config';
import { installPreviewApi, type Persona } from './mock';
import { PreviewBar } from './PreviewBar';

const CONFIG: AppConfig = { authMode: 'dev', oidc: { authority: '', clientId: 'erm-web', scope: 'openid' }, operator: { authority: '', clientId: 'erm-operator-console', scope: 'openid' }, productName: 'Meridian (preview)' };
// The sign-in screen as a customer would see it; the preview has no identity provider, so its button signs in as the risk manager.
const SIGNIN_CONFIG: AppConfig = {
  ...CONFIG,
  authMode: 'oidc',
  oidc: { authority: 'https://login.example.com', clientId: 'erm-web', scope: 'openid' },
  productName: 'Meridian',
  workspace: { name: 'Sandbox f10d', provider: 'Microsoft Entra ID', help: 'your IT service desk' },
};
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');

const OPERATOR_KEY = 'erm.operator.dev-token';
function signInAs(p: Persona) {
  installPreviewApi(p);
  const token = `${b64({ alg: 'none' })}.${b64({ sub: p, exp: 4102444800 })}.preview`;
  // The operator console has its own session, never the staff one (ADR-128).
  try {
    if (p === 'operator') sessionStorage.setItem(OPERATOR_KEY, token);
    else sessionStorage.removeItem(OPERATOR_KEY);
  } catch {
    // storage refused: the preview still opens
  }
  devToken.set(p === 'operator' ? null : token);
}
const homeOf = (p: Persona) => (p === 'operator' ? '#/operator' : '#/');

/** The preview: switching person swaps the sample data and starts the app afresh at Home. */
export function PreviewRoot() {
  const [persona, setPersona] = useState<Persona | 'signin'>(() => {
    signInAs('riskManager');
    return 'riskManager';
  });
  return (
    <>
      <PreviewBar
        persona={persona}
        onChange={(p) => {
          if (p !== 'signin') {
            signInAs(p);
            window.location.hash = homeOf(p);
          }
          setPersona(p);
        }}
      />
      {persona === 'signin' ? (
        <div
          onClickCapture={(e) => {
            if (!(e.target as HTMLElement).closest('.auth__go')) return;
            e.preventDefault();
            e.stopPropagation();
            signInAs('riskManager');
            window.location.hash = '#/';
            setPersona('riskManager');
          }}
        >
          <ThemeProvider>
            <AuthProvider config={SIGNIN_CONFIG}>
              <MemoryRouter initialEntries={['/signin']}>
                <SignInPage config={SIGNIN_CONFIG} />
              </MemoryRouter>
            </AuthProvider>
          </ThemeProvider>
        </div>
      ) : (
        <App key={persona} config={CONFIG} />
      )}
    </>
  );
}
