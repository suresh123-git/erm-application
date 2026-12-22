import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { conflict, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { Tx } from '../database/db.service.js';
import { AuthzService } from '../iam/authz.service.js';
import { NotificationService } from '../notifications/notifications.js';
import { VendorService } from './vendors.service.js';

const KIND_LABEL = { security_rating: 'security rating change', breach: 'reported breach', adverse_media: 'adverse media', sanctions: 'sanctions match', financial: 'financial distress' } as const;

/**
 * Signals from external monitoring (TPR-07): security-rating services, breach and adverse-media
 * feeds, sanctions screening and credit alerts. The feed matches vendors by our vendor number or
 * by web domain, so any provider can be connected through a small adapter or a scheduled export.
 */
export const signalIngest = z.object({
  source: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/),
  /** A security rating at or below this (on the provider's scale) counts as a high-severity signal. */
  ratingThreshold: z.number().min(0).max(1000).optional(),
  signals: z.array(z.object({
    externalId: z.string().min(1).max(500),
    vendorNo: z.string().max(40).optional(),
    domain: z.string().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/).max(253).optional(),
    kind: z.enum(['security_rating', 'breach', 'adverse_media', 'sanctions', 'financial']),
    severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
    score: z.number().min(0).max(1000).optional(),
    title: z.string().trim().min(3).max(500),
    url: z.string().url().max(1000).optional(),
    observedAt: z.iso.datetime({ offset: true }),
  }).refine((s) => s.vendorNo || s.domain, { message: 'each signal needs vendorNo or domain' })).max(5000),
});

const host = (url: string | null) => {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

@Injectable()
export class VendorMonitoringService {
  constructor(
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly notifications: NotificationService,
    private readonly vendors: VendorService,
  ) {}

  async ingest(q: Tx, actor: string, input: z.infer<typeof signalIngest>) {
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE');
    const all = await q.query<{ id: string; vendorNo: string; name: string; website: string | null; ownerId: string; status: string }>("SELECT id, vendor_no, name, website, owner_id, status FROM vendor WHERE status <> 'exited'");
    const byNo = new Map(all.map((v) => [v.vendorNo, v]));
    const byDomain = new Map(all.flatMap((v) => { const h = host(v.website); return h ? [[h, v] as const] : []; }));
    const stats = { source: input.source, received: input.signals.length, recorded: 0, duplicates: 0, unmatched: [] as string[], escalated: 0 };
    for (const s of input.signals) {
      const v = (s.vendorNo && byNo.get(s.vendorNo)) || (s.domain && (byDomain.get(s.domain) ?? byDomain.get(s.domain.replace(/^www\./, '')))) || null;
      if (!v) {
        stats.unmatched.push(s.vendorNo ?? s.domain!);
        continue;
      }
      let severity = s.severity ?? (s.kind === 'sanctions' ? 'critical' : s.kind === 'breach' ? 'high' : 'medium');
      if (s.kind === 'security_rating' && input.ratingThreshold !== undefined && s.score !== undefined && s.score <= input.ratingThreshold && !['critical', 'high'].includes(severity)) severity = 'high';
      const row = await q.one('INSERT INTO vendor_signal (tenant_id, id, vendor_id, source, external_id, kind, severity, score, title, url, observed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (tenant_id, source, external_id) DO NOTHING RETURNING id', [
        q.tenantId, newId(), v.id, input.source, s.externalId, s.kind, severity, s.score ?? null, s.title, s.url ?? null, s.observedAt,
      ]);
      if (!row) {
        stats.duplicates++;
        continue;
      }
      stats.recorded++;
      // A serious signal brings the next review forward to today, so the reassessment reminder picks it up.
      if (['critical', 'high'].includes(severity) && v.status !== 'prospective') {
        await q.query('UPDATE vendor SET next_review_on = least(coalesce(next_review_on, current_date), current_date) WHERE id = $1', [v.id]);
        await this.notifications.notify(q, [v.ownerId], 'vendor.signal', { vendorId: v.id, vendorName: v.name, kindLabel: KIND_LABEL[s.kind], title: s.title, severity });
        stats.escalated++;
      }
    }
    stats.unmatched = [...new Set(stats.unmatched)].sort();
    await this.audit.record(q, { objectType: 'VENDOR_SIGNALS', objectId: newId(), action: 'create', after: stats });
    return stats;
  }

  async list(q: Tx, user: string, vendorId: string) {
    await this.vendors.get(q, user, vendorId);
    return q.query('SELECT id, source, kind, severity, score::float8, title, url, observed_at, acknowledged_by, acknowledged_at FROM vendor_signal WHERE vendor_id = $1 ORDER BY observed_at DESC LIMIT 500', [vendorId]);
  }

  async acknowledge(q: Tx, actor: string, vendorId: string, signalId: string) {
    const v = await this.vendors.get(q, actor, vendorId);
    await this.authz.assert(q, actor, 'VENDOR', 'CHANGE', { orgUnitId: v.orgUnitId });
    const s = await q.one<{ acknowledgedAt: Date | null }>('SELECT acknowledged_at FROM vendor_signal WHERE id = $1 AND vendor_id = $2', [signalId, vendorId]);
    if (!s) throw notFound('Signal');
    if (s.acknowledgedAt) throw conflict('already_acknowledged', 'This signal was already acknowledged');
    await q.query('UPDATE vendor_signal SET acknowledged_by = $2, acknowledged_at = now() WHERE id = $1', [signalId, actor]);
    await this.audit.record(q, { objectType: 'VENDOR', objectId: vendorId, action: 'update', before: null, after: { signalAcknowledged: signalId } });
    return { acknowledged: true };
  }
}
