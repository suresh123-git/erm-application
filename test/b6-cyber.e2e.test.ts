import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FindingSweep } from '../src/cyber/cyber.module.js';
import { activeRisk, asApp, assign, newUser, riskWorld, roleId, startApp, type RiskWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: RiskWorld;
let analyst: { id: string; token: string };
let appOwner: { id: string; token: string };
let ownerEmail: string;
const as = (u: { token: string }) => ({ authorization: `Bearer ${u.token}` });

beforeAll(async () => {
  t = await startApp();
  w = await riskWorld(t, 'cyb');
  analyst = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'Analyst');
  await assign(t, w.ten, analyst.id, await roleId(t, w.ten, 'SECURITY_ANALYST'), w.ten.rootOrgUnitId);
  appOwner = await newUser(t, w.ten, w.ten.rootOrgUnitId, 'AppOwner');
  ownerEmail = (await t.http.get(`/v1/users/${appOwner.id}`).set(w.ten.auth()).expect(200)).body.email;
});
afterAll(() => t.close());

const inventory = (extra: Record<string, unknown>[] = []) => [
  { externalId: 'CI001', name: 'net-banking-web', kind: 'application', criticality: 'critical', internetFacing: true, ownerEmail },
  { externalId: 'CI002', name: 'core-db-01', kind: 'database', dataClass: 'sensitive_personal' },
  ...extra,
];

describe('asset sync (CYB-01)', () => {
  it('creates, updates and retires from a full snapshot, keeping curated fields', async () => {
    const r1 = await t.http.post('/v1/assets/sync').set(as(analyst)).send({ source: 'servicenow_cmdb', complete: true, defaultOrgUnitId: w.ten.rootOrgUnitId, assets: inventory([{ externalId: 'CI003', name: 'old-ftp', kind: 'server', ownerEmail: 'ghost@nowhere.test' }]) }).expect(200);
    expect(r1.body).toMatchObject({ created: 3, updated: 0, retired: 0, unknownOwners: ['ghost@nowhere.test'] });
    const list = (await t.http.get('/v1/assets?source=servicenow_cmdb').set(as(analyst)).expect(200)).body;
    const web = list.find((a: { externalId: string }) => a.externalId === 'CI001');
    expect(web).toMatchObject({ criticality: 'critical', internetFacing: true, ownerId: appOwner.id });
    // Someone lowers the criticality here; the next sync must not undo it.
    const got = await t.http.get(`/v1/assets/${web.id}`).set(as(analyst)).expect(200);
    await t.http.patch(`/v1/assets/${web.id}`).set(as(analyst)).set('if-match', got.headers.etag!).send({ criticality: 'high' }).expect(200);
    const r2 = await t.http.post('/v1/assets/sync').set(as(analyst)).send({ source: 'servicenow_cmdb', complete: true, defaultOrgUnitId: w.ten.rootOrgUnitId, assets: inventory() }).expect(200);
    expect(r2.body).toMatchObject({ created: 0, updated: 2, retired: 1 });
    expect((await t.http.get(`/v1/assets/${web.id}`).set(as(analyst)).expect(200)).body.criticality).toBe('high');
    const retired = (await t.http.get('/v1/assets?source=servicenow_cmdb&status=retired').set(as(analyst)).expect(200)).body;
    expect(retired.map((a: { name: string }) => a.name)).toEqual(['old-ftp']);
  });

  it('rejects duplicates in a batch and needs the sync permission', async () => {
    await t.http.post('/v1/assets/sync').set(as(analyst)).send({ source: 'x_cmdb', defaultOrgUnitId: w.ten.rootOrgUnitId, assets: [{ externalId: 'A', name: 'a' }, { externalId: 'A', name: 'b' }] }).expect(400);
    await t.http.post('/v1/assets/sync').set(as(appOwner)).send({ source: 'x_cmdb', defaultOrgUnitId: w.ten.rootOrgUnitId, assets: [] }).expect(403);
  });
});

describe('vulnerability and SIEM ingestion (CYB-02)', () => {
  let webId: string;
  beforeAll(async () => {
    await t.http.post('/v1/assets/sync').set(as(analyst)).send({ source: 'aws', defaultOrgUnitId: w.ten.rootOrgUnitId, assets: [{ externalId: 'arn:aws:ec2:ap-south-1:1:instance/i-web', name: 'web-01', kind: 'server', internetFacing: true, ownerEmail }] }).expect(200);
    webId = (await t.http.get('/v1/assets?source=aws').set(as(analyst)).expect(200)).body[0].id;
  });

  it('ingests normalized findings, sets deadlines from the policy and escalates known-exploited ones', async () => {
    const r = await t.http.post('/v1/security-findings/ingest').set(as(analyst)).send({
      format: 'normalized', source: 'tenable',
      findings: [
        { externalId: 'T-1', title: 'OpenSSH regreSSHion', cve: 'CVE-2024-6387', cvss: 8.1, knownExploited: true, assetSource: 'aws', assetExternalId: 'arn:aws:ec2:ap-south-1:1:instance/i-web', observedAt: '2026-12-01T00:00:00Z' },
        { externalId: 'T-2', title: 'TLS 1.0 enabled', cvss: 5.3, assetSource: 'aws', assetExternalId: 'arn:aws:ec2:ap-south-1:1:instance/i-web', observedAt: '2026-12-01T00:00:00Z' },
        { externalId: 'T-3', title: 'Unknown host', cvss: 4.0, assetSource: 'aws', assetExternalId: 'nope' },
      ],
    }).expect(200);
    expect(r.body).toMatchObject({ created: 3, unmatchedAssets: 1 });
    const list = (await t.http.get(`/v1/security-findings?assetId=${webId}`).set(as(analyst)).expect(200)).body;
    const ssh = list.find((f: { externalId: string }) => f.externalId === 'T-1');
    expect(ssh.severity).toBe('critical'); // known exploited on an internet-facing host
    expect(new Date(ssh.dueAt).toISOString()).toBe('2026-12-04T00:00:00.000Z'); // 72 hours
    expect(list.find((f: { externalId: string }) => f.externalId === 'T-2').severity).toBe('medium');
  });

  it('closes what a full scan no longer reports and reopens fixes that did not hold', async () => {
    const r = await t.http.post('/v1/security-findings/ingest').set(as(analyst)).send({ format: 'normalized', source: 'tenable', complete: true, findings: [{ externalId: 'T-1', title: 'OpenSSH regreSSHion', cvss: 8.1, knownExploited: true, assetSource: 'aws', assetExternalId: 'arn:aws:ec2:ap-south-1:1:instance/i-web' }] }).expect(200);
    expect(r.body).toMatchObject({ updated: 1, fixed: 2 });
    const again = await t.http.post('/v1/security-findings/ingest').set(as(analyst)).send({ format: 'normalized', source: 'tenable', findings: [{ externalId: 'T-2', title: 'TLS 1.0 enabled', cvss: 5.3 }] }).expect(200);
    expect(again.body.reopened).toBe(1);
  });

  it('maps AWS Security Hub findings to assets', async () => {
    const r = await t.http.post('/v1/security-findings/ingest').set(as(analyst)).send({
      format: 'asff',
      findings: [{ Id: 'arn:aws:securityhub:f1', Title: 'Security group allows 0.0.0.0/0 on port 22', Severity: { Label: 'HIGH' }, Types: ['Software and Configuration Checks/AWS Security Best Practices'], Resources: [{ Id: 'arn:aws:ec2:ap-south-1:1:instance/i-web' }] }],
    }).expect(200);
    expect(r.body).toMatchObject({ source: 'aws_security_hub', created: 1, unmatchedAssets: 0 });
    const f = (await t.http.get(`/v1/security-findings?assetId=${webId}&severity=high`).set(as(analyst)).expect(200)).body;
    expect(f[0]).toMatchObject({ kind: 'misconfiguration', source: 'aws_security_hub' });
  });

  it('accepts risk only until a date, and only against a register risk for high and critical', async () => {
    const f = (await t.http.get(`/v1/security-findings?assetId=${webId}&severity=high`).set(as(analyst)).expect(200)).body[0];
    const etag = `"${f.version}"`;
    const later = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
    await t.http.post(`/v1/security-findings/${f.id}/decision`).set(as(analyst)).set('if-match', etag).send({ status: 'risk_accepted', note: 'Bastion replacement scheduled for Q1.' }).expect(400);
    const r1 = await t.http.post(`/v1/security-findings/${f.id}/decision`).set(as(analyst)).set('if-match', etag).send({ status: 'risk_accepted', note: 'Bastion replacement scheduled for Q1.', acceptedUntil: later }).expect(400);
    expect(r1.body.code).toBe('risk_required');
    const risk = await activeRisk(t, w, 'Unauthorised remote access to servers');
    const ok = await t.http.post(`/v1/security-findings/${f.id}/decision`).set(as(analyst)).set('if-match', etag).send({ status: 'risk_accepted', note: 'Bastion replacement scheduled for Q1.', acceptedUntil: later, riskId: risk.id }).expect(200);
    expect(ok.body).toMatchObject({ status: 'risk_accepted', acceptedRiskId: risk.id, acceptedUntil: later });
    // Once the date passes, the sweep reopens it.
    await t.owner.query('UPDATE security_finding SET accepted_until = current_date - 1 WHERE id = $1', [f.id]);
    const s = await t.app.get(FindingSweep).runTenant(w.ten.tenantId);
    expect(s.lapsedAcceptances).toBe(1);
    expect((await t.http.get(`/v1/security-findings/${f.id}`).set(as(analyst)).expect(200)).body.status).toBe('open');
  });

  it('turns overdue critical findings into one issue for the asset owner', async () => {
    const sweep = t.app.get(FindingSweep);
    await sweep.runTenant(w.ten.tenantId); // T-1 was due on 4 December (the previous test's sweep may already have raised it)
    const ssh = (await asApp(w.ten.tenantId, (q) => q.query("SELECT issue_id FROM security_finding WHERE external_id = 'T-1'"))).rows[0];
    const issue = (await asApp(w.ten.tenantId, (q) => q.query('SELECT owner_id, severity, source_type FROM issue WHERE id = $1', [ssh.issue_id]))).rows[0];
    expect(issue).toMatchObject({ owner_id: appOwner.id, severity: 'critical', source_type: 'security_finding' });
    const s2 = await sweep.runTenant(w.ten.tenantId);
    expect(s2.issues).toBe(0);
  });

  it('refuses deadlines that are longer for worse findings', async () => {
    await t.http.put('/v1/security-findings/sla').set(as(analyst)).send({ critical: 400, high: 360, medium: 1080, low: 2160 }).expect(400);
    await t.http.put('/v1/security-findings/sla').set(as(analyst)).send({ critical: 48, high: 240, medium: 720, low: 2160 }).expect(200);
  });
});

describe('mapping to risks and controls (CYB-03)', () => {
  it('shows exposure per risk through linked assets', async () => {
    const risk = await activeRisk(t, w, 'Customer data breach through internet banking');
    const web = (await t.http.get('/v1/assets?source=aws').set(as(analyst)).expect(200)).body[0];
    await t.http.put(`/v1/assets/${web.id}/links`).set(as(analyst)).send({ objectType: 'RISK', objectId: risk.id }).expect(200);
    await t.http.put(`/v1/assets/${web.id}/links`).set(as(analyst)).send({ objectType: 'RISK', objectId: '01900000-0000-7000-8000-00000000dead' }).expect(400);
    const detail = (await t.http.get(`/v1/assets/${web.id}`).set(as(analyst)).expect(200)).body;
    expect(detail.links[0]).toMatchObject({ objectType: 'RISK', ref: risk.riskNo });
    const exp = (await t.http.get('/v1/cyber/exposure-by-risk').set(w.ten.auth()).expect(200)).body;
    const row = exp.find((r: { riskId: string }) => r.riskId === risk.id);
    expect(row).toMatchObject({ assets: 1, openCritical: 1 });
    expect(row.overdue).toBeGreaterThanOrEqual(1);
    const byRisk = (await t.http.get(`/v1/security-findings?riskId=${risk.id}`).set(as(analyst)).expect(200)).body;
    expect(byRisk.length).toBe(row.openFindings);
  });
});

describe('CISO view (CYB-04)', () => {
  it('summarises findings by severity, exposure, inventory hygiene and acceptances', async () => {
    const s = (await t.http.get('/v1/cyber/summary').set(as(analyst)).expect(200)).body;
    expect(s.bySeverity.map((r: { severity: string }) => r.severity)).toEqual(['critical', 'high', 'medium', 'low', 'info']);
    const crit = s.bySeverity[0];
    expect(crit).toMatchObject({ open: 1, overdue: 1, knownExploited: 1 });
    expect(s.bySeverity[2].fixed90d).toBeGreaterThanOrEqual(0);
    expect(s.exposure.internetFacingAssetsWithCriticalOrHigh).toBe(1);
    expect(s.exposure.findingsWithoutAsset).toBe(0); // T-3 had no asset, and the full scan closed it
    expect(s.inventory.withoutOwner).toBeGreaterThanOrEqual(1);
    expect(s.sla.critical).toBe(48);
    await t.http.get('/v1/cyber/summary').set(as(appOwner)).expect(403);
  });
});

