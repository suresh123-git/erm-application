import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Context } from '../common/context.js';
import { Db } from '../database/db.service.js';
import { AuthzService } from './authz.service.js';
import { CurrentUser } from './decorators.js';
import { UserService } from './users.js';

@ApiTags('Me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    private readonly db: Db,
    private readonly users: UserService,
    private readonly authz: AuthzService,
  ) {}

  @Get()
  async me(@CurrentUser() userId: string) {
    const tenantId = Context.require().tenantId;
    const [user, tenant] = await Promise.all([
      this.db.tx((q) => this.users.get(q, userId)),
      this.db.global((q) => q.one('SELECT id, code, name, region, kind FROM tenant WHERE id = $1', [tenantId])),
    ]);
    return { user, tenant };
  }

  /** What the UI may show: object, activity and the org scope each permission applies to. */
  @Get('permissions')
  permissions(@CurrentUser() userId: string) {
    return this.db.tx((q) => this.authz.effective(q, userId));
  }
}
