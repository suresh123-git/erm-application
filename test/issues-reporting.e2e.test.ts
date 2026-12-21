import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import { ReportingService } from '../src/reporting/reporting.service.js';
import { activeRisk, approve, approvedAssessment, asApp, assign, controlWorld, newUser, roleId, startApp, type ControlWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let risk: { id: string; riskNo: string };
let cro: { id: string; token: string };
let board: { id: string; token: string };
let auditor: { id: string; token: string };

const binary = (res: import('superagent').Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

beforeAll(async () => {
  t = await startApp();
  w = await controlWorld(t, 'rpt');
  cro = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Cro');
  board = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Director');
  auditor = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Auditor');
  await assign(t, w.ten, cro.id, await roleId(t, w.ten, 'CRO'), w.ten.rootOrgUnitId);
  await assign(t, w.ten, board.id, await roleId(t, w.ten, 'BOARD_MEMBER'), w.ten.rootOrgUnitId);
  await assign(t, w.ten, auditor.id, await roleId(t, w.ten, 'AUDITOR'), w.ten.rootOrgUnitId);
  risk = await activeRisk(t, w, 'Key supplier insolvency');
  await approvedAssessment(t, w, risk.id, 'inherent', 5, 5);
  await approvedAssessment(t, w, risk.id, 'residual', 4, 5);
});
afterAll(() => t.close());

describe('issue remediation and validation', () => {
  let issue: string;
  const detail = async () => (await t.http.get(`/v1/issues/${issue}`).set(w.ten.auth(w.owner.token)).expect(200)).body;

  it('tracks remediation actions and refuses validation while any are open', async () => {
    const res = await t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: 'Supplier due diligence incomplete', severity: 'high', orgUnitId: w.fin, ownerId: w.owner.id, dueDate: '2027-01-31' }).expect(201);
    issue = res.body.id;
    const r = await t.http.post(`/v1/issues/${issue}/remediation`).set(w.ten.auth(w.owner.token)).send({ title: 'Collect financials for top 20 suppliers', ownerId: w.owner.id, dueDate: '2027-01-15', evidenceRequired: false }).expect(201);
    expect(r.body.issue.status).toBe('in_progress');
    expect(r.body.actions).toEqual([expect.objectContaining({ actionNo: 'A-000001', status: 'open' })]);
    const v = await t.http.post(`/v1/issues/${issue}/validation-request`).set(w.ten.auth(w.owner.token)).send({ note: 'Done' }).expect(409);
    expect(v.body.detail).toMatch(/still open/);
    await t.http.patch(`/v1/action-plans/${r.body.actions[0].id}`).set(w.ten.auth(w.owner.token)).set('if-match', '"1"').send({ status: 'done', completionNote: 'Collected' }).expect(200);
  });

  it('needs an independent validator; the requester and owner cannot close it', async () => {
    let d = (await t.http.post(`/v1/issues/${issue}/validation-request`).set(w.ten.auth(w.manager.token)).send({ note: 'Financials reviewed for all 20' }).expect(200)).body;
    expect(d.issue.status).toBe('pending_validation');
    await t.http.patch(`/v1/issues/${issue}`).set(w.ten.auth(w.owner.token)).set('if-match', `"${d.issue.version}"`).send({ title: 'Edited' }).expect(412);
    await t.http.post(`/v1/issues/${issue}/validation`).set(w.ten.auth(w.owner.token)).send({ decision: 'close', note: 'Mine' }).expect(403);
    const sod = await t.http.post(`/v1/issues/${issue}/validation`).set(w.ten.auth(w.manager.token)).send({ decision: 'close', note: 'Looks fine' }).expect(403);
    expect(sod.body.detail).toMatch(/Segregation of duties/);
    d = (await t.http.post(`/v1/issues/${issue}/validation`).set(w.ten.auth(w.officer.token)).send({ decision: 'reopen', note: 'Two suppliers missing audited accounts' }).expect(200)).body;
    expect(d.issue.status).toBe('in_progress');
    await t.http.post(`/v1/issues/${issue}/validation-request`).set(w.ten.auth(w.owner.token)).send({ note: 'Missing accounts obtained' }).expect(200);
    d = (await t.http.post(`/v1/issues/${issue}/validation`).set(w.ten.auth(w.officer.token)).send({ decision: 'close', note: 'Verified sample of 5' }).expect(200)).body;
    expect(d.issue).toMatchObject({ status: 'closed', validatedBy: w.officer.id });
    await t.http.post(`/v1/issues/${issue}/remediation`).set(w.ten.auth(w.owner.token)).send({ title: 'Late', ownerId: w.owner.id, dueDate: '2027-02-01' }).expect(409);
  });

  it('approves due-date extensions only from someone other than the requester or owner', async () => {
    const res = await t.http.post('/v1/issues').set(w.ten.auth(w.manager.token)).send({ title: 'Contract register gaps', severity: 'medium', orgUnitId: w.fin, ownerId: w.owner.id, dueDate: '2027-01-31' }).expect(201);
    const id = res.body.id;
    await t.http.post(`/v1/issues/${id}/extensions`).set(w.ten.auth(w.owner.token)).send({ newDue: '2027-01-15', reason: 'Earlier is not an extension' }).expect(400);
    const e = await t.http.post(`/v1/issues/${id}/extensions`).set(w.ten.auth(w.owner.token)).send({ newDue: '2027-03-31', reason: 'Legal review of 40 contracts takes longer' }).expect(201);
    await t.http.post(`/v1/issues/${id}/extensions`).set(w.ten.auth(w.owner.token)).send({ newDue: '2027-04-30', reason: 'Second request while pending' }).expect(409);
    const ext = e.body.extensions[0].id;
    await t.http.post(`/v1/issues/${id}/extensions/${ext}/decision`).set(w.ten.auth(w.owner.token)).send({ decision: 'approve' }).expect(403);
    const ok = await t.http.post(`/v1/issues/${id}/extensions/${ext}/decision`).set(w.ten.auth(w.manager.token)).send({ decision: 'approve' }).expect(200);
    expect(String(ok.body.issue.dueDate).slice(0, 10)).toBe('2027-03-31');
    expect(ok.body.extensions[0]).toMatchObject({ status: 'approved', decidedBy: w.manager.id });
  });

  it('reports open issues by age bucket within scope', async () => {
    const a = await t.http.get('/v1/issues/ageing').set(w.ten.auth(w.manager.token)).expect(200);
    expect(a.body.total).toBeGreaterThanOrEqual(1);
    expect(a.body.buckets.map((b: { bucket: string }) => b.bucket)).toEqual(['0-30', '31-90', '91-180', '180+']);
    const hr = await t.http.get('/v1/issues/ageing').set(w.ten.auth(w.hrOwner.token)).expect(200);
    expect(hr.body.total).toBe(0);
  });
});

describe('heatmap and dashboards', () => {
  it('places risks on the grid with drill-down, limited to what the user can see', async () => {
    const h = await t.http.get('/v1/reports/heatmap?scoreType=residual').set(w.ten.auth(w.manager.token)).expect(200);
    expect(h.body).toMatchObject({ likelihoodLevels: 5, impactLevels: 5, total: 1, unplotted: 0, cells: [{ likelihood: 4, impact: 5, count: 1, band: 'CRITICAL' }] });
    const inh = await t.http.get('/v1/reports/heatmap?scoreType=inherent').set(w.ten.auth(w.manager.token)).expect(200);
    expect(inh.body.cells).toEqual([expect.objectContaining({ likelihood: 5, impact: 5 })]);
    const cell = await t.http.get('/v1/reports/heatmap/cell?scoreType=residual&likelihood=4&impact=5').set(w.ten.auth(w.manager.token)).expect(200);
    expect(cell.body).toEqual([expect.objectContaining({ riskNo: risk.riskNo })]);
    const hr = await t.http.get('/v1/reports/heatmap').set(w.ten.auth(w.hrOwner.token)).expect(200);
    expect(hr.body.total).toBe(0);
    await t.http.get(`/v1/reports/heatmap?orgUnitId=${w.hr}`).set(w.ten.auth(w.manager.token)).expect(200).expect((r) => expect(r.body.total).toBe(0));
  });

  it('serves role dashboards', async () => {
    const c = await t.http.get('/v1/dashboards/cro').set(w.ten.auth(cro.token)).expect(200);
    expect(c.body.risksByResidualBand).toEqual({ CRITICAL: 1 });
    expect(c.body.topRisks[0]).toMatchObject({ riskNo: risk.riskNo, residualBand: 'CRITICAL' });
    await t.http.get('/v1/dashboards/cro').set(w.ten.auth(board.token)).expect(403);
    const o = await t.http.get('/v1/dashboards/risk-owner').set(w.ten.auth(w.owner.token)).expect(200);
    expect(o.body.risks).toEqual([expect.objectContaining({ riskNo: risk.riskNo })]);
    const co = await t.http.get('/v1/dashboards/control-owner').set(w.ten.auth(w.owner.token)).expect(200);
    expect(co.body.period).toMatch(/^\d{4}-Q[1-4]$/);
    await t.http.get('/v1/dashboards/auditor').set(w.ten.auth(w.owner.token)).expect(403);
    const a = await t.http.get('/v1/dashboards/auditor').set(w.ten.auth(auditor.token)).expect(200);
    expect(a.body.changesLast30Days.length).toBeGreaterThan(0);
  });
});

describe('exports', () => {
  it('exports xlsx and pdf for users allowed to export, and logs each export', async () => {
    const x = await t.http.get('/v1/reports/exports/risk_register/xlsx').set(w.ten.auth(w.manager.token)).buffer(true).parse(binary).expect(200);
    expect(x.headers['content-type']).toMatch(/spreadsheetml/);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const p = await t.http.get('/v1/reports/exports/issues/pdf').set(w.ten.auth(w.manager.token)).buffer(true).parse(binary).expect(200);
    expect((p.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    await t.http.get('/v1/reports/exports/risk_register/xlsx').set(w.ten.auth(w.owner.token)).expect(403);
    await t.http.get('/v1/reports/exports/payroll/xlsx').set(w.ten.auth(w.manager.token)).expect(400);
    const n = await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => q.query<{ n: number }>("SELECT count(*)::int AS n FROM security_event WHERE event_type = 'report.exported'"));
    expect(n[0]!.n).toBe(2);
  });

  it('builds scheduled exports per recipient with their own visibility', async () => {
    await t.http.post('/v1/reports/export-schedules').set(w.ten.auth(w.manager.token)).send({ exportType: 'risk_register', frequency: 'weekly', recipients: ['00000000-0000-7000-8000-000000000000'] }).expect(400);
    await t.http.post('/v1/reports/export-schedules').set(w.ten.auth(w.manager.token)).send({ exportType: 'risk_register', frequency: 'weekly', recipients: [w.owner.id, w.hrOwner.id, board.id] }).expect(201);
    const svc = t.app.get(ReportingService);
    const run = await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => svc.runSchedules(q, '2026-12-21'));
    expect(run).toEqual({ schedules: 1, files: 2 }); // the board member cannot see risks, so gets nothing
    expect(await t.app.get(Db).txAs(w.ten.tenantId, null, (q) => svc.runSchedules(q, '2026-12-23'))).toEqual({ schedules: 0, files: 0 });
    const payload = async (tk: string) => (await t.http.get('/v1/notifications').set(w.ten.auth(tk)).expect(200)).body.items.find((n: { templateCode: string }) => n.templateCode === 'report.export_ready').payload;
    const mine = await payload(w.owner.token);
    const theirs = await payload(w.hrOwner.token);
    expect(mine.rows).toBe(1);
    expect(theirs.rows).toBe(0);
    await t.http.get(`/v1/reports/export-files/${mine.exportFileId}`).set(w.ten.auth(w.owner.token)).buffer(true).parse(binary).expect(200);
    await t.http.get(`/v1/reports/export-files/${mine.exportFileId}`).set(w.ten.auth(w.hrOwner.token)).expect(404);
  });
});

describe('board packs', () => {
  let pack: { id: string; contentSha256: string };

  it('freezes figures, requires full commentary and CRO approval, then releases to the board', async () => {
    await t.http.post('/v1/board-packs').set(w.ten.auth(w.owner.token)).send({ period: '2026-Q4' }).expect(403);
    const c = await t.http.post('/v1/board-packs').set(w.ten.auth(w.manager.token)).send({ period: '2026-Q4' }).expect(201);
    pack = c.body;
    // Indian tenants use an April fiscal year: Q4 of FY 2026-27 is January to March 2027.
    expect(c.body).toMatchObject({ status: 'draft', period: '2026-Q4', data: { from: '2027-01-01', to: '2027-03-31' } });
    expect(c.body.data.risks.top[0]).toMatchObject({ riskNo: risk.riskNo });
    expect(c.body.contentSha256).toMatch(/^[0-9a-f]{64}$/);

    const s = await t.http.post(`/v1/board-packs/${pack.id}/submit`).set(w.ten.auth(w.manager.token)).expect(409);
    expect(s.body.detail).toMatch(/summary/);
    const cur = await t.http.get(`/v1/board-packs/${pack.id}`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(cur.body.integrity).toBe('verified');
    const text = Object.fromEntries(['summary', 'risks', 'appetite', 'controls', 'incidents', 'issues', 'outlook'].map((k) => [k, `Commentary on ${k}`]));
    await t.http.patch(`/v1/board-packs/${pack.id}/commentary`).set(w.ten.auth(w.manager.token)).set('if-match', String(cur.headers.etag)).send(text).expect(200);
    const sub = await t.http.post(`/v1/board-packs/${pack.id}/submit`).set(w.ten.auth(w.manager.token)).expect(200);
    expect(sub.body.status).toBe('in_review');

    await t.http.get(`/v1/board-packs/${pack.id}`).set(w.ten.auth(board.token)).expect(404);
    await expect(approve(t, w, w.manager.token, pack.id)).rejects.toThrow(/no open step/);
    await approve(t, w, cro.token, pack.id);
    await t.http.post(`/v1/board-packs/${pack.id}/release`).set(w.ten.auth(w.manager.token)).expect(403);
    const rel = await t.http.post(`/v1/board-packs/${pack.id}/release`).set(w.ten.auth(cro.token)).expect(200);
    expect(rel.body).toMatchObject({ status: 'released', approvedBy: cro.id });

    const list = await t.http.get('/v1/board-packs').set(w.ten.auth(board.token)).expect(200);
    expect(list.body).toEqual([expect.objectContaining({ id: pack.id, status: 'released' })]);
    const read = await t.http.get(`/v1/board-packs/${pack.id}`).set(w.ten.auth(board.token)).expect(200);
    expect(read.body).toMatchObject({ integrity: 'verified', contentSha256: pack.contentSha256 });
    const pdf = await t.http.get(`/v1/board-packs/${pack.id}/pdf`).set(w.ten.auth(board.token)).buffer(true).parse(binary).expect(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const notes = await t.http.get('/v1/notifications').set(w.ten.auth(board.token)).expect(200);
    expect(notes.body.items.some((n: { templateCode: string }) => n.templateCode === 'board_pack.released')).toBe(true);
  });

  it('keeps released packs immutable and one per period', async () => {
    const cur = await t.http.get(`/v1/board-packs/${pack.id}`).set(w.ten.auth(w.manager.token)).expect(200);
    await t.http.patch(`/v1/board-packs/${pack.id}/commentary`).set(w.ten.auth(w.manager.token)).set('if-match', String(cur.headers.etag)).send({ outlook: 'Rewrite' }).expect(409);
    await t.http.post('/v1/board-packs').set(w.ten.auth(w.manager.token)).send({ period: '2026-Q4' }).expect(409);
    await expect(asApp(w.ten.tenantId, (c) => c.query(`UPDATE report_snapshot SET data = '{}' WHERE id = $1`, [pack.id]))).rejects.toThrow(/frozen/);
    await expect(asApp(w.ten.tenantId, (c) => c.query('DELETE FROM report_snapshot WHERE id = $1', [pack.id]))).rejects.toThrow();
  });
});
