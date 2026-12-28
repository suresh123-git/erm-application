import { useState } from 'react';
import { App } from '../app/App';
import { devToken } from '../auth/AuthProvider';
import type { AppConfig } from '../auth/config';
import { installPreviewApi, type Persona } from './mock';
import { PreviewBar } from './PreviewBar';

const CONFIG: AppConfig = { authMode: 'dev', oidc: { authority: '', clientId: 'erm-web', scope: 'openid' }, productName: 'Meridian (preview)' };
const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');

function signInAs(p: Persona) {
  installPreviewApi(p);
  devToken.set(`${b64({ alg: 'none' })}.${b64({ sub: p, exp: 4102444800 })}.preview`);
}

/** The preview: switching person swaps the sample data and starts the app afresh at Home. */
export function PreviewRoot() {
  const [persona, setPersona] = useState<Persona>(() => {
    signInAs('riskManager');
    return 'riskManager';
  });
  return (
    <>
      <PreviewBar
        persona={persona}
        onChange={(p) => {
          signInAs(p);
          window.location.hash = '#/';
          setPersona(p);
        }}
      />
      <App key={persona} config={CONFIG} />
    </>
  );
}
