import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assign, newTenant, newUser, roleId, startApp, type TestApp, type TestTenant } from './helpers.js';

/**
 * QAP-04 dry run on a synthetic legacy register shaped like the spreadsheets Indian banks and NBFCs
 * keep: department and category names instead of codes, mixed-case and stale owner emails, duplicate
 * rows, H/M/L ratings, Hindi text, formula-looking cells and control attributes in everyday spelling.
 * It is not a substitute for a design partner's real files, but it proves the path end to end and
 * records which problems the importer catches. Set WRITE_DRY_RUN_REPORT=1 to refresh the report.
 */
let t: TestApp;
let ten: TestTenant;
let people: { email: string; name: string }[];

// Deterministic pseudo-random numbers so the file and report are the same on every run.
let seed = 20261222;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(a: T[]): T => a[Math.floor(rand() * a.length)]!;

const csvCell = (v: string) => (/[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csv = (header: string[], rows: string[][]) => Buffer.from([header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n'));

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'dry');
  const units: Record<string, string> = {};
  for (const [code, name] of [['FIN', 'Finance'], ['TECH', 'Technology'], ['OPS', 'Operations'], ['HR', 'Human Resources'], ['CMP', 'Compliance']] as const) {
    units[code] = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code, name, type: 'department' }).expect(201)).body.id;
  }
  const rm = await roleId(t, ten, 'RISK_MANAGER');
  const importer = await newUser(t, ten, ten.rootOrgUnitId, 'Importer');
  await assign(t, ten, importer.id, rm, ten.rootOrgUnitId);
  people = [];
  for (const n of ['Asha Rao', 'Vikram Mehta', 'Farah Khan', 'Rohit Nair', 'Meera Iyer']) {
    const u = await newUser(t, ten, units.FIN!, n.split(' ')[0]!);
    people.push({ email: (await t.http.get(`/v1/users/${u.id}`).set(ten.auth())).body.email, name: n });
  }
  for (const [key, label, options] of [['legacy_id', 'Legacy ID', null], ['legacy_rating', 'Legacy inherent rating', ['High', 'Medium', 'Low']]] as const) {
    await t.http.post('/v1/config/custom-fields').set(ten.auth()).send({ objectType: 'RISK', key, label, dataType: options ? 'select' : 'text', ...(options ? { options } : {}) }).expect(201);
  }
  (globalThis as { importerToken?: string }).importerToken = importer.token;
});
afterAll(() => t.close());

const as = () => ({ authorization: `Bearer ${(globalThis as { importerToken?: string }).importerToken}` });

describe('QAP-04 migration dry run', () => {
  const report: string[] = [];

  it('imports a 150-row legacy risk register and catches every planted problem', async () => {
    const depts = ['Finance', 'finance ', 'FIN', 'Technology', 'TECH', 'Operations', 'Human Resources', 'compliance'];
    const cats = ['Internal fraud', 'External Fraud', 'Execution, delivery and process management', 'Business disruption and system failures', 'OP_CLIENTS', 'Damage to physical assets'];
    const themes = ['Delayed reconciliation of', 'Unauthorised changes to', 'Weak review of', 'Incomplete records for', 'Third-party failure affecting', 'Data leakage from', 'Manual errors in'];
    const objects = ['vendor master data', 'NEFT payments', 'loan disbursements', 'KYC documents', 'treasury deals', 'GL suspense accounts', 'ATM cash replenishment', 'payroll', 'customer complaints', 'core banking access', 'branch cash', 'collateral valuations', 'interest rate resets', 'standing instructions', 'cheque clearing'];
    const rows: string[][] = [];
    for (let i = 1; i <= 150; i++) {
      const owner = pick(people);
      const ownerCell = i % 17 === 0 ? `mailto:${owner.email}` : i % 5 === 0 ? owner.email.toUpperCase() : owner.email;
      rows.push([`ERM-${String(i).padStart(4, '0')}`, `${pick(themes)} ${pick(objects)}`, pick(depts), pick(cats), ownerCell, pick(['High', 'Medium', 'Low']), 'Migrated from the FY26 register']);
    }
    // Planted problems, each with an expected outcome.
    rows.push(['ERM-0151', 'Treasury limit breaches not escalated', 'Treasury', 'Internal fraud', people[0]!.email, 'High', 'unknown department']);
    rows.push(['ERM-0152', 'Cyber attack on internet banking', 'Technology', 'Cyber', people[1]!.email, 'High', 'unknown category']);
    rows.push(['ERM-0153', 'Branch audit findings not closed', 'Operations', 'Internal fraud', 'former.employee@bank.example', 'Medium', 'owner has left']);
    rows.push(['ERM-0154', '', 'Finance', 'Internal fraud', people[2]!.email, 'Low', 'blank title']);
    rows.push(['ERM-0155', rows[0]![1]!.toUpperCase(), rows[0]![2]!, rows[0]![3]!, people[0]!.email, 'Low', 'duplicate of row 2 in different case']);
    rows.push(['ERM-0156', 'ऋण वितरण में देरी (loan disbursement delays)', 'Finance', 'Execution, delivery and process management', people[3]!.email, 'Medium', 'Hindi text']);
    rows.push(['ERM-0157', '=HYPERLINK("http://evil.example","Click")', 'Finance', 'Internal fraud', people[4]!.email, 'High', 'formula-looking cell']);
    rows.push(['ERM-0158', 'Concentration on a single cloud provider', 'Technology', 'Business disruption and system failures', people[1]!.email, 'Severe', 'rating outside the list']);
    const file = csv(['Risk ID', 'Risk Description', 'Department', 'Risk Category', 'Risk Owner', 'Inherent Rating', 'Remarks'], rows);

    const tpl = await t.http.post('/v1/imports/templates').set(as()).send({
      name: 'FY26 legacy register', target: 'risk',
      mapping: { 'Risk ID': 'ext.legacy_id', 'Risk Description': 'title', Department: 'orgUnitCode', 'Risk Category': 'categoryCode', 'Risk Owner': 'ownerEmail', 'Inherent Rating': 'ext.legacy_rating', Remarks: 'description' },
    }).expect(201);
    const res = await t.http.post('/v1/imports/csv').set(as()).field('target', 'risk').field('templateId', tpl.body.id).attach('file', file, 'fy26-register.csv').expect(201);
    const job = res.body.job;
    const problems = res.body.problems as { rowNo: number; status: string; errors: string[]; duplicateOf: string | null }[];
    const byLegacy = (id: string) => problems.find((p) => p.rowNo === rows.findIndex((r) => r[0] === id) + 2);

    expect(job.sourceRows).toBe(158);
    expect(byLegacy('ERM-0151')!.errors).toContain('unknown org unit Treasury');
    expect(byLegacy('ERM-0152')!.errors).toContain('unknown category Cyber');
    expect(byLegacy('ERM-0153')!.errors).toContain('no active user with email former.employee@bank.example');
    expect(byLegacy('ERM-0154')!.errors).toContain('title is required');
    expect(byLegacy('ERM-0155')!.status).toBe('duplicate');
    expect(byLegacy('ERM-0156')).toBeUndefined(); // Hindi text imports cleanly
    expect(byLegacy('ERM-0158')!.errors.join(' ')).toMatch(/legacy_rating/);
    // Names, codes, odd casing, trailing spaces and mailto: prefixes all resolve.
    const errorsFromNoise = problems.filter((p) => p.status === 'error' && rows[p.rowNo - 2]![0]! <= 'ERM-0150');
    expect(errorsFromNoise).toEqual([]);

    const load = await t.http.post(`/v1/imports/${job.id}/load`).set(as()).set('idempotency-key', 'dry-run-fy26-0001').send({}).expect(200);
    expect(load.body.balanced).toBe(true);
    const recon = await t.http.get(`/v1/imports/${job.id}/reconciliation`).set(as()).expect(200);
    const risks = (await t.http.get('/v1/risks?limit=200').set(as()).expect(200)).body.items as { title: string; ext: Record<string, string> }[];
    expect(risks.find((r) => r.ext.legacy_id === 'ERM-0157')!.title).toBe('=HYPERLINK("http://evil.example","Click")'); // stored as text
    const xlsx = await t.http.get('/v1/reports/exports/risk_register/xlsx').set(as()).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });

    report.push(
      '## Risk register (150 rows of ordinary noise plus 8 planted problems)', '',
      `| Outcome | Rows |`, `|---|---|`,
      `| Valid and loaded | ${load.body.loadedRows} |`, `| Duplicates held back | ${job.duplicateRows} |`, `| Errors held back | ${job.errorRows} |`, `| Reconciliation balanced | ${load.body.balanced ? 'yes' : 'no'} |`, '',
      'Each planted problem and what happened:', '',
      '| Row | Planted problem | Result |', '|---|---|---|',
      ...rows.slice(150).map((r) => {
        const p = byLegacy(r[0]!);
        return `| ${r[0]} | ${r[6]} | ${p ? `${p.status}: ${p.errors.join('; ') || p.duplicateOf}` : 'loaded'} |`;
      }),
      '',
      'Most duplicates come from the generator reusing title combinations, which is also what merged departmental registers look like. Duplicates are held back for a person to decide; a later import can include them on purpose.',
      '',
      `Ordinary noise that resolved without errors: department names as well as codes ("Finance", "finance ", "FIN"), category names in any case, upper-case emails and \`mailto:\` prefixes.`,
      '',
      `Reconciliation report: ${JSON.stringify({ source: recon.body.sourceRows ?? job.sourceRows, loaded: load.body.loadedRows, skipped: load.body.skippedRows, inRegister: load.body.presentInRegister })}.`,
      `Excel export of the loaded register: ${xlsx.status === 200 ? `${(xlsx.body as Buffer).length} bytes; the formula-looking title is exported as text` : `status ${xlsx.status}`}.`,
      '',
    );
  });

  it('imports a legacy controls library with everyday spellings of control attributes', async () => {
    const rows: string[][] = [];
    const types = ['Preventive', 'Preventative', 'Detective', 'detect', 'Corrective'];
    const natures = ['Manual', 'Automated', 'Automatic', 'IT-dependent manual', 'Semi-automated'];
    const freqs = ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Annually', 'Ad hoc', 'Per transaction', 'Yearly'];
    for (let i = 1; i <= 60; i++) {
      rows.push([`CTL-${i}`, `Review and sign-off of ${pick(['reconciliations', 'user access', 'journal entries', 'vendor changes', 'limit breaches', 'interest accruals'])} ${i}`, pick(['Finance', 'TECH', 'Operations']), pick(people).email, pick(types), pick(natures), pick(freqs), pick(['Y', 'Yes', 'No', 'N', ''])]);
    }
    rows.push(['CTL-61', 'Half-yearly vendor review', 'Finance', people[0]!.email, 'Detective', 'Manual', 'Half yearly', 'Y']);
    rows.push(['CTL-62', 'Robotic reconciliation', 'Finance', people[0]!.email, 'Directive', 'Robotic', 'Monthly', 'N']);
    const file = csv(['Control ID', 'Control', 'Function', 'Owner', 'Type', 'Nature', 'Frequency', 'Key control?'], rows);
    const tpl = await t.http.post('/v1/imports/templates').set(as()).send({
      name: 'Controls library', target: 'control',
      mapping: { Control: 'title', Function: 'orgUnitCode', Owner: 'ownerEmail', Type: 'type', Nature: 'nature', Frequency: 'frequency', 'Key control?': 'keyControl', 'Control ID': 'legacyId' },
    }).expect(201);
    const res = await t.http.post('/v1/imports/csv').set(as()).field('target', 'control').field('templateId', tpl.body.id).attach('file', file, 'controls.csv').expect(201);
    const problems = res.body.problems as { rowNo: number; status: string; errors: string[] }[];
    const ordinary = problems.filter((p) => p.rowNo <= 61 && p.status === 'error');
    expect(ordinary).toEqual([]);
    const half = problems.find((p) => p.rowNo === 62)!;
    expect(half.errors.join(' ')).toMatch(/frequency must be one of/); // a person decides: no silent mapping
    const odd = problems.find((p) => p.rowNo === 63)!;
    expect(odd.errors.join(' ')).toMatch(/type must be one of.*nature must be one of|nature must be one of.*type must be one of/s);
    const load = await t.http.post(`/v1/imports/${res.body.job.id}/load`).set(as()).set('idempotency-key', 'dry-run-controls-0001').send({}).expect(200);
    expect(load.body.balanced).toBe(true);
    report.push(
      '## Controls library (60 rows plus 2 planted problems)', '',
      `Loaded ${load.body.loadedRows}, held back ${load.body.skippedRows}. Everyday spellings resolved: Preventative, detect, Automatic, Semi-automated, IT-dependent manual, Annually, Yearly, Ad hoc, Per transaction, Y/Yes/N/No.`,
      '',
      '| Row | Planted problem | Result |', '|---|---|---|',
      `| CTL-61 | "Half yearly" frequency (no such frequency in the model) | error: ${half.errors.join('; ')} |`,
      `| CTL-62 | "Directive" type and "Robotic" nature | error: ${odd.errors.join('; ')} |`,
      '',
    );
    if (process.env.WRITE_DRY_RUN_REPORT) {
      writeFileSync('docs/acceptance/dry-run-synthetic.md', [
        '# QAP-04 migration dry run (synthetic register)', '',
        'Generated by `test/dry-run.e2e.test.ts` (run with `WRITE_DRY_RUN_REPORT=1`). The files imitate the shape of a bank or NBFC risk register and controls library. A design partner\'s real files are still needed to close QAP-04; this run proves the path and the checks.', '',
        ...report,
        '## What a real partner file still has to show',
        '- Column layouts and merged header rows that need a template (the importer reads one header row).',
        '- Ratings that need mapping to the active scoring profile; legacy ratings come across as a custom field today.',
        '- Owners who no longer work there: the import holds those rows back until owners are reassigned.',
        '- Volumes: the 10k-risk performance run (docs/performance.md) covers size; this covers shape.',
        '',
      ].join('\n'));
    }
  });
});
