import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AssignmentController, AssignmentService } from './assignments.js';
import { AuthGuard } from './auth.guard.js';
import { AuthzService } from './authz.service.js';
import { MeController } from './me.controller.js';
import { OrgUnitController, OrgUnitService } from './org-units.js';
import { RoleController, RoleService } from './roles.js';
import { TokenVerifier } from './token-verifier.js';
import { UserController, UserService } from './users.js';

@Module({
  controllers: [MeController, UserController, RoleController, AssignmentController, OrgUnitController],
  providers: [
    TokenVerifier,
    AuthzService,
    UserService,
    RoleService,
    AssignmentService,
    OrgUnitService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [AuthzService, UserService, RoleService, AssignmentService, OrgUnitService],
})
export class IamModule {}
