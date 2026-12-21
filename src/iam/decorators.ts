import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Context } from '../common/context.js';
import type { ObjectCode, ScopeRequirement } from './permissions.js';

export const PUBLIC_KEY = 'erm:public';
export const PERMISSION_KEY = 'erm:permission';

/** No user authentication (health, platform routes with their own guard). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export interface PermissionRequirement {
  object: ObjectCode;
  activity: string;
  scope: ScopeRequirement;
}

/** Route-level permission check, run by the auth guard before the handler. */
export const RequirePermission = (object: ObjectCode, activity: string, scope: ScopeRequirement = 'tenant') =>
  SetMetadata(PERMISSION_KEY, { object, activity, scope } satisfies PermissionRequirement);

/** The authenticated user's id. */
export const CurrentUser = createParamDecorator((_: unknown, _ctx: ExecutionContext) => Context.require().userId);
