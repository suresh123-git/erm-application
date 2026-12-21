import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Tx } from '../database/db.service.js';
import { RiskService } from './risks.service.js';

export const templateCreate = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
  title: z.string().trim().min(3).max(300),
  description: z.string().max(8000).optional(),
  categoryId: z.string().uuid(),
  defaultDrivers: z.array(z.string().trim().min(1).max(1000)).max(50).default([]),
  defaultImpacts: z.array(z.string().trim().min(1).max(1000)).max(50).default([]),
});
export const distributeInput = z.object({ targets: z.array(z.object({ orgUnitId: z.string().uuid(), ownerId: z.string().uuid() })).min(1).max(200) });
export const savedViewInput = z.object({ name: z.string().trim().min(1).max(100), query: z.record(z.string(), z.unknown()), shared: z.boolean().default(false) });

/** Central risk templates (SAP's "central risk"): defined once, distributed as draft risks to many org units. */
@Injectable()
export class TemplateService {
  constructor(
    private readonly audit: AuditService,
    private readonly risks: RiskService,
  ) {}

  list(q: Tx) {
    return q.query('SELECT id, code, title, description, category_id, default_drivers, default_impacts, active, version FROM risk_template ORDER BY code');
  }

  async create(q: Tx, input: z.infer<typeof templateCreate>) {
    if (!(await q.one('SELECT 1 FROM risk_category WHERE id = $1 AND active', [input.categoryId]))) throw badRequest('invalid_category', 'The category does not exist');
    const id = newId();
    await q.query(
      `INSERT INTO risk_template (tenant_id, id, code, title, description, category_id, default_drivers, default_impacts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [q.tenantId, id, input.code, input.title, input.description ?? null, input.categoryId, JSON.stringify(input.defaultDrivers), JSON.stringify(input.defaultImpacts)],
    );
    await this.audit.record(q, { objectType: 'RISK_TEMPLATE', objectId: id, action: 'create', after: { ...input } });
    return (await this.list(q)).find((t) => (t as { id: string }).id === id);
  }

  /** Creates one draft risk per target; each target is checked with the caller's own permissions. */
  async distribute(q: Tx, actor: string, id: string, input: z.infer<typeof distributeInput>) {
    const t = await q.one<{ title: string; description: string | null; categoryId: string; defaultDrivers: string[]; defaultImpacts: string[] }>(
      'SELECT title, description, category_id, default_drivers, default_impacts FROM risk_template WHERE id = $1 AND active',
      [id],
    );
    if (!t) throw notFound('Risk template');
    const created = [];
    for (const target of input.targets) {
      const risk = await this.risks.create(q, actor, {
        title: t.title,
        ...(t.description ? { description: t.description } : {}),
        orgUnitId: target.orgUnitId,
        categoryId: t.categoryId,
        ownerId: target.ownerId,
        templateId: id,
        drivers: t.defaultDrivers.map((description) => ({ driverCategoryId: null, description })),
        impacts: t.defaultImpacts.map((description) => ({ impactCategoryId: null, description })),
        objectiveIds: [],
        ext: {},
      });
      created.push({ id: risk.id, riskNo: risk.riskNo, orgUnitId: target.orgUnitId });
    }
    return { created };
  }
}

@Injectable()
export class SavedViewService {
  list(q: Tx, user: string, objectType: string) {
    return q.query('SELECT id, user_id, name, query, shared, created_at FROM saved_view WHERE object_type = $2 AND (user_id = $1 OR shared) ORDER BY name', [user, objectType]);
  }
  async create(q: Tx, user: string, objectType: string, input: z.infer<typeof savedViewInput>) {
    const id = newId();
    await q.query('INSERT INTO saved_view (tenant_id, id, user_id, object_type, name, query, shared) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      q.tenantId, id, user, objectType, input.name, input.query, input.shared,
    ]);
    return { id, objectType, ...input };
  }
  async remove(q: Tx, user: string, id: string) {
    const r = await q.one('DELETE FROM saved_view WHERE id = $1 AND user_id = $2 RETURNING id', [id, user]);
    if (!r) throw notFound('Saved view');
  }
}
