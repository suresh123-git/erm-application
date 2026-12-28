import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme/global.css';
import './ui/ui.css';
import './i18n';
import { App } from './app/App';
import { loadConfig } from './auth/config';

const root = createRoot(document.getElementById('root')!);

if (import.meta.env.MODE === 'demo') {
  // Preview build only: the real app on sandbox sample data, kept in the browser.
  const { PreviewRoot } = await import('./demo/PreviewRoot');
  document.title = 'Meridian (preview)';
  root.render(
    <StrictMode>
      <PreviewRoot />
    </StrictMode>,
  );
} else {
  const config = await loadConfig();
  document.title = config.productName;
  root.render(
    <StrictMode>
      <App config={config} />
    </StrictMode>,
  );
}
