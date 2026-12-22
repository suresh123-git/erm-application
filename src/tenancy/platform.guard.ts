import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { ApiError } from '../common/errors.js';

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Platform operations (creating tenants) use a separate key, compared in constant time. */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}
  canActivate(ctx: ExecutionContext): boolean {
    const key = ctx.switchToHttp().getRequest<Request>().header('x-platform-key') ?? '';
    if (!timingSafeEqual(digest(key), digest(this.cfg.PLATFORM_API_KEY))) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', 'A valid platform key is required');
    }
    return true;
  }
}
