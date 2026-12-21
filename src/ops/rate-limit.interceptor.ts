import { CallHandler, ExecutionContext, HttpException, HttpStatus, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import pg from 'pg';
import { Observable, from, switchMap } from 'rxjs';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { Context } from '../common/context.js';
import { PG_POOL } from '../database/db.service.js';
import { Metrics } from './metrics.js';

interface Limits { requestsPerMinute?: number; userRequestsPerMinute?: number }

/**
 * Per-user and per-tenant request limits, shared by every server through one upsert per request
 * (fixed one-minute windows in an UNLOGGED table). Runs after authentication, so it knows who is
 * calling. Tenants can carry their own limits in tenant.limits. The per-IP throttle still guards
 * unauthenticated routes.
 */
@Injectable()
export class RateLimitInterceptor implements NestInterceptor {
  private readonly tenantLimits = new Map<string, { at: number; limits: Limits }>();
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly metrics: Metrics,
  ) {}

  private async limitsFor(tenantId: string): Promise<Limits> {
    const hit = this.tenantLimits.get(tenantId);
    if (hit && Date.now() - hit.at < 60_000) return hit.limits;
    const r = await this.pool.query<{ limits: Limits }>('SELECT limits FROM tenant WHERE id = $1', [tenantId]);
    const limits = r.rows[0]?.limits ?? {};
    this.tenantLimits.set(tenantId, { at: Date.now(), limits });
    return limits;
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const c = Context.get();
    if (!c?.tenantId || !c.userId) return next.handle();
    const res = ctx.switchToHttp().getResponse<Response>();
    return from(this.check(c.tenantId, c.userId, res)).pipe(switchMap(() => next.handle()));
  }

  private async check(tenantId: string, userId: string, res: Response) {
    const l = await this.limitsFor(tenantId);
    const userMax = l.userRequestsPerMinute ?? this.cfg.RATE_LIMIT_USER_PER_MIN;
    const tenantMax = l.requestsPerMinute ?? this.cfg.RATE_LIMIT_TENANT_PER_MIN;
    const r = await this.pool.query<{ bucket: string; hits: number; reset: number }>(
      `INSERT INTO rate_bucket AS b (bucket, window_start, hits)
       SELECT k, date_trunc('minute', now()), 1 FROM unnest($1::text[]) AS k
       ON CONFLICT (bucket, window_start) DO UPDATE SET hits = b.hits + 1
       RETURNING bucket, hits, ceil(extract(epoch FROM date_trunc('minute', now()) + interval '1 minute' - now()))::int AS reset`,
      [[`u:${userId}`, `t:${tenantId}`]],
    );
    const user = r.rows.find((x) => x.bucket.startsWith('u:'))!;
    const tenant = r.rows.find((x) => x.bucket.startsWith('t:'))!;
    // IETF RateLimit headers describe the tighter of the two limits for this caller.
    const userLeft = userMax - user.hits;
    const tenantLeft = tenantMax - tenant.hits;
    const [limit, left] = userLeft <= tenantLeft ? [userMax, userLeft] : [tenantMax, tenantLeft];
    res.setHeader('RateLimit-Limit', String(limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, left)));
    res.setHeader('RateLimit-Reset', String(user.reset));
    if (userLeft < 0 || tenantLeft < 0) {
      const scope = userLeft < 0 ? 'user' : 'tenant';
      this.metrics.rateLimited.inc({ scope });
      res.setHeader('Retry-After', String(user.reset));
      throw new HttpException({ message: scope === 'user' ? 'Too many requests from this user; slow down and retry' : 'This organisation has reached its request limit; retry shortly' }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
