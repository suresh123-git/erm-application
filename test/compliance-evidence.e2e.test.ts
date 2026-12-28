import { createHash } from 'node:crypto';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG, type AppConfig } from '../src/common/config.js';
import { activeRisk, controlWorld, newControl, startApp, type ControlWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let lodr: { id: string; requirements: { id: string; ref: string }[] };

beforeAll(async () => {
  t = await startApp();
  w = await controlWorld(t, 'cmp');
  const fw = await t.http.get('/v1/frameworks').set(w.ten.auth(w.officer.token)).expect(200);
  const f = fw.body.find((x: { code: string }) => x.code === 'IN_SEBI_LODR_REG21');
  lodr = { id: f.id, requirements: (await t.http.get(`/v1/frameworks/${f.id}/requirements`).set(w.ten.auth(w.officer.token)).expect(200)).body };
});
afterAll(() => t.close());

const coverage = async (frameworkId: string, orgUnitId: string) =>
  (await t.http.get(`/v1/compliance/coverage?frameworkId=${frameworkId}&orgUnitId=${orgUnitId}`).set(w.ten.auth(w.officer.token)).expect(200)).body;

describe('compliance catalog', () => {
  it('ships India and global frameworks, labelled by obligation type and pending legal review', async () => {
    const fw = (await t.http.get('/v1/frameworks').set(w.ten.auth(w.officer.token)).expect(200)).body as { code: string; obligationType: string; reviewStatus: string }[];
    expect(fw.length).toBe(17);
    expect(fw.find((f) => f.code === 'IN_SEBI_LODR_REG21')).toMatchObject({ obligationType: 'LAW', reviewStatus: 'unreviewed' });
    expect(fw.find((f) => f.code === 'IN_RBI_IT_OUTSOURCING_2023')?.obligationType).toBe('DIRECTION');
    expect(fw.find((f) => f.code === 'ISO_27001_2022')?.obligationType).toBe('VOLUNTARY');
    expect(lodr.requirements.map((r) => r.ref)).toEqual(['REG21-1', 'REG21-2', 'REG21-3', 'REG21-4']);
  });

  it('derives applicability from entity types and reports gaps', async () => {
    let c = await coverage(lodr.id, w.fin);
    expect(c.summary.not_applicable).toBe(4);
    const cur = await t.http.get(`/v1/org-units/${w.ten.rootOrgUnitId}`).set(w.ten.auth()).expect(200);
    await t.http.patch(`/v1/org-units/${w.ten.rootOrgUnitId}`).set(w.ten.auth()).set('if-match', String(cur.headers.etag)).send({ entityTypes: ['company', 'listed_entity'] }).expect(200);
    c = await coverage(lodr.id, w.fin);
    expect(c.summary).toMatchObject({ gap: 4, not_applicable: 0 });
    expect(c.items[0].applicabilitySource).toBe('entity_type');
  });

  it('counts a requirement covered only when an effective full-coverage control backs it', async () => {
    const ctl = await newControl(t, w, 'Risk management committee charter and meeting calendar');
    const req = lodr.requirements.find((r) => r.ref === 'REG21-3')!;
    await t.http.put(`/v1/controls/${ctl.id}/requirements/${req.id}`).set(w.ten.auth(w.owner.token)).send({ coverage: 'full' }).expect(403);
    await t.http.put(`/v1/controls/${ctl.id}/requirements/${req.id}`).set(w.ten.auth(w.officer.token)).send({ coverage: 'full', rationale: 'Calendar enforces two meetings within 180 days' }).expect(200);
    const links = await t.http.get(`/v1/controls/${ctl.id}/links`).set(w.ten.auth(w.officer.token)).expect(200);
    expect(links.body.requirements).toEqual([expect.objectContaining({ requirementId: req.id, coverage: 'full' })]);
    let item = (await coverage(lodr.id, w.fin)).items.find((i: { ref: string }) => i.ref === 'REG21-3');
    expect(item.status).toBe('covered_untested');
    const risk = await activeRisk(t, w, 'Risk committee does not meet as required');
    await t.http.put(`/v1/risks/${risk.id}/controls/${ctl.id}`).set(w.ten.auth(w.manager.token)).send({ designRating: 'effective' }).expect(200);
    await t.http.post(`/v1/controls/${ctl.id}/attestations`).set(w.ten.auth(w.owner.token)).send({ period: '2026-H2', result: 'operating' }).expect(201);
    item = (await coverage(lodr.id, w.fin)).items.find((i: { ref: string }) => i.ref === 'REG21-3');
    expect(item).toMatchObject({ status: 'covered', controls: [expect.objectContaining({ controlId: ctl.id, effectiveness: 'effective' })] });
  });

  it('lets an explicit, reasoned decision override derived applicability', async () => {
    const req = lodr.requirements.find((r) => r.ref === 'REG21-2')!;
    await t.http.put('/v1/applicability').set(w.ten.auth(w.officer.token)).send({ requirementId: req.id, orgUnitId: w.ten.rootOrgUnitId, applicable: false, rationale: 'Not in the top 1000 listed entities this year' }).expect(200);
    const item = (await coverage(lodr.id, w.fin)).items.find((i: { ref: string }) => i.ref === 'REG21-2');
    expect(item).toMatchObject({ applicable: false, applicabilitySource: 'decision', status: 'not_applicable' });
    const iso = (await t.http.get('/v1/frameworks').set(w.ten.auth(w.officer.token))).body.find((f: { code: string }) => f.code === 'ISO_27001_2022');
    // Clauses 4-10 and the 93 Annex A controls; the A.5-A.8 group headings are not counted.
    expect((await coverage(iso.id, w.fin)).summary.not_applicable).toBe(100);
  });
});

describe('catalog refresh (CMP-02, CMP-03)', () => {
  const frameworks = async () => (await t.http.get('/v1/frameworks').set(w.ten.auth(w.officer.token)).expect(200)).body as { id: string; code: string; status: string; supersededBy: string | null; checkedOn: string | null }[];
  const reqs = async (id: string) => (await t.http.get(`/v1/frameworks/${id}/requirements`).set(w.ten.auth(w.officer.token)).expect(200)).body;

  it('cites the clause and source for every Indian obligation, and flags what still needs checking', async () => {
    const fw = await frameworks();
    for (const f of fw.filter((x) => x.code.startsWith('IN_') && x.status !== 'superseded' && x.code !== 'IN_COMPANIES_ACT_2013')) {
      const rows = await reqs(f.id);
      const refreshed = rows.filter((r: { citation: string | null }) => r.citation);
      expect(refreshed.length, f.code).toBeGreaterThan(0);
      for (const r of refreshed) expect(r.sourceUrl, `${f.code} ${r.ref}`).toMatch(/^https:\/\/(www\.)?(cert-in\.org\.in|meity\.gov\.in|rbi\.org\.in|sebi\.gov\.in|irdai\.gov\.in)\//);
      expect(f.checkedOn, f.code).toBeTruthy();
    }
    const dpdp = await reqs(fw.find((f) => f.code === 'IN_DPDP_2023')!.id);
    expect(dpdp.find((r: { ref: string }) => r.ref === 'DPDP-R7')).toMatchObject({ citation: expect.stringContaining('Rule 7'), effectiveFrom: '2027-05-13' });
    expect(dpdp.some((r: { verifyNote: string | null }) => r.verifyNote)).toBe(true);
  });

  it('marks repealed RBI and IRDAI texts as superseded, and stops applying them by entity type', async () => {
    const fw = await frameworks();
    expect(fw.find((f) => f.code === 'IN_RBI_IT_GOV_2023')).toMatchObject({ status: 'superseded', supersededBy: 'IN_RBI_CYBER_2026' });
    expect(fw.find((f) => f.code === 'IN_RBI_IT_OUTSOURCING_2023')).toMatchObject({ status: 'superseded', supersededBy: 'IN_RBI_OUTSOURCING_2025' });
    expect(fw.find((f) => f.code === 'IN_IRDAI_ICS_2023')).toMatchObject({ status: 'superseded', supersededBy: 'IN_IRDAI_ICS_2026' });
    await t.http.patch(`/v1/org-units/${w.fin}`).set(w.ten.auth()).set('if-match', String((await t.http.get(`/v1/org-units/${w.fin}`).set(w.ten.auth())).headers.etag)).send({ entityTypes: ['rbi_regulated_entity'] });
    const old = await coverage(fw.find((f) => f.code === 'IN_RBI_IT_GOV_2023')!.id, w.fin);
    expect(old.summary.gap).toBe(0);
    const current = await coverage(fw.find((f) => f.code === 'IN_RBI_CYBER_2026')!.id, w.fin);
    expect(current.items.find((i: { ref: string }) => i.ref === 'CTRRA-V-Z')).toBeTruthy();
    const rules = (await t.http.get('/v1/regulator-rules').set(w.ten.auth()).expect(200)).body;
    expect(rules.find((r: { code: string }) => r.code === 'RBI_CYBER_6H').requirementRef).toBe('IN_RBI_CYBER_2026:CTRRA-V-Z');
  });

  it('keeps structure for licensed standards and loads a tenant\'s own wording only for that tenant', async () => {
    const fw = await frameworks();
    const iso = fw.find((f) => f.code === 'ISO_27001_2022')!;
    const rows = await reqs(iso.id);
    expect(rows.filter((r: { ref: string }) => /^A\.\d\.\d+$/.test(r.ref))).toHaveLength(93);
    expect(rows.every((r: { detail: string | null; licensedText: string | null }) => r.licensedText === null)).toBe(true);
    const text = 'Wording copied from our licensed copy (test fixture, not the standard).';
    const res = await t.http.put(`/v1/frameworks/${iso.id}/texts`).set(w.ten.auth()).send({ source: 'ISO/IEC 27001:2022, licence 0000 (test)', texts: [{ ref: 'A.5.1', text }] }).expect(200);
    expect(res.body).toEqual({ framework: 'ISO_27001_2022', loaded: 1 });
    const mine = (await reqs(iso.id)).find((r: { ref: string }) => r.ref === 'A.5.1');
    expect(mine).toMatchObject({ licensedText: text, licensedTextSource: expect.stringContaining('licence') });
    await t.http.put(`/v1/frameworks/${iso.id}/texts`).set(w.ten.auth()).send({ source: 'x copy', texts: [{ ref: 'A.9.9', text: 'y' }] }).expect(400);
    await t.http.put(`/v1/frameworks/${iso.id}/texts`).set(w.ten.auth(w.owner.token)).send({ source: 'x copy', texts: [{ ref: 'A.5.1', text: 'y' }] }).expect(403);
    const other = await controlWorld(t, 'cmp2');
    const theirs = (await t.http.get(`/v1/frameworks/${iso.id}/requirements`).set(other.ten.auth()).expect(200)).body.find((r: { ref: string }) => r.ref === 'A.5.1');
    expect(theirs.licensedText).toBeNull();
    const nist = await reqs(fw.find((f) => f.code === 'NIST_CSF_2_0')!.id);
    expect(nist.filter((r: { parentId: string | null }) => r.parentId)).toHaveLength(22);
    const coso = await reqs(fw.find((f) => f.code === 'COSO_ERM_2017')!.id);
    expect(coso.filter((r: { ref: string }) => /^P\d+$/.test(r.ref))).toHaveLength(20);
  });
});

describe('evidence', () => {
  let risk: { id: string };
  let docId: string;
  const upload = (token: string, objectId: string, content: string | Buffer, filename = 'evidence.txt', contentType = 'text/plain') =>
    t.http.post('/v1/documents').set(w.ten.auth(token)).field('objectType', 'RISK').field('objectId', objectId).field('title', 'Board minutes extract')
      .attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), { filename, contentType });

  beforeAll(async () => {
    risk = await activeRisk(t, w, 'Evidence-backed risk');
  });

  it('stores files with hashes and versions, and serves them through short-lived signed links', async () => {
    const d = await upload(w.owner.token, risk.id, 'version one').expect(201);
    docId = d.body.id;
    expect(d.body.versions[0]).toMatchObject({ version: 1, sha256: createHash('sha256').update('version one').digest('hex'), scanStatus: 'not_scanned' });
    await t.http.post(`/v1/documents/${docId}/versions`).set(w.ten.auth(w.owner.token)).attach('file', Buffer.from('version two'), { filename: 'evidence-v2.txt', contentType: 'text/plain' }).expect(201);
    const link = await t.http.get(`/v1/documents/${docId}/download-url`).set(w.ten.auth(w.owner.token)).expect(200);
    const file = await t.http.get(link.body.url).expect(200);
    expect(file.text).toBe('version two');
    expect(file.headers['content-disposition']).toContain('evidence-v2.txt');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    const v1 = await t.http.get(`/v1/documents/${docId}/download-url?version=1`).set(w.ten.auth(w.owner.token)).expect(200);
    expect((await t.http.get(v1.body.url).expect(200)).text).toBe('version one');
    await t.http.get(`${link.body.url.slice(0, -3)}abc`).expect(403);
  });

  it('blocks malware and disallowed file types, and records the attempt', async () => {
    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
    const bad = await upload(w.owner.token, risk.id, eicar, 'eicar.txt').expect(422);
    expect(bad.body.code).toBe('malware_detected');
    await upload(w.owner.token, risk.id, 'MZ', 'tool.exe', 'application/x-msdownload').expect(415);
    const events = await t.http.get('/v1/security-events').set(w.ten.auth()).expect(200);
    expect(events.body.items.some((e: { eventType: string }) => e.eventType === 'evidence.malware_blocked')).toBe(true);
  });

  it('keeps evidence inside the org scope', async () => {
    await t.http.get(`/v1/documents/${docId}`).set(w.ten.auth(w.hrOwner.token)).expect(404);
    await upload(w.hrOwner.token, risk.id, 'sneaky').expect(403);
  });

  it('refuses to serve a file whose stored bytes no longer match the hash', async () => {
    const dir = t.app.get<AppConfig>(APP_CONFIG).EVIDENCE_DIR;
    const path = join(dir, w.ten.tenantId, docId, 'v1');
    expect(readdirSync(join(dir, w.ten.tenantId, docId))).toContain('v1');
    writeFileSync(path, 'tampered');
    const link = await t.http.get(`/v1/documents/${docId}/download-url?version=1`).set(w.ten.auth(w.owner.token)).expect(200);
    const res = await t.http.get(link.body.url).expect(500);
    expect(res.body.code).toBe('integrity_failed');
    const events = await t.http.get('/v1/security-events').set(w.ten.auth()).expect(200);
    expect(events.body.items.some((e: { eventType: string }) => e.eventType === 'evidence.integrity_failed')).toBe(true);
  });

  it('honours legal hold and retention before anything is purged', async () => {
    await t.http.post(`/v1/documents/${docId}/legal-hold`).set(w.ten.auth(w.owner.token)).send({ hold: true, reason: 'Litigation notice received' }).expect(403);
    await t.http.post(`/v1/documents/${docId}/legal-hold`).set(w.ten.auth(w.officer.token)).send({ hold: true, reason: 'Litigation notice received' }).expect(200);
    expect((await t.http.delete(`/v1/documents/${docId}`).set(w.ten.auth(w.officer.token)).expect(409)).body.code).toBe('legal_hold');
    await t.http.post(`/v1/documents/${docId}/legal-hold`).set(w.ten.auth(w.officer.token)).send({ hold: false, reason: 'Litigation closed in our favour' }).expect(200);
    expect((await t.http.delete(`/v1/documents/${docId}`).set(w.ten.auth(w.officer.token)).expect(409)).body.code).toBe('retention_active');
    await t.owner.query("UPDATE document SET retention_until = current_date - 1 WHERE id = $1", [docId]);
    await t.http.get('/v1/documents/retention-due').set(w.ten.auth(w.owner.token)).expect(403); // titles of every document were readable by anyone before
    const due = await t.http.get('/v1/documents/retention-due').set(w.ten.auth(w.officer.token)).expect(200);
    expect(due.body.map((d: { id: string }) => d.id)).toContain(docId);
    await t.http.delete(`/v1/documents/${docId}`).set(w.ten.auth(w.officer.token)).expect(204);
    await t.http.get(`/v1/documents/${docId}/download-url`).set(w.ten.auth(w.owner.token)).expect(409);
  });

  it('runs evidence requests with segregation of duties', async () => {
    const ctl = await newControl(t, w, 'Quarterly access review');
    const req = await t.http.post('/v1/evidence-requests').set(w.ten.auth(w.officer.token)).send({
      objectType: 'CONTROL', objectId: ctl.id, title: 'Q4 access review sign-off', assigneeId: w.owner.id, dueDate: '2027-01-15',
    }).expect(201);
    const doc = await t.http.post('/v1/documents').set(w.ten.auth(w.owner.token)).field('objectType', 'CONTROL').field('objectId', ctl.id).field('title', 'Access review Q4')
      .attach('file', Buffer.from('signed review'), { filename: 'access-review.pdf', contentType: 'application/pdf' }).expect(201);
    await t.http.post(`/v1/evidence-requests/${req.body.id}/submit`).set(w.ten.auth(w.officer.token)).send({ documentId: doc.body.id }).expect(403);
    await t.http.post(`/v1/evidence-requests/${req.body.id}/submit`).set(w.ten.auth(w.owner.token)).send({ documentId: doc.body.id, response: 'Signed by the CISO' }).expect(200);
    await t.http.post(`/v1/evidence-requests/${req.body.id}/decision`).set(w.ten.auth(w.owner.token)).send({ decision: 'accept' }).expect(403);
    const done = await t.http.post(`/v1/evidence-requests/${req.body.id}/decision`).set(w.ten.auth(w.officer.token)).send({ decision: 'accept' }).expect(200);
    expect(done.body).toMatchObject({ status: 'accepted', documentId: doc.body.id });
    const mine = await t.http.get('/v1/evidence-requests').set(w.ten.auth(w.owner.token)).expect(200);
    expect(mine.body).toContainEqual(expect.objectContaining({ id: req.body.id, documentId: doc.body.id, response: 'Signed by the CISO', status: 'accepted' }));
  });
});
