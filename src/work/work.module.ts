import { Body, Controller, Get, HttpCode, Injectable, Module, Param, Post } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { SecurityEventService } from '../audit/security-event.service.js';
import { conflict, notFound } from '../common/errors.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { AuthzService } from '../iam/authz.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationService, NotificationsModule } from '../notifications/notifications.js';
import { JobRunner } from '../ops/jobs.js';
import { handoverInput, HandoverService } from './handover.service.js';

/**
 * DPDP erasure of a former user's personal data. The account row stays (records keep pointing at
 * it) but is pseudonymised; personal notifications, preferences and sessions are deleted. The audit
 * history is kept under the legal-retention exception (it is tamper-evident and cannot be edited).
 */
@Injectable()
export class ErasureService {
  constructor(
    private readonly audit: AuditService,
    private readonly events: SecurityEventService,
    private readonly authz: AuthzService,
    private readonly handover: HandoverService,
  ) {}

  async erase(q: Tx, actor: string, id: string) {
    await this.authz.assert(q, actor, 'IAM_USER', 'ERASE');
    const u = await q.one<{ status: string; erasedAt: Date | null }>('SELECT status, erased_at FROM app_user WHERE id = $1 FOR UPDATE', [id]);
    if (!u) throw notFound('User');
    if (u.erasedAt) throw conflict('already_erased', 'This user has already been erased');
    if (u.status !== 'inactive') throw conflict('user_active', 'Deactivate the user before erasing their data');
    const open = await this.handover.work(q, id);
    if (open.length) throw conflict('open_work', `Hand over ${open.length} open item(s) first`, { counts: open.reduce<Record<string, number>>((a, i) => ({ ...a, [i.type]: (a[i.type] ?? 0) + 1 }), {}) });
    await q.query(
      `UPDATE app_user SET name = 'Erased user', email = 'erased-' || id || '@erased.invalid', idp_subject = 'erased:' || id,
              erased_at = now(), version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1`,
      [id, actor],
    );
    const removed = {
      notifications: (await q.query('DELETE FROM notification WHERE user_id = $1 RETURNING 1', [id])).length,
      preferences: (await q.query('DELETE FROM notification_preference WHERE user_id = $1 RETURNING 1', [id])).length,
      sessions: (await q.query('DELETE FROM user_session WHERE user_id = $1 RETURNING 1', [id])).length,
    };
    await q.query('DELETE FROM notification_digest WHERE user_id = $1', [id]);
    await q.query("UPDATE notification_delivery SET status = 'skipped', last_error = 'recipient erased', payload = '{}' WHERE user_id = $1 AND status = 'pending'", [id]);
    // No personal values in this audit entry: only the fact that erasure happened.
    await this.audit.record(q, { objectType: 'USER', objectId: id, action: 'update', before: { erased: 'false' }, after: { erased: 'true' } });
    await this.events.record(q, 'user.erased', { userId: id, ...removed });
    return { userId: id, erased: true, removed, kept: 'Audit history (legal retention) and business records, which now show "Erased user"' };
  }
}

@Injectable()
class OrphanAlert {
  constructor(
    private readonly db: Db,
    private readonly jobs: JobRunner,
    private readonly handover: HandoverService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
  ) {}

  @Cron(process.env.ORPHAN_CRON ?? '20 7 * * *', { name: 'orphaned-work-alert' })
  cron() {
    return this.jobs.run('orphaned-work-alert', () => this.runAll());
  }

  /** Daily: tells administrators about people deactivated in the last day who still hold open work. */
  async runAll() {
    const tenants = await this.db.global((q) => q.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL"));
    let alerts = 0;
    for (const t of tenants) {
      alerts += await this.db.txAs(t.id, null, async (q) => {
        const leavers = await q.query<{ id: string; name: string }>("SELECT id, name FROM app_user WHERE status = 'inactive' AND erased_at IS NULL AND updated_at > now() - interval '1 day'");
        if (!leavers.length) return 0;
        const root = (await q.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id;
        const admins = await this.authz.holders(q, 'IAM_USER', 'HANDOVER', root);
        let n = 0;
        for (const l of leavers) {
          const items = await this.handover.work(q, l.id);
          if (!items.length) continue;
          await this.notifications.notify(q, admins, 'work.orphaned', { userId: l.id, name: l.name, count: items.length });
          n++;
        }
        return n;
      });
    }
    return { alerts };
  }
}

@ApiTags('Users')
@ApiBearerAuth()
@Controller()
export class WorkController {
  constructor(
    private readonly db: Db,
    private readonly svc: HandoverService,
    private readonly erasure: ErasureService,
  ) {}

  @Get('me/work')
  mine(@CurrentUser() u: string) {
    return this.db.tx((q) => this.svc.summary(q, u));
  }

  @Get('users/:id/work')
  @RequirePermission('IAM_USER', 'HANDOVER')
  work(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.svc.summary(q, id));
  }

  /** Dry run by default: send `dryRun: false` to move the work. */
  @Post('users/:id/handover')
  @HttpCode(200)
  @ApiZodBody(handoverInput)
  handover(@CurrentUser() actor: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(handoverInput)) body: z.infer<typeof handoverInput>) {
    return this.db.tx((q) => this.svc.handover(q, actor, id, body));
  }

  @Get('admin/orphaned-work')
  @RequirePermission('IAM_USER', 'HANDOVER')
  orphaned() {
    return this.db.tx((q) => this.svc.orphaned(q));
  }

  @Post('users/:id/erase')
  @HttpCode(200)
  @RequirePermission('IAM_USER', 'ERASE')
  erase(@CurrentUser() actor: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.erasure.erase(q, actor, id));
  }
}

@Module({
  imports: [IamModule, NotificationsModule],
  controllers: [WorkController],
  providers: [HandoverService, ErasureService, OrphanAlert],
  exports: [HandoverService],
})
export class WorkModule {}
