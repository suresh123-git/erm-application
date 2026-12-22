import { Controller, Get, HttpCode, Injectable, Logger, Module, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { decodeCursor, pageQuery, PageQuery, toPage } from '../common/paging.js';
import { ApiCursorQuery, uuidParam, ZodPipe } from '../common/zod.js';
import { Db, Tx } from '../database/db.service.js';
import { CurrentUser } from '../iam/decorators.js';

/** Outbound email. The default adapter only logs; swap in SES, SendGrid or SMTP behind this port. */
export interface Mailer {
  send(to: string, template: string, payload: Record<string, unknown>): Promise<void>;
}
export const MAILER = Symbol('MAILER');
export class LogMailer implements Mailer {
  private readonly log = new Logger('Mailer');
  async send(to: string, template: string): Promise<void> {
    this.log.debug({ msg: 'email suppressed (log adapter)', to: to.replace(/(.).+@/, '$1***@'), template });
  }
}

@Injectable()
export class NotificationService {
  /** In-app notifications, written in the caller's transaction so they appear only if the change commits. */
  async notify(q: Tx, userIds: string[], template: string, payload: Record<string, unknown>): Promise<void> {
    const unique = [...new Set(userIds)];
    if (!unique.length) return;
    await q.query(
      `INSERT INTO notification (tenant_id, id, user_id, template_code, payload)
       SELECT $1, u.id_new, u.user_id, $3, $4 FROM unnest($2::uuid[], $5::uuid[]) AS u(user_id, id_new)`,
      [q.tenantId, unique, template, payload, unique.map(() => newId())],
    );
  }

  async list(q: Tx, userId: string, page: PageQuery) {
    const rows = await q.query<{ id: string }>(
      `SELECT id, template_code, payload, read_at, created_at FROM notification
        WHERE user_id = $1 AND ($2::uuid IS NULL OR id < $2) ORDER BY id DESC LIMIT $3`,
      [userId, decodeCursor(page.cursor), page.limit + 1],
    );
    return toPage(rows, page.limit);
  }

  async markRead(q: Tx, userId: string, id: string) {
    const row = await q.one('UPDATE notification SET read_at = coalesce(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING id', [
      id,
      userId,
    ]);
    if (!row) throw notFound('Notification');
  }
}

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationController {
  constructor(
    private readonly db: Db,
    private readonly svc: NotificationService,
  ) {}

  @Get()
  @ApiCursorQuery()
  list(@CurrentUser() userId: string, @Query(new ZodPipe(pageQuery)) page: PageQuery) {
    return this.db.tx((q) => this.svc.list(q, userId, page));
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(@CurrentUser() userId: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    await this.db.tx((q) => this.svc.markRead(q, userId, id));
  }
}

@Module({
  controllers: [NotificationController],
  providers: [NotificationService, { provide: MAILER, useClass: LogMailer }],
  exports: [NotificationService, MAILER],
})
export class NotificationsModule {}
