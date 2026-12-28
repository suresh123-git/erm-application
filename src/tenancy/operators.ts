import { createHash } from 'node:crypto';
import { CallHandler, ExecutionContext, HttpStatus, Inject, Injectable, Logger, NestInterceptor, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTPayload } from 'jose';
import { mergeMap, Observable } from 'rxjs';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { Context } from '../common/context.js';
import { ApiError } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Db } from '../database/db.service.js';
import { tokenHasMfa } from '../iam/saml.js';
import { DEV_ISSUER } from '../iam/token-verifier.js';

/** What an operator may do (ADR-128). Each role includes the ones before it. */
export const OPERATOR_ROLES = ['viewer', 'operator', 'admin'] as const;
export type OperatorRole = (typeof OPERATOR_ROLES)[number];
export const roleAtLeast = (have: OperatorRole, need: OperatorRole) => OPERATOR_ROLES.indexOf(have) >= OPERATOR_ROLES.indexOf(need);

/** Who is calling a platform route: a signed-in operator, or automation using the shared key. */
export type PlatformActor = { kind: 'operator'; id: string; name: string; email: string; role: OperatorRole } | { kind: 'platform_key'; name: 'Platform key'; role: 'admin' };
export type PlatformRequest = Request & { platformActor?: PlatformActor };

export const OPERATOR_ROLE_KEY = 'operator:role';
/** The least role a platform route needs. Without it: viewer for reads, admin for changes. */
export const NeedsOperator = (role: OperatorRole) => SetMetadata(OPERATOR_ROLE_KEY, role);

const SECRET_FIELD = /key|secret|token|password|invite/i;
/** Request details kept in the audit trail, with anything secret-looking replaced. */
function redact(v: unknown, depth = 0): unknown {
  if (depth > 4) return '…';
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_FIELD.test(k) ? '[removed]' : redact(x, depth + 1)]));
  return typeof v === 'string' && v.length > 500 ? `${v.slice(0, 500)}…` : v;
}

const GENESIS = '0'.repeat(64);
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(v ?? null);

export const operatorInput = z.object({
  subject: z.string().trim().min(1).max(255),
  email: z.string().trim().email().max(320),
  name: z.string().trim().min(1).max(200),
  role: z.enum(OPERATOR_ROLES),
});
export const operatorUpdate = z
  .object({ role: z.enum(OPERATOR_ROLES).optional(), status: z.enum(['active', 'disabled']).optional(), name: z.string().trim().min(1).max(200).optional() })
  .refine((v) => Object.keys(v).length > 0, 'Give at least one change');

/** Verifies operator tokens: their own audience, so a tenant user's token is never an operator's. */
@Injectable()
export class OperatorTokenVerifier {
  private jwks?: ReturnType<typeof createRemoteJWKSet>;
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  async verify(token: string): Promise<JWTPayload & { sub: string }> {
    const audience = this.cfg.OPERATOR_OIDC_AUDIENCE;
    const { payload } =
      this.cfg.AUTH_MODE === 'dev'
        ? await jwtVerify(token, new TextEncoder().encode(this.cfg.AUTH_DEV_SECRET), { issuer: DEV_ISSUER, audience, algorithms: ['HS256'] })
        : await jwtVerify(token, await this.keySet(), { issuer: this.issuer(), audience, algorithms: ['RS256', 'PS256', 'ES256'] });
    if (!payload.sub) throw new Error('token lacks a subject');
    return payload as JWTPayload & { sub: string };
  }

  private issuer() {
    const i = this.cfg.OPERATOR_OIDC_ISSUER ?? this.cfg.OIDC_ISSUER;
    if (!i) throw new Error('no operator identity provider configured');
    return i;
  }

  private async keySet() {
    if (!this.jwks) {
      let uri = this.cfg.OPERATOR_OIDC_JWKS_URI ?? (this.cfg.OPERATOR_OIDC_ISSUER ? undefined : this.cfg.OIDC_JWKS_URI);
      if (!uri) {
        const res = await fetch(new URL('.well-known/openid-configuration', this.issuer().replace(/\/?$/, '/')));
        if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
        uri = ((await res.json()) as { jwks_uri: string }).jwks_uri;
      }
      this.jwks = createRemoteJWKSet(new URL(uri));
    }
    return this.jwks;
  }
}

type OperatorRow = { id: string; subject: string; email: string; name: string; role: OperatorRole; status: 'active' | 'disabled'; version: number; lastSeenAt: Date | null };

@Injectable()
export class OperatorService {
  private readonly log = new Logger(OperatorService.name);
  /** When each operator was last recorded as seen, so a busy console doesn't write on every request. */
  private readonly seen = new Map<string, number>();

  private readonly acr: string[];
  constructor(
    private readonly db: Db,
    private readonly verifier: OperatorTokenVerifier,
    @Inject(APP_CONFIG) cfg: AppConfig,
  ) {
    this.acr = cfg.OPERATOR_MFA_ACR_VALUES.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /** The operator behind a bearer token, or a refusal: no MFA, unknown, or disabled. */
  /** The operator behind an Authorization header, or undefined when it carries no bearer token. */
  async fromAuthorization(header: string | undefined): Promise<PlatformActor | undefined> {
    const token = /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1];
    return token === undefined ? undefined : this.authenticate(token);
  }

  async authenticate(token: string): Promise<PlatformActor> {
    let claims: JWTPayload & { sub: string };
    try {
      claims = await this.verifier.verify(token);
    } catch (err) {
      this.log.warn({
        msg: 'operator token rejected',
        reason: (err as Error).message,
        sub: (() => {
          try {
            return decodeJwt(token).sub;
          } catch {
            return undefined;
          }
        })(),
      });
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'The operator token is not valid');
    }
    if (!tokenHasMfa(claims, this.acr)) throw new ApiError(HttpStatus.UNAUTHORIZED, 'mfa_required', 'Operators must sign in with a second factor');
    const op = await this.db.global((g) => g.one<OperatorRow>('SELECT id, subject, email, name, role, status, version, last_seen_at FROM platform_operator WHERE subject = $1', [claims.sub]));
    if (!op) throw new ApiError(HttpStatus.FORBIDDEN, 'not_an_operator', 'This account is not a platform operator');
    if (op.status !== 'active') throw new ApiError(HttpStatus.FORBIDDEN, 'operator_disabled', 'This operator account is disabled');
    const last = this.seen.get(op.id) ?? 0;
    if (Date.now() - last > 60_000) {
      this.seen.set(op.id, Date.now());
      await this.db.global((g) => g.query('UPDATE platform_operator SET last_seen_at = now() WHERE id = $1', [op.id]));
    }
    return { kind: 'operator', id: op.id, name: op.name, email: op.email, role: op.role };
  }

  /** Appends to the operator audit trail. Serialised so the hash chain has one order. */
  async record(actor: PlatformActor, action: string, outcome: 'done' | 'refused', targetId: string | null, detail: unknown) {
    const id = newId();
    const at = new Date().toISOString();
    const requestId = Context.get()?.requestId ?? null;
    // Hash exactly what the database will hand back: JSON drops undefined fields and turns dates into strings.
    const clean = JSON.parse(JSON.stringify(redact(detail ?? {}))) as unknown;
    await this.db.global(async (g) => {
      await g.query("SELECT pg_advisory_xact_lock(hashtextextended('platform_audit', 4242))");
      const prev = (await g.one<{ hash: string }>('SELECT hash FROM platform_audit ORDER BY seq DESC LIMIT 1'))?.hash ?? GENESIS;
      const actorId = actor.kind === 'operator' ? actor.id : null;
      const hash = createHash('sha256')
        .update(`${prev}|${canonical({ id, at, actorKind: actor.kind, actorId, actorName: actor.name, action, outcome, targetId, detail: clean, requestId })}`)
        .digest('hex');
      await g.query(
        'INSERT INTO platform_audit (id, at, actor_kind, actor_id, actor_name, action, outcome, target_id, detail, request_id, prev_hash, hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)',
        [id, at, actor.kind, actorId, actor.name, action, outcome, targetId, JSON.stringify(clean), requestId, prev, hash],
      );
    });
  }

  audit(f: { limit: number; before?: number; actorId?: string; targetId?: string }) {
    return this.db.global((g) =>
      g.query(
        `SELECT seq::int AS seq, id, at, actor_kind, actor_id, actor_name, action, outcome, target_id, detail, request_id FROM platform_audit
          WHERE ($2::bigint IS NULL OR seq < $2) AND ($3::uuid IS NULL OR actor_id = $3) AND ($4::text IS NULL OR target_id = $4)
          ORDER BY seq DESC LIMIT $1`,
        [f.limit, f.before ?? null, f.actorId ?? null, f.targetId ?? null],
      ),
    );
  }

  /** Recomputes the whole chain; the first row whose hash or link doesn't match is reported. */
  async verifyAudit() {
    const rows = await this.db.global((g) =>
      g.query<{
        seq: number;
        id: string;
        at: Date;
        actorKind: string;
        actorId: string | null;
        actorName: string;
        action: string;
        outcome: string;
        targetId: string | null;
        detail: unknown;
        requestId: string | null;
        prevHash: string;
        hash: string;
      }>('SELECT seq::int AS seq, id, at, actor_kind, actor_id, actor_name, action, outcome, target_id, detail, request_id, prev_hash, hash FROM platform_audit ORDER BY seq'),
    );
    let prev = GENESIS;
    for (const r of rows) {
      const want = createHash('sha256')
        .update(
          `${prev}|${canonical({ id: r.id, at: new Date(r.at).toISOString(), actorKind: r.actorKind, actorId: r.actorId, actorName: r.actorName, action: r.action, outcome: r.outcome, targetId: r.targetId, detail: r.detail, requestId: r.requestId })}`,
        )
        .digest('hex');
      if (r.prevHash !== prev || r.hash !== want) return { ok: false, entries: rows.length, brokenAt: r.seq };
      prev = r.hash;
    }
    return { ok: true, entries: rows.length, lastHash: rows.length ? prev : null };
  }

  list() {
    return this.db.global((g) =>
      g.query('SELECT id, subject, email, name, role, status, created_by, created_at, updated_at, disabled_at, last_seen_at, version FROM platform_operator ORDER BY status, name'),
    );
  }

  async create(actor: PlatformActor, input: z.infer<typeof operatorInput>) {
    return this.db.global(async (g) => {
      if (await g.one('SELECT 1 FROM platform_operator WHERE subject = $1', [input.subject]))
        throw new ApiError(HttpStatus.CONFLICT, 'operator_exists', 'An operator with this subject already exists');
      const id = newId();
      return g.one(
        'INSERT INTO platform_operator (id, subject, email, name, role, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, subject, email, name, role, status, created_by, created_at, updated_at, last_seen_at, version',
        [id, input.subject, input.email.toLowerCase(), input.name, input.role, actor.kind === 'operator' ? actor.email : 'platform key'],
      );
    });
  }

  /** Role and status changes. Nobody changes their own account, and there is always an active admin. */
  async update(actor: PlatformActor, id: string, version: number | null, input: z.infer<typeof operatorUpdate>) {
    if (actor.kind === 'operator' && actor.id === id) throw new ApiError(HttpStatus.FORBIDDEN, 'own_account', 'Another admin changes your own role or status');
    return this.db.global(async (g) => {
      await g.query("SELECT pg_advisory_xact_lock(hashtextextended('platform_operator', 4242))");
      const cur = await g.one<OperatorRow>('SELECT id, role, status, version FROM platform_operator WHERE id = $1', [id]);
      if (!cur) throw new ApiError(HttpStatus.NOT_FOUND, 'not_found', 'No such operator');
      if (version !== null && cur.version !== version) throw new ApiError(HttpStatus.PRECONDITION_FAILED, 'version_mismatch', 'The operator changed since you loaded it');
      const role = input.role ?? cur.role;
      const status = input.status ?? cur.status;
      if (cur.role === 'admin' && cur.status === 'active' && (role !== 'admin' || status !== 'active')) {
        const others = await g.one<{ n: number }>("SELECT count(*)::int AS n FROM platform_operator WHERE role = 'admin' AND status = 'active' AND id <> $1", [id]);
        if (!others?.n) throw new ApiError(HttpStatus.CONFLICT, 'last_admin', 'There must always be one active admin');
      }
      return g.one(
        `UPDATE platform_operator SET role = $2, status = $3, name = COALESCE($4, name), updated_at = now(), version = version + 1,
                disabled_at = CASE WHEN $3 = 'disabled' THEN COALESCE(disabled_at, now()) ELSE NULL END
          WHERE id = $1 RETURNING id, subject, email, name, role, status, created_by, created_at, updated_at, disabled_at, last_seen_at, version`,
        [id, role, status, input.name ?? null],
      );
    });
  }
}

/** Records every successful platform change in the operator audit trail, with who made it. */
@Injectable()
export class PlatformAuditInterceptor implements NestInterceptor {
  constructor(private readonly operators: OperatorService) {}
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<PlatformRequest>();
    const actor = req?.platformActor;
    if (!actor || req.method === 'GET') return next.handle();
    const action = `${req.method} ${(req.route as { path?: string } | undefined)?.path ?? req.path}`;
    const target = (req.params as Record<string, string> | undefined)?.id ?? null;
    // Written before the response goes out: a change is never reported done without its audit entry.
    return next.handle().pipe(
      mergeMap(async (result: unknown) => {
        await this.operators.record(actor, action, 'done', target, { params: req.params, body: req.body });
        return result;
      }),
    );
  }
}
