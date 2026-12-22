import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomFieldService, NumberRangeService } from '../src/customizing/customizing.js';
import { Db } from '../src/database/db.service.js';
import { newTenant, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'cfg');
});
afterAll(() => t.close());

describe('number ranges', () => {
  it('hands out unique, gap-free numbers under concurrency', async () => {
    await t.http.put('/v1/config/number-ranges/RISK').set(ten.auth()).send({ prefix: 'R-', padding: 6 }).expect(200);
    const db = t.app.get(Db);
    const ranges = t.app.get(NumberRangeService);
    const numbers = await Promise.all(Array.from({ length: 20 }, () => db.txAs(ten.tenantId, ten.adminUserId, (q) => ranges.next(q, 'RISK'))));
    expect(new Set(numbers).size).toBe(20);
    expect([...numbers].sort()[0]).toBe('R-000001');
    expect([...numbers].sort()[19]).toBe('R-000020');
  });

  it('never moves backwards', async () => {
    const res = await t.http.put('/v1/config/number-ranges/RISK').set(ten.auth()).send({ prefix: 'R-', nextValue: 5 }).expect(400);
    expect(res.body.code).toBe('number_range_backwards');
  });
});

describe('custom fields and metadata', () => {
  it('serves standard and custom fields for a form', async () => {
    await t.http.post('/v1/config/custom-fields').set(ten.auth()).send({ objectType: 'USER', key: 'cost_centre', label: 'Cost centre', dataType: 'select', options: ['CC1', 'CC2'], required: true }).expect(201);
    await t.http.post('/v1/config/custom-fields').set(ten.auth()).send({ objectType: 'USER', key: 'bad', label: 'Bad', dataType: 'select' }).expect(400);
    const res = await t.http.get('/v1/metadata/USER').set(ten.auth()).expect(200);
    expect(res.body.fields.map((f: { key: string }) => f.key)).toContain('email');
    expect(res.body.customFields).toEqual([{ key: 'cost_centre', label: 'Cost centre', dataType: 'select', required: true, options: ['CC1', 'CC2'] }]);
    await t.http.get('/v1/metadata/NOTHING').set(ten.auth()).expect(404);
  });

  it('validates stored values against the definitions', async () => {
    const db = t.app.get(Db);
    const fields = t.app.get(CustomFieldService);
    await expect(db.txAs(ten.tenantId, ten.adminUserId, (q) => fields.assertValid(q, 'USER', { cost_centre: 'CC9' }))).rejects.toMatchObject({ code: 'validation_failed' });
    await db.txAs(ten.tenantId, ten.adminUserId, (q) => fields.assertValid(q, 'USER', { cost_centre: 'CC1' }));
  });
});

describe('idempotency keys', () => {
  it('replays the first response for a retried POST and rejects a reused key with a different body', async () => {
    const body = { parentId: ten.rootOrgUnitId, code: 'IDEM', name: 'Idem', type: 'site' };
    const first = await t.http.post('/v1/org-units').set(ten.auth()).set('idempotency-key', 'create-idem-0001').send(body).expect(201);
    const again = await t.http.post('/v1/org-units').set(ten.auth()).set('idempotency-key', 'create-idem-0001').send(body).expect(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.id).toBe(first.body.id);
    await t.http.post('/v1/org-units').set(ten.auth()).set('idempotency-key', 'create-idem-0001').send({ ...body, code: 'OTHER' }).expect(422);
  });

  it('frees the key when the request fails, so the client can retry', async () => {
    const body = { parentId: ten.rootOrgUnitId, code: 'IDEM', name: 'Duplicate code', type: 'site' };
    await t.http.post('/v1/org-units').set(ten.auth()).set('idempotency-key', 'create-dup-00001').send(body).expect(409);
    await t.http.post('/v1/org-units').set(ten.auth()).set('idempotency-key', 'create-dup-00001').send({ ...body, code: 'IDEM2' }).expect(201);
  });
});

describe('hostile input found by the DAST scan', () => {
  it('answers NUL bytes and other unstorable input with 400, not 500', async () => {
    const t2 = await startApp();
    try {
      const ten = await newTenant(t2, 'nul');
      await t2.http.get(`/v1/risks/duplicates?title=${encodeURIComponent('\'"\u0000<script>alert(1);</script>')}`).set(ten.auth()).expect(400);
      const r = await t2.http.post('/v1/saved-views').set(ten.auth()).send({ name: 'View\u0000', query: { q: 'a\u0000b' } }).expect(400);
      expect(r.body.code).toBe('invalid_input');
    } finally {
      await t2.close();
    }
  });
});
