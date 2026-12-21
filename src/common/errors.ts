import { HttpException, HttpStatus } from '@nestjs/common';

/** An API error with a stable machine-readable code, rendered as application/problem+json. */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    detail: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(detail, status);
  }
}

export const notFound = (what: string) => new ApiError(HttpStatus.NOT_FOUND, 'not_found', `${what} not found`);
export const forbidden = (detail = 'You do not have permission for this action') =>
  new ApiError(HttpStatus.FORBIDDEN, 'forbidden', detail);
export const conflict = (code: string, detail: string, extra: Record<string, unknown> = {}) => new ApiError(HttpStatus.CONFLICT, code, detail, extra);
export const badRequest = (code: string, detail: string, extra: Record<string, unknown> = {}) =>
  new ApiError(HttpStatus.BAD_REQUEST, code, detail, extra);
export const preconditionFailed = () =>
  new ApiError(HttpStatus.PRECONDITION_FAILED, 'version_mismatch', 'The record changed since you read it; reload and retry');
