import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError } from '../common/errors.js';
import { OPERATOR_ROLE_KEY, OperatorService, roleAtLeast, type OperatorRole, type PlatformActor, type PlatformRequest } from './operators.js';

const digest = (s: string) => createHash('sha256').update(s).digest();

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
    const key = req.header('x-platform-key');
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.header('authorization') ?? '')?.[1];
    let actor: PlatformActor;
    if (key !== undefined && !bearer) {
      if (!this.cfg.PLATFORM_KEY_ENABLED) throw new ApiError(HttpStatus.UNAUTHORIZED, 'platform_key_disabled', 'The platform key is switched off; sign in as an operator');
      if (!timingSafeEqual(digest(key), digest(this.cfg.PLATFORM_API_KEY))) throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'A valid platform key is required');
      actor = { kind: 'platform_key', name: 'Platform key', role: 'admin' };
    } else if (bearer) {
      actor = await this.operators.authenticate(bearer);
    } else {
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'Sign in as an operator');
    }
    const need = this.reflector.getAllAndOverride<OperatorRole>(OPERATOR_ROLE_KEY, [ctx.getHandler(), ctx.getClass()]) ?? (req.method === 'GET' ? 'viewer' : 'admin');
    if (!roleAtLeast(actor.role, need)) {
      await this.operators.record(actor, `${req.method} ${(req.route as { path?: string } | undefined)?.path ?? req.path}`, 'refused', (req.params as Record<string, string>)?.id ?? null, { need });
      throw new ApiError(HttpStatus.FORBIDDEN, 'forbidden', `This needs the ${need} role`);
    }
    req.platformActor = actor;
    return true;
  }
}
