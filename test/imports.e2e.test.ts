import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeRisk, controlWorld, startApp, type ControlWorld, type TestApp } from './helpers.js';

let t: TestApp;
let w: ControlWorld;
let ownerEmail: string;
const csv = (lines: string[]) => Buffer.from(lines.join('\r\n'));

beforeAll(async () => {
  t = await startApp();
  w = await controlWorld(t, 'imp');
  await activeRisk(t, w, 'Vendor master data changed without approval');
  ownerEmail = (await t.http.get(`/v1/users/${w.owner.id}`).set(w.ten.auth()).expect(200)).body.email;
  await t.http.post('/v1/config/custom-fields').set(w.ten.auth()).send({ objectType: 'RISK', key: 'legacy_ref', label: 'Legacy register ref', dataType: 'text' }).expect(201);
});
afterAll(() => t.close());

describe('risk register import', () => {
  let jobId: string;

  it('validates a mapped spreadsheet in a dry run, finding errors and duplicates', async () => {
    const tpl = await t.http.post('/v1/imports/templates').set(w.ten.auth(w.manager.token)).send({
      name: 'Legacy register v3', target: 'risk',
      mapping: { 'Risk title': 'title', Unit: 'orgUnitCode', Category: 'categoryCode', Owner: 'ownerEmail', Notes: 'description', Ref: 'ext.legacy_ref' },
    }).expect(201);
    await t.http.post('/v1/imports/templates').set(w.ten.auth(w.manager.token)).send({ name: 'Broken', target: 'risk', mapping: { 'Risk title': 'title' } }).expect(400);
    const file = csv([
      'Risk title;Unit;Category;Owner;Notes;Ref',
      `Key supplier insolvency;FIN;OP_EXECUTION;${ownerEmail};Top 5 suppliers;R-101`,
      `Payroll errors;FIN;OP_EXECUTION;${ownerEmail};;R-102`,
      `payroll errors;fin;op_execution;${ownerEmail.toUpperCase()};same as above;R-103`,
      `Vendor master data changed without approval;FIN;OP_EXECUTION;${ownerEmail};Already in register;R-104`,
      `Office flood;NOWHERE;OP_EXECUTION;ghost@example.test;;R-105`,
      `HR data leak;HR;OP_EXECUTION;${ownerEmail};;R-106`,
      `;FIN;OP_EXECUTION;${ownerEmail};;R-107`,
    ]);
    await t.http.post('/v1/imports/csv').set(w.ten.auth(w.owner.token)).field('target', 'risk').attach('file', file, 'register.csv').expect(403);
    const res = await t.http.post('/v1/imports/csv').set(w.ten.auth(w.manager.token)).field('target', 'risk').field('templateId', tpl.body.id).attach('file', file, 'register.csv').expect(201);
    jobId = res.body.job.id;
    expect(res.body.job).toMatchObject({ status: 'validated', sourceRows: 7, validRows: 3, duplicateRows: 2, errorRows: 2 });
    const byRow = Object.fromEntries(res.body.problems.map((p: { rowNo: number }) => [p.rowNo, p]));
    expect(byRow[4]).toMatchObject({ status: 'duplicate', duplicateOf: 'row 3' });
    expect(byRow[5]).toMatchObject({ status: 'duplicate', duplicateOf: 'R-000001' });
    expect(byRow[6].errors).toEqual(expect.arrayContaining(['unknown org unit NOWHERE', 'no active user with email ghost@example.test']));
    expect(byRow[8].errors).toContain('title is required');
    // Nothing loaded yet.
    const risks = await t.http.get('/v1/risks').set(w.ten.auth(w.manager.token)).expect(200);
    expect(risks.body.items).toHaveLength(1);
  });

  it('loads valid rows once through the normal create path, and reconciles', async () => {
    const load = await t.http.post(`/v1/imports/${jobId}/load`).set(w.ten.auth(w.manager.token)).set('idempotency-key', 'load-register-v3-0001').send({}).expect(200);
    expect(load.body).toMatchObject({ status: 'loaded', sourceRows: 7, loadedRows: 3, skippedRows: 4, presentInRegister: 3, balanced: true });
    const retry = await t.http.post(`/v1/imports/${jobId}/load`).set(w.ten.auth(w.manager.token)).set('idempotency-key', 'load-register-v3-0001').send({}).expect(200);
    expect(retry.body).toEqual(load.body);
    await t.http.post(`/v1/imports/${jobId}/load`).set(w.ten.auth(w.manager.token)).send({}).expect(409);
    const risks = (await t.http.get('/v1/risks').set(w.ten.auth(w.manager.token)).expect(200)).body.items as { title: string; status: string; riskNo: string; ext: Record<string, unknown> }[];
    expect(risks).toHaveLength(4);
    const imported = risks.find((r) => r.title === 'Key supplier insolvency')!;
    expect(imported).toMatchObject({ status: 'draft', ext: { legacy_ref: 'R-101' } });
    const rec = await t.http.get(`/v1/imports/${jobId}/reconciliation`).set(w.ten.auth(w.officer.token)).expect(200);
    expect(rec.body.balanced).toBe(true);
  });

  it('accepts rows parsed by the client and checks control enums', async () => {
    const res = await t.http.post('/v1/imports/json').set(w.ten.auth(w.officer.token)).send({
      target: 'control', fileName: 'controls.xlsx',
      rows: [
        { title: 'Three-way match on invoices', orgUnitCode: 'FIN', ownerEmail, type: 'Preventive', nature: 'automated', frequency: 'Multiple daily', keyControl: 'Yes' },
        { title: 'Quarterly access review', orgUnitCode: 'FIN', ownerEmail, type: 'detective', nature: 'manual', frequency: 'fortnightly' },
      ],
    }).expect(201);
    expect(res.body.job).toMatchObject({ validRows: 1, errorRows: 1 });
    expect(res.body.problems[0].errors[0]).toMatch(/frequency must be one of/);
    const load = await t.http.post(`/v1/imports/${res.body.job.id}/load`).set(w.ten.auth(w.officer.token)).send({}).expect(200);
    expect(load.body).toMatchObject({ loadedRows: 1, balanced: true });
    const c = await t.http.get('/v1/controls').set(w.ten.auth(w.officer.token)).expect(200);
    expect(c.body.items ?? c.body).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Three-way match on invoices', keyControl: true, frequency: 'multiple_daily' })]));
  });
});
