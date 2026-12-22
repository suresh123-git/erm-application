import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { AuthzService } from '../iam/authz.service.js';

export const hrisFeed = z.object({
  users: z.array(z.object({
    idpSubject: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(320),
    name: z.string().trim().min(1).max(200),
    orgUnitCode: z.string().trim().min(1).max(40),
    active: z.boolean().default(true),
  })).min(1).max(50_000),
  // A full feed is the complete workforce: active users missing from it are deactivated.
  fullSync: z.boolean().default(false),
  dryRun: z.boolean().default(true),
});

/**
 * HRIS user feed (joiners, movers, leavers). Users match on IdP subject. A leaver is deactivated,
 * never deleted, so their history and ownership stay intact. Role assignments are not touched: roles
 * stay an access decision, not an HR one. Safety rails: the caller and the last active tenant
 * administrator are never deactivated.
 */
@Injectable()
export class HrisService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
  ) {}

  async apply(q: Tx, actor: string, input: z.infer<typeof hrisFeed>) {
    await this.authz.assert(q, actor, 'IAM_USER', 'CREATE');
    await this.authz.assert(q, actor, 'IAM_USER', 'CHANGE');
    const subjects = input.users.map((u) => u.idpSubject);
    if (new Set(subjects).size !== subjects.length) throw badRequest('validation_failed', 'Each idpSubject may appear once');
    const orgs = new Map((await q.query<{ id: string; code: string }>('SELECT id, code FROM org_unit')).map((o) => [o.code.toLowerCase(), o.id]));
    const existing = new Map(
      (await q.query<{ id: string; idpSubject: string; email: string; name: string; orgUnitId: string; status: string }>('SELECT id, idp_subject, email, name, org_unit_id, status FROM app_user')).map((u) => [u.idpSubject, u]),
    );
    const adminRole = await q.one<{ id: string }>("SELECT id FROM role WHERE code = 'TENANT_ADMIN'");
    const admins = new Set(
      (await q.query<{ userId: string }>("SELECT DISTINCT ur.user_id FROM user_role ur JOIN app_user u ON u.tenant_id = ur.tenant_id AND u.id = ur.user_id AND u.status = 'active' WHERE ur.role_id = $1", [adminRole?.id])).map((r) => r.userId),
    );
    const result = { created: [] as string[], updated: [] as string[], deactivated: [] as string[], reactivated: [] as string[], unchanged: 0, errors: [] as { idpSubject: string; error: string }[], protected: [] as string[] };
    const willDeactivate = new Set<string>();
    const plan: { userId?: string; run: () => Promise<void> }[] = [];

    for (const u of input.users) {
      const orgUnitId = orgs.get(u.orgUnitCode.toLowerCase());
      if (!orgUnitId) {
        result.errors.push({ idpSubject: u.idpSubject, error: `unknown org unit ${u.orgUnitCode}` });
        continue;
      }
      const cur = existing.get(u.idpSubject);
      const status = u.active ? 'active' : 'inactive';
      if (!cur) {
        if (!u.active) continue;
        result.created.push(u.idpSubject);
        plan.push({ run: async () => {
          const id = newId();
          await q.query('INSERT INTO app_user (tenant_id, id, idp_subject, email, name, org_unit_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [q.tenantId, id, u.idpSubject, u.email, u.name, orgUnitId, actor]);
          await this.audit.record(q, { objectType: 'USER', objectId: id, action: 'create', after: { idpSubject: u.idpSubject, email: u.email, name: u.name, orgUnitId, source: 'hris' } });
        } });
        continue;
      }
      if (status === 'inactive' && cur.status === 'active') willDeactivate.add(cur.id);
      const changed = cur.email !== u.email || cur.name !== u.name || cur.orgUnitId !== orgUnitId || cur.status !== status;
      if (!changed) {
        result.unchanged++;
        continue;
      }
      if (status === 'active' && cur.status === 'inactive') result.reactivated.push(u.idpSubject);
      else if (status === 'inactive') result.deactivated.push(u.idpSubject);
      else result.updated.push(u.idpSubject);
      plan.push({ userId: cur.id, run: () => this.change(q, cur, { email: u.email, name: u.name, orgUnitId, status }) });
    }
    if (input.fullSync) {
      const inFeed = new Set(subjects);
      for (const cur of existing.values()) {
        if (cur.status !== 'active' || inFeed.has(cur.idpSubject)) continue;
        willDeactivate.add(cur.id);
        result.deactivated.push(cur.idpSubject);
        plan.push({ userId: cur.id, run: () => this.change(q, cur, { ...cur, status: 'inactive' }) });
      }
    }
    // Rails: never lock out the caller or the last administrator.
    const remainingAdmins = [...admins].filter((a) => !willDeactivate.has(a));
    const protectedIds = new Set<string>();
    for (const cur of existing.values()) {
      if (!willDeactivate.has(cur.id)) continue;
      if (cur.id === actor || (admins.has(cur.id) && remainingAdmins.length === 0)) {
        protectedIds.add(cur.id);
        result.protected.push(cur.idpSubject);
        result.deactivated = result.deactivated.filter((s) => s !== cur.idpSubject);
      }
    }
    if (result.errors.length && !input.dryRun) throw badRequest('validation_failed', 'Fix the feed errors before applying it', { errors: result.errors });
    if (!input.dryRun) {
      for (const step of plan) if (!step.userId || !protectedIds.has(step.userId)) await step.run();
    }
    return { dryRun: input.dryRun, ...result, createdCount: result.created.length, updatedCount: result.updated.length, deactivatedCount: result.deactivated.length };
  }

  private async change(q: Tx, cur: { id: string; email: string; name: string; orgUnitId: string; status: string }, next: { email: string; name: string; orgUnitId: string; status: string }) {
    await q.query('UPDATE app_user SET email = $2, name = $3, org_unit_id = $4, status = $5, version = version + 1, updated_at = now() WHERE id = $1', [cur.id, next.email, next.name, next.orgUnitId, next.status]);
    await this.audit.record(q, { objectType: 'USER', objectId: cur.id, action: 'update', before: { email: cur.email, name: cur.name, orgUnitId: cur.orgUnitId, status: cur.status }, after: { email: next.email, name: next.name, orgUnitId: next.orgUnitId, status: next.status, source: 'hris' } });
  }
}
