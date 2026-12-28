import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type Request, type Response, type NextFunction } from 'express';
import type { AppConfig } from './common/config.js';

/** Paths the API owns; everything else under GET is the web app. */
const API_PATHS = /^\/(v1|health|metrics|docs|scim)(\/|$|-json)/;

/**
 * Content Security Policy for the web app. Nothing is loaded from other sites except the identity
 * provider's token endpoint; evidence previews open in a sandboxed frame from a blob: address.
 */
export function webCsp(config: Pick<AppConfig, 'OIDC_ISSUER'>): string {
  const idp = config.OIDC_ISSUER ? new URL(config.OIDC_ISSUER).origin : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${idp ? ` ${idp}` : ''}`,
    "frame-src blob:",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    `form-action 'self'${idp ? ` ${idp}` : ''}`,
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; ');
}

/** The settings the web app reads at start-up, from this deployment's environment. Holds no secret. */
export function webConfig(config: AppConfig) {
  return {
    authMode: config.AUTH_MODE,
    oidc: { authority: config.OIDC_ISSUER ?? '', clientId: config.WEB_OIDC_CLIENT_ID, scope: config.WEB_OIDC_SCOPE, audience: config.OIDC_AUDIENCE },
    productName: config.WEB_PRODUCT_NAME,
    // The operator console signs in with its own client and audience (ADR-128).
    operator: { authority: config.OPERATOR_OIDC_ISSUER ?? config.OIDC_ISSUER ?? '', clientId: config.WEB_OPERATOR_CLIENT_ID, scope: config.WEB_OIDC_SCOPE, audience: config.OPERATOR_OIDC_AUDIENCE },
  };
}

/**
 * Serves the web build and the API from one origin (ADR-096), so the browser never sends tokens to
 * another site and nothing leaves the region. Hashed assets are cached for a year; the page itself never.
 */
export function serveWeb(app: NestExpressApplication, config: AppConfig) {
  const dir = resolve(config.WEB_DIST_DIR!);
  const indexPath = join(dir, 'index.html');
  if (!existsSync(indexPath)) throw new Error(`WEB_DIST_DIR has no index.html: ${dir}`);
  const index = readFileSync(indexPath);
  const csp = webCsp(config);
  const settings = JSON.stringify(webConfig(config));

  const page = (res: Response) =>
    res
      .status(200)
      .set({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': csp, 'referrer-policy': 'no-referrer', 'permissions-policy': 'camera=(), microphone=(), geolocation=()' })
      .send(index);

  app.use('/config.json', (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.set({ 'content-type': 'application/json', 'cache-control': 'no-cache' }).send(settings);
  });
  app.use(
    express.static(dir, {
      index: false,
      fallthrough: true,
      setHeaders: (res, path) => {
        res.setHeader('content-security-policy', csp);
        res.setHeader('cache-control', /[/\\]assets[/\\]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }),
  );
  app.use((req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || API_PATHS.test(req.path)) return next();
    // A missing hashed asset is a real 404, not the page.
    if (req.path.startsWith('/assets/')) return next();
    if (!req.accepts('html')) return next();
    page(res);
  });
}
