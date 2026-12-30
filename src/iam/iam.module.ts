import { AdminSummaryController } from './admin-summary.controller.js';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AssignmentController, AssignmentService } from './assignments.js';
import { AuthGuard } from './auth.guard.js';
import { AuthzService } from './authz.service.js';
import { MeController } from './me.controller.js';
import { OrgUnitController, OrgUnitService } from './org-units.js';
import { RoleController, RoleService } from './roles.js';
import { TenantStateCache } from './tenant-state.js';
import { TokenVerifier } from './token-verifier.js';
import { SamlController, SamlService, TenantSecurityController } from './saml.js';
import { PeopleController, UserController, UserService } from './users.js';

@Module({
  controllers: [AdminSummaryController, MeController, UserController, PeopleController, RoleController, AssignmentController, OrgUnitController, SamlController, TenantSecurityController],
  providers: [
    TokenVerifier,
    AuthzService,
    UserService,
    RoleService,
    AssignmentService,
    OrgUnitService,
    SamlService,
    TenantStateCache,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [TenantStateCache, AuthzService, UserService, RoleService, AssignmentService, OrgUnitService],
})
export class IamModule {}
