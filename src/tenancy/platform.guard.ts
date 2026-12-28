import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError } from '../common/errors.js';
import { OPERATOR_ROLE_KEY, OperatorService, roleAtLeast, type OperatorRole, type PlatformActor, type PlatformRequest } from './operators.js';

/** Constant-time comparison of the presented key with the configured one. Only the length can leak. */
function sameKey(given: string, expected: string): boolean {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Platform routes (tenants, databases, DR, jobs). Operators sign in as themselves with MFA and are
 * held to their role (ADR-128); the shared platform key still works for automation while
 * PLATFORM_KEY_ENABLED is on, compared in constant time and recorded as the key.
 */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly reflector: Reflector,
    private readonly operators: OperatorService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<PlatformRequest>();
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.header('authorization') ?? '')?.[1];
    // A bearer token is an operator's own sign-in. Anything else must be the shared key, while it is switched on.
    const actor: PlatformActor = bearer ? await this.operators.authenticate(bearer) : this.sharedKey(req.header('x-platform-key'));
    const need = this.reflector.getAllAndOverride<OperatorRole>(OPERATOR_ROLE_KEY, [ctx.getHandler(), ctx.getClass()]) ?? (req.method === 'GET' ? 'viewer' : 'admin');
    if (!roleAtLeast(actor.role, need)) {
      await this.operators.record(actor, `${req.method} ${(req.route as { path?: string } | undefined)?.path ?? req.path}`, 'refused', (req.params as Record<string, string>)?.id ?? null, { need });
      throw new ApiError(HttpStatus.FORBIDDEN, 'forbidden', `This needs the ${need} role`);
    }
    req.platformActor = actor;
    return true;
  }

  private sharedKey(given: string | undefined): PlatformActor {
    if (given === undefined) throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'Sign in as an operator');
    if (!this.cfg.PLATFORM_KEY_ENABLED) throw new ApiError(HttpStatus.UNAUTHORIZED, 'platform_key_disabled', 'The platform key is switched off; sign in as an operator');
    if (!sameKey(given, this.cfg.PLATFORM_API_KEY)) throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'A valid platform key is required');
    return { kind: 'platform_key', name: 'Platform key', role: 'admin' };
  }
}
