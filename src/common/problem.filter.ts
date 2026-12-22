import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { STATUS_CODES } from 'node:http';
import type { Request, Response } from 'express';
import { ApiError } from './errors.js';
import { Context } from './context.js';

const PG_CODES: Record<string, [HttpStatus, string, string]> = {
  '23505': [HttpStatus.CONFLICT, 'duplicate', 'A record with the same unique value already exists'],
  '23503': [HttpStatus.BAD_REQUEST, 'invalid_reference', 'A referenced record does not exist'],
  '23514': [HttpStatus.BAD_REQUEST, 'constraint_violation', 'A value is outside the allowed range'],
  '42501': [HttpStatus.FORBIDDEN, 'forbidden', 'This operation is not permitted'],
  // Data exceptions caused by input the validators let through (found by the ZAP scan: a NUL byte).
  '22021': [HttpStatus.BAD_REQUEST, 'invalid_input', 'The request contains characters that cannot be stored (for example a NUL byte)'],
  '22P05': [HttpStatus.BAD_REQUEST, 'invalid_input', 'The request contains characters that cannot be stored (for example a NUL byte)'],
  '22001': [HttpStatus.BAD_REQUEST, 'invalid_input', 'A value is too long'],
  '22003': [HttpStatus.BAD_REQUEST, 'invalid_input', 'A number is out of range'],
  '22P02': [HttpStatus.BAD_REQUEST, 'invalid_input', 'A value has the wrong format'],
  '22007': [HttpStatus.BAD_REQUEST, 'invalid_input', 'A date or time is not valid'],
  '22008': [HttpStatus.BAD_REQUEST, 'invalid_input', 'A date or time is out of range'],
  // Overload and contention: tell the client to retry instead of reporting a server fault.
  '57014': [HttpStatus.SERVICE_UNAVAILABLE, 'timeout', 'The request took too long and was stopped; retry, or narrow the request'],
  '55P03': [HttpStatus.CONFLICT, 'busy', 'The record is being changed by someone else; retry shortly'],
  '40P01': [HttpStatus.CONFLICT, 'busy', 'The record is being changed by someone else; retry shortly'],
  '40001': [HttpStatus.CONFLICT, 'busy', 'The record is being changed by someone else; retry shortly'],
  '53300': [HttpStatus.SERVICE_UNAVAILABLE, 'overloaded', 'The service is busy; retry shortly'],
  POOL_TIMEOUT: [HttpStatus.SERVICE_UNAVAILABLE, 'overloaded', 'The service is busy; retry shortly'],
  TENANT_KEY_UNAVAILABLE: [HttpStatus.SERVICE_UNAVAILABLE, 'tenant_key_unavailable', 'Files cannot be read or written: this workspace\'s encryption key is disabled or no longer allows access'],
  TENANT_MOVING: [HttpStatus.SERVICE_UNAVAILABLE, 'tenant_moving', 'This workspace is being moved to its own database; retry in a minute'],
  CLUSTER_UNKNOWN: [HttpStatus.SERVICE_UNAVAILABLE, 'database_unavailable', 'This workspace\'s database is not reachable from this server'],
};

/** Renders every error as RFC 9457 problem details, without leaking internals. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly log = new Logger('Errors');

  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request>();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'internal_error';
    let detail = 'An unexpected error occurred';
    let extra: Record<string, unknown> = {};

    if (err instanceof ApiError) {
      status = err.getStatus();
      code = err.code;
      detail = err.message;
      extra = err.extra;
    } else if (err instanceof HttpException) {
      status = err.getStatus();
      code = (HttpStatus[status] ?? 'error').toLowerCase();
      const body = err.getResponse();
      detail = typeof body === 'string' ? body : ((body as { message?: string }).message ?? err.message);
      if (status === HttpStatus.TOO_MANY_REQUESTS) code = 'rate_limited';
    } else if (typeof err === 'object' && err && 'code' in err && typeof err.code === 'string' && PG_CODES[err.code]) {
      [status, code, detail] = PG_CODES[err.code]!;
    }

    if (status === HttpStatus.SERVICE_UNAVAILABLE || status === HttpStatus.TOO_MANY_REQUESTS) res.setHeader('Retry-After', res.getHeader('Retry-After') ?? '5');
    if (status >= 500) this.log.error({ msg: 'unhandled error', err: err instanceof Error ? err.stack : String(err) });
    res
      .status(status)
      .type('application/problem+json')
      .json({
        type: `https://errors.erm.local/${code}`,
        title: STATUS_CODES[status] ?? 'Error',
        status,
        code,
        detail,
        instance: req.originalUrl,
        requestId: Context.get()?.requestId,
        ...extra,
      });
  }
}
