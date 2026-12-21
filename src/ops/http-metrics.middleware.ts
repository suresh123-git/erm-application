import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import type { NextFunction, Request, Response } from 'express';
import { Context } from '../common/context.js';
import { Metrics } from './metrics.js';

/**
 * Records request metrics and writes one access-log line per request with the request id and the
 * OpenTelemetry trace id, so a log line, a trace and a problem response can be joined up.
 */
@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  private readonly log = new Logger('Access');
  constructor(private readonly metrics: Metrics) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const started = process.hrtime.bigint();
    this.metrics.httpInFlight.inc();
    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    // The context object is filled in by the auth guard later; keep the reference, not a copy.
    const ctx = Context.get();
    if (traceId) res.setHeader('trace-id', traceId);
    res.on('finish', () => {
      this.metrics.httpInFlight.dec();
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      // Route template (e.g. /v1/risks/:id), never the raw URL, to keep label cardinality bounded.
      const route = req.route?.path ? `${req.baseUrl ?? ''}${req.route.path}` : 'unmatched';
      this.metrics.httpDuration.observe({ method: req.method, route, status: `${Math.floor(res.statusCode / 100)}xx` }, seconds);
      if (route === '/metrics' || route.startsWith('/health')) return;
      this.log.log({
        msg: 'request', method: req.method, route, status: res.statusCode, ms: Math.round(seconds * 1000),
        requestId: ctx?.requestId ?? res.getHeader('x-request-id'), traceId, tenantId: ctx?.tenantId ?? undefined,
      });
    });
    next();
  }
}
