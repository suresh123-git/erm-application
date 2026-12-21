import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnchorService } from '../src/audit/anchor.service.js';
import { APP_CONFIG, type AppConfig } from '../src/common/config.js';
import { asApp, newTenant, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'aud');
});
afterAll(() => t.close());

describe('change documents', () => {
  it('records who changed which field from what to what', async () => {
    const ou = await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'OPS', name: 'Ops', type: 'business_unit' }).expect(201);
    await t.http.patch(`/v1/org-units/${ou.body.id}`).set(ten.auth()).set('if-match', '"1"').send({ name: 'Operations' }).expect(200);
    const res = await t.http.get(`/v1/audit/history/ORG_UNIT/${ou.body.id}`).set(ten.auth()).expect(200);
    expect(res.body.map((h: { action: string }) => h.action)).toEqual(['create', 'update']);
    expect(res.body[1]).toMatchObject({ actorId: ten.adminUserId, items: [{ fieldName: 'name', oldValue: 'Ops', newValue: 'Operations' }] });
    expect(res.body[1].requestId).toBeTruthy();
  });

  it('writes nothing for an update that changes nothing', async () => {
    const before = await t.http.get(`/v1/audit/history/USER/${ten.adminUserId}`).set(ten.auth()).expect(200);
    await t.http.patch(`/v1/users/${ten.adminUserId}`).set(ten.auth()).set('if-match', '"1"').send({ name: 'Admin' }).expect(200);
    const after = await t.http.get(`/v1/audit/history/USER/${ten.adminUserId}`).set(ten.auth()).expect(200);
    expect(after.body).toHaveLength(before.body.length);
  });

  it('cannot be changed or deleted by the application role', async () => {
    await expect(asApp(ten.tenantId, (c) => c.query("UPDATE change_log SET action = 'delete'"))).rejects.toThrow(/permission denied/);
    await expect(asApp(ten.tenantId, (c) => c.query('DELETE FROM change_log_item'))).rejects.toThrow(/permission denied/);
  });

  it('is append-only even for the schema owner', async () => {
    await expect(t.owner.query("UPDATE change_log SET action = 'delete' WHERE tenant_id = $1", [ten.tenantId])).rejects.toThrow(/append-only/);
  });
});

describe('hash chain', () => {
  it('verifies an untouched chain and anchors its head', async () => {
    const res = await t.http.post('/v1/audit/verify').set(ten.auth()).expect(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(res.body.checked).toBeGreaterThan(5);

    const anchors = t.app.get(AnchorService);
    expect(await anchors.anchorTenant(ten.tenantId, '2026-01-01')).toBe(true);
    expect(await anchors.anchorTenant(ten.tenantId, '2026-01-01')).toBe(false);
    const row = await asApp(ten.tenantId, async (c) => (await c.query('SELECT storage_key, chain_head_hash FROM ledger_anchor')).rows[0]);
    const dir = t.app.get<AppConfig>(APP_CONFIG).ANCHOR_DIR;
    expect(JSON.parse(readFileSync(`${dir}/${row.storage_key}`, 'utf8')).chainHeadHash).toBe(row.chain_head_hash);
  });

  it('detects tampering with a past entry', async () => {
    // Simulate an attacker with database owner access who disables the guard trigger.
    const c = await t.owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE change_log_item DISABLE TRIGGER change_log_item_append_only');
      await c.query(
        `UPDATE change_log_item SET new_value = 'Tampered'
          WHERE tenant_id = $1 AND field_name = 'name' AND new_value = 'Operations'`,
        [ten.tenantId],
      );
      await c.query('ALTER TABLE change_log_item ENABLE TRIGGER change_log_item_append_only');
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const res = await t.http.post('/v1/audit/verify').set(ten.auth()).expect(200);
    expect(res.body).toMatchObject({ ok: false, reason: 'hash_mismatch' });
    // The nightly job refuses to anchor a broken chain.
    expect(await t.app.get(AnchorService).anchorTenant(ten.tenantId, '2026-01-02')).toBe(false);
    const events = await t.http.get('/v1/security-events').set(ten.auth()).expect(200);
    expect(events.body.items[0].eventType).toBe('audit.chain_broken');
  });
});
