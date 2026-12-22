import { CanActivate, ExecutionContext, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Context } from '../common/context.js';
import { ApiError, forbidden } from '../common/errors.js';
import { isUuid } from '../common/ids.js';
import { Db } from '../database/db.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { AuthzService } from './authz.service.js';
import { PERMISSION_KEY, PermissionRequirement, PUBLIC_KEY } from './decorators.js';
import { TokenVerifier } from './token-verifier.js';

const unauthorized = (detail: string) => new ApiError(HttpStatus.UNAUTHORIZED, 'unauthorized', detail);

/**
 * Global guard: verifies the bearer token, resolves tenant and user, binds them to the request
 * context, then enforces the route's @RequirePermission.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly log = new Logger(AuthGuard.name);
  private readonly tenantCache = new Map<string, { active: boolean; at: number }>();

  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: TokenVerifier,
    private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly events: SecurityEventService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers.authorization ?? '';
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) throw unauthorized('A bearer token is required');

    let tenantId: string;
    let subject: string;
    try {
      ({ tenantId, subject } = await this.verifier.verify(match[1]!));
    } catch (err) {
      this.log.warn({ msg: 'token rejected', reason: (err as Error).message });
      throw unauthorized('The token is not valid');
    }
    if (!isUuid(tenantId) || !(await this.tenantActive(tenantId))) throw unauthorized('The tenant is not active');

    const user = await this.db.txAs(tenantId, null, (q) =>
      q.one<{ id: string; status: string }>('SELECT id, status FROM app_user WHERE idp_subject = $1', [subject]),
    );
    if (!user) throw forbidden('No user is provisioned for this identity in the tenant');
    if (user.status !== 'active') throw forbidden('This user is inactive');

    const ctx = Context.get();
    if (!ctx) throw new Error('request context missing');
    ctx.tenantId = tenantId;
    ctx.userId = user.id;

    const need = this.reflector.getAllAndOverride<PermissionRequirement>(PERMISSION_KEY, targets);
    if (need) {
      const ok = await this.db.tx(async (q) => {
        const allowed = await this.authz.has(q, user.id, need.object, need.activity, { scope: need.scope });
        if (!allowed) await this.events.record(q, 'auth.permission_denied', { ...need, route: req.route?.path, method: req.method });
        return allowed;
      });
      if (!ok) throw forbidden(`Missing permission ${need.object}/${need.activity}`);
    }
    return true;
  }

  private async tenantActive(id: string): Promise<boolean> {
    const hit = this.tenantCache.get(id);
    if (hit && Date.now() - hit.at < 60_000) return hit.active;
    const row = await this.db.global((q) => q.one<{ status: string }>('SELECT status FROM tenant WHERE id = $1', [id]));
    const active = row?.status === 'active';
    this.tenantCache.set(id, { active, at: Date.now() });
    return active;
  }
}
