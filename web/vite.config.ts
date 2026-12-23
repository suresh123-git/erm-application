import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// In development the API is reached through this proxy, so the browser only ever talks to one origin
// (production serves the app and /v1 from the same host behind the load balancer).
const api = process.env.ERM_API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/v1': { target: api, changeOrigin: true } } },
  preview: { port: 4173, proxy: { '/v1': { target: api, changeOrigin: true } } },
  build: { sourcemap: true, target: 'es2023' },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    css: false,
    restoreMocks: true,
  },
});
