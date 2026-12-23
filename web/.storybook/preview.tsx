import type { Preview } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router';
import '../src/theme/global.css';
import '../src/ui/ui.css';
import '../src/i18n';

/** Every story renders in both themes from the toolbar, so components are reviewed light and dark. */
const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Theme',
      toolbar: { title: 'Theme', items: ['light', 'dark'], dynamicTitle: true },
    },
  },
  initialGlobals: { theme: 'light' },
  decorators: [
    (Story, ctx) => {
      document.documentElement.dataset.theme = ctx.globals.theme as string;
      return (
        <MemoryRouter>
          <div style={{ padding: 32, background: 'var(--bg)', minHeight: '100vh' }}>
            <Story />
          </div>
        </MemoryRouter>
      );
    },
  ],
  parameters: { layout: 'fullscreen' },
};
export default preview;
