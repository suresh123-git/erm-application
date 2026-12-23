import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme/global.css';
import './ui/ui.css';
import './i18n';
import { App } from './app/App';
import { loadConfig } from './auth/config';

const config = await loadConfig();
document.title = config.productName;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App config={config} />
  </StrictMode>,
);
