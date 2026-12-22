import { CallHandler, ExecutionContext, HttpStatus, Injectable, NestInterceptor } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { from, Observable, of, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { Db } from '../database/db.service.js';
import { canonicalJson } from './canonical.js';
import { Context } from './context.js';
import { ApiError } from './errors.js';

/**
 * POST requests that carry an Idempotency-Key run once per user and key. A retry with the same key
 * and body gets the stored response; the same key with a different body is rejected.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly db: Db) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const key = req.header('idempotency-key');
    const ctx = Context.get();
    if (req.method !== 'POST' || !key || !ctx?.tenantId || !ctx.userId) return next.handle();
    if (!/^[A-Za-z0-9._:-]{8,200}$/.test(key)) {
      return throwError(() => new ApiError(HttpStatus.BAD_REQUEST, 'invalid_idempotency_key', 'Idempotency-Key must be 8–200 safe characters'));
    }
    const hash = createHash('sha256').update(`${req.method} ${req.originalUrl}\n${canonicalJson(req.body ?? null)}`).digest('hex');

    return from(
      this.db.tx(async (q) => {
        const inserted = await q.one(
          `INSERT INTO idempotency_key (tenant_id, user_id, key, request_hash) VALUES ($1, $2, $3, $4)
           ON CONFLICT DO NOTHING RETURNING key`,
          [q.tenantId, q.userId, key, hash],
        );
        if (inserted) return null;
        return q.one<{ requestHash: string; statusCode: number | null; responseBody: unknown }>(
          'SELECT request_hash, status_code, response_body FROM idempotency_key WHERE user_id = $1 AND key = $2',
          [q.userId, key],
        );
      }),
    ).pipe(
      mergeMap((existing) => {
        if (existing) {
          if (existing.requestHash !== hash) {
            throw new ApiError(HttpStatus.UNPROCESSABLE_ENTITY, 'idempotency_key_reused', 'This Idempotency-Key was used with a different request');
          }
          if (existing.statusCode === null) {
            throw new ApiError(HttpStatus.CONFLICT, 'request_in_progress', 'A request with this Idempotency-Key is still running');
          }
          res.status(existing.statusCode).setHeader('idempotent-replayed', 'true');
          return of(existing.responseBody);
        }
        return next.handle().pipe(
          mergeMap((body) =>
            from(
              this.db
                .tx((q) =>
                  q.query('UPDATE idempotency_key SET status_code = $3, response_body = $4 WHERE user_id = $1 AND key = $2', [
                    q.userId, key, res.statusCode, JSON.stringify(body ?? null),
                  ]),
                )
                .then(() => body),
            ),
          ),
          catchError((err) =>
            from(this.db.tx((q) => q.query('DELETE FROM idempotency_key WHERE user_id = $1 AND key = $2', [q.userId, key]))).pipe(
              mergeMap(() => throwError(() => err)),
            ),
          ),
        );
      }),
    );
  }
}
