import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { SecurityEventService } from '../audit/security-event.service.js';
import { canonicalJson } from '../common/canonical.js';
import { ApiError, badRequest, conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { NumberRangeService } from '../customizing/customizing.js';
import { Db, Tx } from '../database/db.service.js';
import { AssignmentService } from '../iam/assignments.js';
import { AuthzService } from '../iam/authz.service.js';
import { RoleService } from '../iam/roles.js';
import { UserService } from '../iam/users.js';
import { NotificationService } from '../notifications/notifications.js';
import { TenantService } from '../tenancy/tenant.service.js';
import { bundleSchema, PARTS, TransportService } from '../transport/transport.service.js';

export const sandboxCreate = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Use lower case letters, digits and hyphens'),
  name: z.string().trim().min(1).max(200).optional(),
  copyConfig: z.boolean().default(true),
});
export const promotionRequest = z.object({ parts: z.array(z.enum(PARTS)).min(1).optional(), note: z.string().trim().min(10).max(2000) });
export const promotionDecision = z.object({
  decision: z.enum(['apply', 'reject']),
  comment: z.string().trim().max(2000).optional(),
  // Production changed after the request: the person applying confirms they saw the new preview.
  acknowledgeChanges: z.boolean().default(false),
});

const PROMO_COLS = 'id, promotion_no, source_tenant_id, source_code, requested_by_subject, requested_by_name, note, parts, bundle_hash, preview, status, decided_by, decided_at, decision_comment, result, expires_at, created_at';
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const EXPIRY_DAYS = 14;

interface Promotion { id: string; promotionNo: string; sourceTenantId: string; sourceCode: string; requestedBySubject: string; status: string; bundle: z.infer<typeof bundleSchema>; preview: { summary: unknown }; expiresAt: Date }

/**
 * Sandboxes (ENT-04). A sandbox is a tenant that belongs to one production tenant: it starts with a
 * copy of production's configuration and its administrators. Configuration built there is promoted
 * back by request: the sandbox sends a signed bundle, production sees exactly what would change, and
 * a production administrator who did not make the request applies it (or rejects it). Nothing is
 * ever deleted in production, and a scoring profile arrives as a draft that goes through approval.
 */
@Injectable()
export class PromotionService {
  constructor(
    private readonly db: Db,
    private readonly tenants: TenantService,
    private readonly transport: TransportService,
    private readonly ranges: NumberRangeService,
    private readonly authz: AuthzService,
    private readonly roles: RoleService,
    private readonly users: UserService,
    private readonly assignments: AssignmentService,
    private readonly events: SecurityEventService,
    private readonly notifications: NotificationService,
  ) {}

  // ---------- sandboxes (platform) ----------

  async createSandbox(productionId: string, input: z.infer<typeof sandboxCreate>) {
    const prod = await this.db.global((g) => g.one<{ code: string; name: string; kind: string; region: string; status: string }>('SELECT code, name, kind, region, status FROM tenant WHERE id = $1', [productionId]));
    if (!prod) throw notFound('Tenant');
    if (prod.kind !== 'production') throw conflict('not_production', 'A sandbox belongs to a production tenant, not to another sandbox');
    if (prod.status !== 'active') throw conflict('tenant_not_active', 'The production tenant is not active');
    const admins = await this.db.txAs(productionId, null, (q) =>
      q.query<{ idpSubject: string; email: string; name: string }>(
        `SELECT DISTINCT u.idp_subject, u.email, u.name FROM user_role ur JOIN role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id JOIN app_user u ON u.tenant_id = ur.tenant_id AND u.id = ur.user_id
          WHERE r.code = 'TENANT_ADMIN' AND u.status = 'active' AND u.erased_at IS NULL AND (ur.valid_to IS NULL OR ur.valid_to >= current_date) ORDER BY u.email`,
      ),
    );
    if (!admins.length) throw conflict('no_admin', 'The production tenant has no active administrator to give the sandbox');
    const [first, ...rest] = admins;
    const created = await this.tenants.create({ code: input.code, name: input.name ?? `${prod.name} (sandbox)`, region: prod.region, admin: first! }, { sandboxOf: productionId });
    const sandboxId = created.tenant.id;
    await this.db.txAs(sandboxId, null, async (q) => {
      const role = (await this.roles.getByCode(q, 'TENANT_ADMIN'))!;
      for (const a of rest) {
        const u = await this.users.create(q, null, { ...a, orgUnitId: created.rootOrgUnitId });
        await this.assignments.assign(q, null, { userId: u.id, roleId: role.id, scopeOrgId: created.rootOrgUnitId, includeChildren: true }, true);
      }
      await this.events.record(q, 'tenant.sandbox_created', { productionTenantId: productionId, admins: admins.length });
    });
    let copied: unknown = null;
    if (input.copyConfig) {
      const bundle = await this.db.txAs(productionId, null, (q) => this.transport.export(q, SYSTEM));
      copied = await this.db.txAs(sandboxId, null, async (q) => (await this.transport.import(q, SYSTEM, { bundle, dryRun: false })).summary);
    }
    await this.db.txAs(productionId, null, (q) => this.events.record(q, 'tenant.sandbox_created', { sandboxTenantId: sandboxId, code: input.code }));
    return { sandbox: created.tenant, rootOrgUnitId: created.rootOrgUnitId, administrators: admins.map((a) => a.email), configCopied: copied };
  }

  // ---------- requests (from the sandbox) ----------

  private async parentOf(q: Tx): Promise<{ parentId: string; code: string }> {
    const t = await q.one<{ kind: string; parentTenantId: string | null; code: string }>('SELECT kind, parent_tenant_id, code FROM tenant WHERE id = $1', [q.tenantId]);
    if (t?.kind !== 'sandbox' || !t.parentTenantId) throw conflict('not_a_sandbox', 'Only a sandbox can promote configuration');
    return { parentId: t.parentTenantId, code: t.code };
  }

  async request(sandboxId: string, user: string, input: z.infer<typeof promotionRequest>) {
    const { bundle, parent, requester } = await this.db.txAs(sandboxId, user, async (q) => {
      const parent = await this.parentOf(q);
      const requester = (await q.one<{ idpSubject: string; name: string }>('SELECT idp_subject, name FROM app_user WHERE id = $1', [user]))!;
      const bundle = await this.transport.export(q, user, input.parts?.join(','));
      return { bundle, parent, requester };
    });
    const promo = await this.db.txAs(parent.parentId, null, async (p) => {
      const pending = await p.one<{ promotionNo: string }>("SELECT promotion_no FROM config_promotion WHERE source_tenant_id = $1 AND status = 'pending'", [sandboxId]);
      if (pending) throw conflict('promotion_pending', `Promotion ${pending.promotionNo} from this sandbox is still waiting; withdraw it or wait for a decision`);
      const preview = await this.transport.import(p, SYSTEM, { bundle, dryRun: true });
      const id = newId();
      const no = await this.ranges.next(p, 'CONFIG_PROMOTION');
      const parts = Object.keys(bundle.parts);
      await p.query(
        `INSERT INTO config_promotion (tenant_id, id, promotion_no, source_tenant_id, source_code, requested_by_subject, requested_by_name, note, parts, bundle, bundle_hash, preview, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now() + make_interval(days => $13))`,
        [p.tenantId, id, no, sandboxId, parent.code, requester.idpSubject, requester.name, input.note, parts, JSON.stringify(bundle), createHash('sha256').update(JSON.stringify(bundle)).digest('hex'), JSON.stringify({ summary: preview.summary, changes: preview.changes }), EXPIRY_DAYS],
      );
      await this.events.record(p, 'config.promotion_requested', { promotionId: id, source: parent.code, parts });
      const root = (await p.one<{ id: string }>('SELECT id FROM org_unit WHERE parent_id IS NULL'))!.id;
      await this.notifications.notify(p, await this.authz.holders(p, 'CONFIG', 'TRANSPORT', root), 'config.promotion_requested', { id, promotionNo: no, source: parent.code, note: input.note });
      return { id, promotionNo: no, status: 'pending', preview: preview.summary, expiresInDays: EXPIRY_DAYS };
    });
    await this.db.txAs(sandboxId, user, (q) => this.events.record(q, 'config.promotion_requested', { promotionId: promo.id, productionTenantId: parent.parentId }));
    return promo;
  }

  async sandboxRequests(sandboxId: string) {
    const parent = await this.db.txAs(sandboxId, null, (q) => this.parentOf(q));
    return this.db.txAs(parent.parentId, null, (p) => p.query(`SELECT ${PROMO_COLS} FROM config_promotion WHERE source_tenant_id = $1 ORDER BY created_at DESC LIMIT 100`, [sandboxId]));
  }

  async withdraw(sandboxId: string, user: string, id: string) {
    const { parent, subject } = await this.db.txAs(sandboxId, user, async (q) => ({ parent: await this.parentOf(q), subject: (await q.one<{ idpSubject: string }>('SELECT idp_subject FROM app_user WHERE id = $1', [user]))!.idpSubject }));
    return this.db.txAs(parent.parentId, null, async (p) => {
      const r = await p.one<{ id: string }>("UPDATE config_promotion SET status = 'withdrawn', decided_at = now() WHERE id = $1 AND source_tenant_id = $2 AND status = 'pending' AND requested_by_subject = $3 RETURNING id", [id, sandboxId, subject]);
      if (!r) throw conflict('not_withdrawable', 'Only your own pending promotion can be withdrawn');
      return { id, status: 'withdrawn' };
    });
  }

  // ---------- decisions (in production) ----------

  list(q: Tx, status?: string) {
    return q.query(`SELECT ${PROMO_COLS} FROM config_promotion WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC LIMIT 200`, [status ?? null]);
  }

  /** The request, with a fresh preview against production as it is now. */
  async get(q: Tx, id: string) {
    const r = await q.one<Promotion>(`SELECT ${PROMO_COLS}, bundle FROM config_promotion WHERE id = $1`, [id]);
    if (!r) throw notFound('Promotion');
    const { bundle, ...rest } = r;
    if (r.status !== 'pending') return { ...rest, current: null, changedSinceRequest: false };
    const now = await this.transport.import(q, SYSTEM, { bundle: bundleSchema.parse(bundle), dryRun: true });
    return { ...rest, current: { summary: now.summary, changes: now.changes }, changedSinceRequest: canonicalJson(now.summary) !== canonicalJson(r.preview.summary) };
  }

  async decide(q: Tx, user: string, id: string, input: z.infer<typeof promotionDecision>) {
    const r = await q.one<Promotion>(`SELECT ${PROMO_COLS}, bundle FROM config_promotion WHERE id = $1 FOR UPDATE`, [id]);
    if (!r) throw notFound('Promotion');
    if (r.status !== 'pending') throw conflict('already_decided', `This promotion is ${r.status}`);
    if (new Date(r.expiresAt).getTime() < Date.now()) throw conflict('expired', 'This promotion expired; request it again from the sandbox');
    const me = (await q.one<{ idpSubject: string }>('SELECT idp_subject FROM app_user WHERE id = $1', [user]))!;
    // The same person, signed in to both tenants, cannot request and apply a change.
    if (me.idpSubject === r.requestedBySubject) throw new ApiError(403, 'segregation_of_duties', 'The person who requested a promotion cannot also apply it');
    let result: unknown = null;
    if (input.decision === 'reject') {
      if (!input.comment) throw badRequest('comment_required', 'Say why the promotion is rejected');
    } else {
      const bundle = bundleSchema.parse(r.bundle);
      const now = await this.transport.import(q, user, { bundle, dryRun: true });
      if (canonicalJson(now.summary) !== canonicalJson(r.preview.summary) && !input.acknowledgeChanges) {
        throw conflict('preview_changed', 'Production changed since this was requested; review the current preview and confirm with acknowledgeChanges');
      }
      result = (await this.transport.import(q, user, { bundle, dryRun: false })).summary;
    }
    const status = input.decision === 'apply' ? 'applied' : 'rejected';
    await q.query('UPDATE config_promotion SET status = $2, decided_by = $3, decided_at = now(), decision_comment = $4, result = $5 WHERE id = $1', [id, status, user, input.comment ?? null, result === null ? null : JSON.stringify(result)]);
    await this.events.record(q, 'config.promotion_decided', { promotionId: id, status, source: r.sourceCode });
    return { id, status, result };
  }

  /** Daily: requests nobody decided on within two weeks expire. */
  async expireAll() {
    const tenants = await this.db.global((g) => g.query<{ id: string }>("SELECT id FROM tenant WHERE status = 'active' AND move_state IS NULL AND kind = 'production'"));
    let expired = 0;
    for (const t of tenants) {
      expired += (await this.db.txAs(t.id, null, (q) => q.query("UPDATE config_promotion SET status = 'expired' WHERE status = 'pending' AND expires_at < now() RETURNING id"))).length;
    }
    return { expired };
  }
}
