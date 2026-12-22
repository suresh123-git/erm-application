import { Inject, Injectable } from '@nestjs/common';
import { createRemoteJWKSet, decodeJwt, jwtVerify, JWTPayload } from 'jose';
import { APP_CONFIG, AppConfig } from '../common/config.js';

export interface VerifiedToken {
  subject: string;
  tenantId: string;
  claims: JWTPayload;
}

export const DEV_ISSUER = 'erm-dev';
export const SESSION_ISSUER = 'erm-session';

/** Verifies bearer tokens: OIDC (JWKS from discovery) in shared environments, HS256 for local development only. */
@Injectable()
export class TokenVerifier {
  private jwks?: ReturnType<typeof createRemoteJWKSet>;

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  async verify(token: string): Promise<VerifiedToken> {
    // Sessions the API issued itself after a SAML sign-in (IAM-01).
    const unverifiedIssuer = (() => {
      try {
        return decodeJwt(token).iss;
      } catch {
        return undefined;
      }
    })();
    const { payload } =
      unverifiedIssuer === SESSION_ISSUER && this.cfg.SESSION_SIGNING_SECRET
        ? await jwtVerify(token, new TextEncoder().encode(this.cfg.SESSION_SIGNING_SECRET), {
            issuer: SESSION_ISSUER,
            audience: this.cfg.OIDC_AUDIENCE,
            algorithms: ['HS256'],
          })
        : this.cfg.AUTH_MODE === 'dev'
        ? await jwtVerify(token, new TextEncoder().encode(this.cfg.AUTH_DEV_SECRET), {
            issuer: DEV_ISSUER,
            audience: this.cfg.OIDC_AUDIENCE,
            algorithms: ['HS256'],
          })
        : await jwtVerify(token, await this.keySet(), {
            issuer: this.cfg.OIDC_ISSUER,
            audience: this.cfg.OIDC_AUDIENCE,
            algorithms: ['RS256', 'PS256', 'ES256'],
          });
    const tenantId = payload[this.cfg.TENANT_CLAIM];
    if (!payload.sub || typeof tenantId !== 'string') throw new Error('token lacks subject or tenant claim');
    return { subject: payload.sub, tenantId, claims: payload };
  }

  private async keySet() {
    if (!this.jwks) {
      let uri = this.cfg.OIDC_JWKS_URI;
      if (!uri) {
        const res = await fetch(new URL('.well-known/openid-configuration', this.cfg.OIDC_ISSUER!.replace(/\/?$/, '/')));
        if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
        uri = ((await res.json()) as { jwks_uri: string }).jwks_uri;
      }
      this.jwks = createRemoteJWKSet(new URL(uri));
    }
    return this.jwks;
  }
}
