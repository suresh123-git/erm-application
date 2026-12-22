import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { CacheProvider, SAML, ValidateInResponseTo } from '@node-saml/node-saml';
import type { Request, Response } from 'express';
import { SignJWT } from 'jose';
import { X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError, badRequest, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { ApiZodBody, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CurrentUser, Public, RequirePermission } from './decorators.js';
import { TenantStateCache } from './tenant-state.js';
import { SESSION_ISSUER } from './token-verifier.js';

const tenantCode = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/);

/** SAML authentication contexts that are multi-factor by definition. */
const MFA_CONTEXTS = new Set(
  [
    'MobileTwoFactorContract',
    'MobileTwoFactorUnregistered',
    'MobileOneFactorContract', // device-bound key
    'TimeSyncToken',
    'Smartcard',
    'SmartcardPKI',
    'SoftwarePKI',
    'X509',
  ].map((c) => `urn:oasis:names:tc:SAML:2.0:ac:classes:${c}`),
);
// Microsoft Entra ID reports MFA in this attribute rather than in the authentication context.
const ENTRA_AMR = 'http://schemas.microsoft.com/claims/authnmethodsreferences';
const ENTRA_MFA = 'http://schemas.microsoft.com/claims/multipleauthn';

export const samlConnectionInput = z.object({
  idpEntityId: z.string().trim().min(3).max(500),
  ssoUrl: z.string().url().startsWith('https://').max(1000),
  idpCerts: z.array(z.string().max(10_000)).min(1).max(3),
  subjectAttribute: z.string().max(300).nullable().default(null),
});

export const securityInput = z.object({
  requireMfa: z.boolean().optional(),
  mfaAcrValues: z.array(z.string().min(1).max(200)).max(10).optional(),
  kmsKeyArn: z.string().regex(/^arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:(key|alias)\/[A-Za-z0-9/_-]+$/).nullable().optional(),
});

/** Does a verified token show a second factor? OIDC `amr` (RFC 8176) or an accepted `acr`. */
export function tokenHasMfa(claims: Record<string, unknown>, acrValues: string[]): boolean {
  const amr = Array.isArray(claims.amr) ? (claims.amr as unknown[]).map(String) : [];
  if (amr.some((m) => ['mfa', 'otp', 'hwk', 'swk', 'fido', 'sms', 'face', 'fpt', 'iris', 'sc', 'tel'].includes(m))) return true;
  return typeof claims.acr === 'string' && acrValues.includes(claims.acr);
}

const pem = (c: string) => {
  const body = c.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
  return `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----`;
};

/** SAML request IDs and seen assertion IDs, kept in the database so every server shares them. */
class DbCache implements CacheProvider {
  constructor(
    private readonly db: Db,
    private readonly tenantId: string,
  ) {}
  async saveAsync(key: string, value: string) {
    await this.db.txAs(this.tenantId, null, (q) => q.query('INSERT INTO saml_request (tenant_id, id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [this.tenantId, key]));
    return { value, createdAt: Date.now() };
  }
  /** Returns when the request was issued (node-saml checks its age), or null. */
  async getAsync(key: string) {
    const r = await this.db.txAs(this.tenantId, null, (q) => q.one<{ createdAt: Date }>("SELECT created_at FROM saml_request WHERE id = $1 AND created_at > now() - interval '10 minutes'", [key]));
    return r ? r.createdAt.toISOString() : null;
  }
  async removeAsync(key: string | null) {
    if (!key) return null;
    await this.db.txAs(this.tenantId, null, (q) => q.query('DELETE FROM saml_request WHERE id = $1', [key]));
    return key;
  }
  async consumeAsync(key: string) {
    const r = await this.db.txAs(this.tenantId, null, (q) => q.one<{ createdAt: Date }>("DELETE FROM saml_request WHERE id = $1 AND created_at > now() - interval '10 minutes' RETURNING created_at", [key]));
    return r ? r.createdAt.toISOString() : null;
  }
  async saveIfAbsentAsync(key: string, _value: string, expiresAtMs: number) {
    const r = await this.db.txAs(this.tenantId, null, (q) =>
      q.one('INSERT INTO saml_assertion_seen (tenant_id, assertion_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1', [this.tenantId, key, new Date(expiresAtMs)]),
    );
    return !!r;
  }
}

interface Connection { id: string; idpEntityId: string; ssoUrl: string; idpCerts: string[]; subjectAttribute: string | null }

/**
 * SAML 2.0 sign-in (IAM-01) for identity providers that don't offer OIDC. The browser signs in at
 * the IdP; the API checks the signed assertion, then issues its own short session token, which the
 * rest of the API accepts like an OIDC token.
 */
@Injectable()
export class SamlService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly tenants: TenantStateCache,
  ) {}

  private base(req: Request, code: string) {
    const origin = this.cfg.PUBLIC_API_URL ?? `${req.protocol}://${req.get('host')}`;
    return `${origin.replace(/\/$/, '')}/v1/auth/saml/${code}`;
  }

  private async tenant(code: string): Promise<{ tenantId: string; conn: Connection; acr: string[] }> {
    const tenantId = (await this.db.global((q) => q.one<{ id: string | null }>('SELECT app_tenant_by_code($1) AS id', [code])))?.id;
    if (!tenantId) throw notFound('SAML connection');
    return this.db.txAs(tenantId, null, async (q) => {
      const conn = await q.one<Connection>('SELECT id, idp_entity_id, sso_url, idp_certs, subject_attribute FROM saml_connection WHERE active');
      if (!conn) throw notFound('SAML connection');
      const t = (await q.one<{ mfaAcrValues: string[] }>('SELECT mfa_acr_values FROM tenant WHERE id = $1', [tenantId]))!;
      return { tenantId, conn, acr: t.mfaAcrValues };
    });
  }

  private saml(req: Request, code: string, tenantId: string, conn: Connection) {
    const base = this.base(req, code);
    return new SAML({
      issuer: base,
      callbackUrl: `${base}/acs`,
      entryPoint: conn.ssoUrl,
      idpIssuer: conn.idpEntityId,
      idpCert: conn.idpCerts.map(pem),
      audience: base,
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: false,
      validateInResponseTo: ValidateInResponseTo.always,
      requestIdExpirationPeriodMs: 10 * 60_000,
      rejectReplayedAssertions: true,
      cacheProvider: new DbCache(this.db, tenantId),
      acceptedClockSkewMs: 60_000,
      maxAssertionAgeMs: 10 * 60_000,
      disableRequestedAuthnContext: true,
      identifierFormat: null,
      signatureAlgorithm: 'sha256',
    });
  }

  /** Only addresses of our own web app may receive a session token. */
  private safeReturn(url: string | undefined): string | null {
    if (!url) return null;
    const allowed = [this.cfg.APP_BASE_URL, ...(this.cfg.CORS_ORIGINS ? this.cfg.CORS_ORIGINS.split(',') : [])].filter(Boolean).map((u) => new URL(u!.trim()).origin);
    try {
      const u = new URL(url);
      return allowed.includes(u.origin) ? u.toString() : null;
    } catch {
      return null;
    }
  }

  async loginUrl(req: Request, code: string, returnTo?: string) {
    const { tenantId, conn } = await this.tenant(code);
    const relay = this.safeReturn(returnTo) ?? '';
    return this.saml(req, code, tenantId, conn).getAuthorizeUrlAsync(relay, req.get('host'), {});
  }

  async metadata(req: Request, code: string) {
    const { tenantId, conn } = await this.tenant(code);
    return this.saml(req, code, tenantId, conn).generateServiceProviderMetadata(null, null);
  }

  /** Validates the IdP's POST and returns a session token, or a reason it was refused. */
  async acs(req: Request, code: string, body: Record<string, string>) {
    const { tenantId, conn, acr } = await this.tenant(code);
    let profile;
    try {
      ({ profile } = await this.saml(req, code, tenantId, conn).validatePostResponseAsync({ SAMLResponse: String(body.SAMLResponse ?? '') }));
    } catch (err) {
      await this.db.txAs(tenantId, null, (q) => this.events.record(q, 'auth.saml_rejected', { reason: (err as Error).message.slice(0, 200) }));
      throw new ApiError(401, 'saml_rejected', 'The SAML response was not accepted');
    }
    if (!profile) throw new ApiError(401, 'saml_rejected', 'The SAML response carried no assertion');
    const attr = conn.subjectAttribute ? profile[conn.subjectAttribute] : undefined;
    const subject = String((Array.isArray(attr) ? attr[0] : attr) ?? profile.nameID ?? '').trim();
    if (!subject) throw new ApiError(401, 'saml_rejected', 'The assertion has no subject');
    const xml = profile.getAssertionXml?.() ?? '';
    const context = /<(?:\w+:)?AuthnContextClassRef>\s*([^<\s]+)\s*</.exec(xml)?.[1] ?? '';
    const methods = [profile[ENTRA_AMR]].flat().map(String);
    const mfa = MFA_CONTEXTS.has(context) || acr.some((a) => a === context) || methods.some((m) => m === ENTRA_MFA);
    const user = await this.db.txAs(tenantId, null, (q) => q.one<{ id: string; status: string }>('SELECT id, status FROM app_user WHERE idp_subject = $1', [subject]));
    if (!user || user.status !== 'active') {
      await this.db.txAs(tenantId, null, (q) => this.events.record(q, 'auth.saml_rejected', { reason: user ? 'inactive user' : 'no provisioned user' }));
      throw new ApiError(403, 'forbidden', 'No active user is provisioned for this identity');
    }
    if (!this.cfg.SESSION_SIGNING_SECRET) throw new ApiError(503, 'saml_unavailable', 'SAML sign-in is not configured on this server (SESSION_SIGNING_SECRET)');
    const token = await new SignJWT({ tid: tenantId, amr: mfa ? ['mfa'] : ['pwd'], ...(context ? { acr: context } : {}) })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(SESSION_ISSUER)
      .setAudience(this.cfg.OIDC_AUDIENCE)
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime(`${this.cfg.SESSION_TTL_MINUTES}m`)
      .setJti(newId())
      .sign(new TextEncoder().encode(this.cfg.SESSION_SIGNING_SECRET));
    return { token, expiresIn: this.cfg.SESSION_TTL_MINUTES * 60, mfa, returnTo: this.safeReturn(body.RelayState) };
  }

  // ---------- administration ----------

  get(q: Tx) {
    return q.one('SELECT id, idp_entity_id, sso_url, subject_attribute, active, created_at, updated_at, version, cardinality(idp_certs) AS cert_count FROM saml_connection WHERE active');
  }

  async put(q: Tx, actor: string, input: z.infer<typeof samlConnectionInput>) {
    const certs = input.idpCerts.map((c) => {
      try {
        const x = new X509Certificate(pem(c));
        if (new Date(x.validTo) < new Date()) throw new Error('expired');
        return pem(c);
      } catch (e) {
        throw badRequest('invalid_certificate', `An IdP certificate is not a valid, current X.509 certificate (${(e as Error).message})`);
      }
    });
    const cur = await q.one<{ id: string }>('SELECT id FROM saml_connection WHERE active');
    if (cur) await q.query('UPDATE saml_connection SET active = false, updated_at = now() WHERE id = $1', [cur.id]);
    const id = newId();
    await q.query('INSERT INTO saml_connection (tenant_id, id, idp_entity_id, sso_url, idp_certs, subject_attribute, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, input.idpEntityId, input.ssoUrl, certs, input.subjectAttribute, actor,
    ]);
    await this.audit.record(q, { objectType: 'SAML_CONNECTION', objectId: id, action: 'create', after: { idpEntityId: input.idpEntityId, ssoUrl: input.ssoUrl, certCount: certs.length, replaces: cur?.id ?? null } });
    await this.events.record(q, 'tenant.security_changed', { saml: 'configured' });
    return this.get(q);
  }

  async remove(q: Tx) {
    const cur = await q.one<{ id: string }>('SELECT id FROM saml_connection WHERE active');
    if (!cur) throw notFound('SAML connection');
    await q.query('UPDATE saml_connection SET active = false, updated_at = now() WHERE id = $1', [cur.id]);
    await this.audit.record(q, { objectType: 'SAML_CONNECTION', objectId: cur.id, action: 'update', before: { active: true }, after: { active: false } });
    await this.events.record(q, 'tenant.security_changed', { saml: 'removed' });
  }

  security(q: Tx) {
    return q.one('SELECT require_mfa, mfa_acr_values, kms_key_arn FROM tenant WHERE id = $1', [q.tenantId]);
  }

  async setSecurity(q: Tx, actor: string, claims: Record<string, unknown>, input: z.infer<typeof securityInput>) {
    const before = (await q.one<{ requireMfa: boolean; mfaAcrValues: string[]; kmsKeyArn: string | null }>('SELECT require_mfa, mfa_acr_values, kms_key_arn FROM tenant WHERE id = $1', [q.tenantId]))!;
    const next = { requireMfa: input.requireMfa ?? before.requireMfa, mfaAcrValues: input.mfaAcrValues ?? before.mfaAcrValues, kmsKeyArn: input.kmsKeyArn === undefined ? before.kmsKeyArn : input.kmsKeyArn };
    // Never let an administrator lock everyone out: turning MFA on needs a session that already passes it.
    if (next.requireMfa && !before.requireMfa && !tokenHasMfa(claims, next.mfaAcrValues)) {
      throw new ApiError(409, 'mfa_not_proven', 'Sign in with multi-factor authentication before requiring it for everyone');
    }
    await q.query('UPDATE tenant SET require_mfa = $2, mfa_acr_values = $3, kms_key_arn = $4 WHERE id = $1', [q.tenantId, next.requireMfa, next.mfaAcrValues, next.kmsKeyArn]);
    await this.audit.record(q, { objectType: 'TENANT', objectId: q.tenantId!, action: 'update', before, after: next });
    await this.events.record(q, 'tenant.security_changed', { ...next, actor });
    this.tenants.forget(q.tenantId!);
    return this.security(q);
  }
}

@ApiTags('Sign-in')
@Controller('auth/saml/:tenant')
export class SamlController {
  constructor(private readonly saml: SamlService) {}

  @Public()
  @Get('metadata')
  async metadata(@Req() req: Request, @Param('tenant', new ZodPipe(tenantCode)) code: string, @Res() res: Response) {
    res.type('application/samlmetadata+xml').send(await this.saml.metadata(req, code));
  }

  @Public()
  @Get('login')
  async login(@Req() req: Request, @Param('tenant', new ZodPipe(tenantCode)) code: string, @Query('returnTo') returnTo: string | undefined, @Res() res: Response) {
    res.redirect(302, await this.saml.loginUrl(req, code, typeof returnTo === 'string' ? returnTo : undefined));
  }

  /** The IdP posts here. With a known returnTo, the browser is sent back to the web app with the token in the fragment. */
  @Public()
  @Post('acs')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async acs(@Req() req: Request, @Param('tenant', new ZodPipe(tenantCode)) code: string, @Body() body: Record<string, string>, @Res() res: Response) {
    const out = await this.saml.acs(req, code, body ?? {});
    res.setHeader('Cache-Control', 'no-store');
    if (out.returnTo) return res.redirect(303, `${out.returnTo}#token=${encodeURIComponent(out.token)}&expires_in=${out.expiresIn}`);
    return res.json({ token: out.token, expiresIn: out.expiresIn, mfa: out.mfa });
  }
}

@ApiTags('Tenant')
@ApiBearerAuth()
@Controller('tenant')
export class TenantSecurityController {
  constructor(
    private readonly db: Db,
    private readonly saml: SamlService,
  ) {}

  @Get('saml')
  @RequirePermission('TENANT', 'SECURITY', 'tenant')
  get() {
    return this.db.tx((q) => this.saml.get(q));
  }

  @Put('saml')
  @ApiZodBody(samlConnectionInput)
  @RequirePermission('TENANT', 'SECURITY', 'tenant')
  put(@CurrentUser() actor: string, @Body(new ZodPipe(samlConnectionInput)) body: z.infer<typeof samlConnectionInput>) {
    return this.db.tx((q) => this.saml.put(q, actor, body));
  }

  @Delete('saml')
  @RequirePermission('TENANT', 'SECURITY', 'tenant')
  async remove() {
    await this.db.tx((q) => this.saml.remove(q));
    return { removed: true };
  }

  @Get('security')
  @RequirePermission('TENANT', 'SECURITY', 'tenant')
  security() {
    return this.db.tx((q) => this.saml.security(q));
  }

  @Put('security')
  @ApiZodBody(securityInput)
  @RequirePermission('TENANT', 'SECURITY', 'tenant')
  setSecurity(@CurrentUser() actor: string, @Req() req: Request & { tokenClaims?: Record<string, unknown> }, @Body(new ZodPipe(securityInput)) body: z.infer<typeof securityInput>) {
    return this.db.tx((q) => this.saml.setSecurity(q, actor, req.tokenClaims ?? {}, body));
  }
}
