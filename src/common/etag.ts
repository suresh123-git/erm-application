import { HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError } from './errors.js';

/** Optimistic locking over HTTP: GET returns ETag "<version>", updates must send If-Match with it. */
export function setEtag(res: Response, version: number): void {
  res.setHeader('ETag', `"${version}"`);
}

export function requireIfMatch(header: string | undefined): number {
  if (!header) throw new ApiError(HttpStatus.PRECONDITION_REQUIRED, 'if_match_required', 'Send If-Match with the ETag you read');
  const m = /^(?:W\/)?"(\d+)"$/.exec(header.trim());
  if (!m) throw new ApiError(HttpStatus.BAD_REQUEST, 'invalid_if_match', 'If-Match must be the ETag value, for example "3"');
  return Number(m[1]);
}
