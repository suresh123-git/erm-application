import { apiAs, expect, sandbox, test } from './fixtures';

/**
 * The 15 core workflows (ULV-01), each driven through the real screens against a real API with a
 * freshly seeded sandbox tenant. They run in order because later ones use records earlier ones make.
 */
test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36);
const RISK = `Cash in transit robbed ${stamp}`;
const CONTROL = `Daily UPI settlement reconciliation ${stamp}`;
const INCIDENT = `Customer list emailed to a personal address ${stamp}`;
const today = new Date();
const inDays = (n: number) => new Date(today.getTime() + n * 864e5).toISOString().slice(0, 10);
const quarter = `${today.getFullYear()}-Q${Math.floor(today.getMonth() / 3) + 1}`;

test('1. anyone reports an incident and regulator deadlines start', async ({ as }) => {
  const page = await as('employee');
  await page.goto('/events/report');
  await page.getByRole('textbox', { name: /What happened/ }).fill(INCIDENT);
  await page.getByRole('checkbox', { name: /cyber attack/ }).check();
  await page.getByRole('checkbox', { name: /Personal data/ }).check();
  await page.getByRole('button', { name: 'Send report' }).click();
  await expect(page.getByRole('heading', { name: "Thank you, it's reported" })).toBeVisible();
  await expect(page.getByText(/Regulator deadlines started for: .*CERT-In/)).toBeVisible();
  await page.getByRole('link', { name: 'My reports' }).first().click();
  await expect(page.getByText(INCIDENT)).toBeVisible();
});

test('2. the risk team triages, reports to regulators, books the loss and closes', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/events/incidents');
  await page.getByRole('link', { name: INCIDENT }).click();
  await page.getByRole('button', { name: 'Triage' }).click();
  let d = page.getByRole('dialog');
  await d.getByRole('combobox', { name: /^Severity/ }).selectOption('high');
  await d.getByRole('combobox', { name: /Root cause type/ }).selectOption('people');
  await d.getByRole('textbox', { name: /^Root cause/ }).fill('Staff member used personal email to work from home.');
  await d.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText(/Incident updated/)).toBeVisible();
  await page.getByRole('button', { name: 'Book a loss entry' }).click();
  d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /Amount/ }).fill('250000');
  await d.getByRole('button', { name: 'Book' }).click();
  await expect(page.getByText(/INR: gross 2,50,000/)).toBeVisible();
  await page.getByRole('button', { name: 'Record report' }).first().click();
  d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /Reference/ }).fill(`CERTIN-${stamp}`);
  await d.getByRole('button', { name: 'Record report' }).click();
  await expect(page.getByText(/Report recorded/)).toBeVisible();
  while (await page.getByRole('button', { name: 'Not required' }).count()) {
    await page.getByRole('button', { name: 'Not required' }).first().click();
    d = page.getByRole('dialog');
    await d.getByRole('textbox', { name: /Why it isn't required/ }).fill('Only internal addresses were involved; checked with counsel.');
    await d.getByRole('button', { name: 'Mark not required' }).click();
    await expect(d).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Close incident' }).click();
  await expect(page.getByText('Incident closed')).toBeVisible();
  await page.goto('/events/losses');
  await expect(page.getByRole('link', { name: INCIDENT })).toBeVisible();
});

test('3. a risk owner records a new risk and submits it', async ({ as }) => {
  const page = await as('finOwner');
  await page.goto('/risks/new');
  await page.getByRole('textbox', { name: /^Title/ }).fill(RISK);
  const cat = page.getByRole('combobox', { name: /Category/ });
  await cat.selectOption({ index: 2 });
  await page.getByRole('button', { name: 'Add a cause' }).click();
  await page.getByRole('textbox', { name: /Line 1/ }).first().fill('Armoured van route is predictable');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { level: 1, name: RISK })).toBeVisible();
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByText('Submitted for review')).toBeVisible();
});

test('4. the risk manager approves it and it joins the register', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/work');
  await page.getByRole('row', { name: new RegExp(RISK) }).getByRole('button', { name: /Decide/ }).click();
  await expect(page.getByRole('dialog')).toContainText(RISK);
  await page.getByRole('textbox', { name: 'Comment' }).fill('Clear and in scope.');
  await page.getByRole('button', { name: 'Approve', exact: true }).last().click();
  await page.goto(`/risks?q=${encodeURIComponent(RISK.slice(0, 20))}`);
  await expect(page.getByRole('link', { name: RISK })).toBeVisible();
});

test('5. the risk manager launches an assessment campaign', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/risks/assessments');
  await page.getByRole('button', { name: 'New campaign' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(`Residual review ${stamp}`);
  await d.getByRole('combobox', { name: /Scope/ }).selectOption({ label: /Finance/ } as never).catch(async () => d.getByRole('combobox', { name: /Scope/ }).selectOption({ index: 2 }));
  await d.getByLabel(/Due date/).fill(inDays(14));
  await d.getByRole('button', { name: 'Create campaign' }).click();
  await page.getByRole('button', { name: 'Launch' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Launch' }).click();
  await expect(page.getByText(/Launched: \d+ assessment/)).toBeVisible();
});

test('6. a risk owner completes their assessment', async ({ as }) => {
  const page = await as('finOwner');
  await page.goto('/risks/assessments');
  await page.getByRole('link', { name: /Payment fraud through changed vendor bank details/ }).first().click();
  const groups = page.getByRole('radiogroup');
  await groups.nth(0).getByRole('radio').nth(1).check({ force: true });
  await groups.nth(1).getByRole('radio').nth(3).check({ force: true });
  await expect(page.locator('.assess__big')).toHaveText('8');
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByText('Assessment submitted')).toBeVisible();
});

test('7. a control is created and linked to the risk it reduces', async ({ as }) => {
  const page = await as('admin');
  await page.goto('/controls');
  await page.getByRole('button', { name: 'New control' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Title/ }).fill(CONTROL);
  await d.getByRole('combobox', { name: /How often/ }).selectOption('daily');
  await d.getByRole('combobox', { name: /Org unit/ }).selectOption({ index: 2 });
  await d.getByRole('combobox', { name: /Owner/ }).fill('Neha');
  await page.getByRole('option', { name: /Neha Gupta/ }).click();
  await d.getByRole('button', { name: 'Create control' }).click();
  await expect(page.getByRole('heading', { level: 1, name: CONTROL })).toBeVisible();
  await page.getByRole('button', { name: 'Link a risk' }).click();
  const l = page.getByRole('dialog');
  await l.getByRole('searchbox', { name: 'Find a risk' }).fill('Payment fraud');
  await expect(l.getByRole('combobox', { name: /^Risk/ }).locator('option').nth(1)).toBeAttached();
  await l.getByRole('combobox', { name: /^Risk/ }).selectOption({ index: 1 });
  await l.getByRole('button', { name: 'Link' }).click();
  await expect(page.getByRole('tab', { name: 'Risks (1)' })).toBeVisible();
});

test('8. the control owner attests it did not operate, which raises an issue', async ({ as }) => {
  const page = await as('finOwner');
  await page.goto('/controls');
  await page.getByRole('link', { name: CONTROL }).click();
  await page.getByRole('button', { name: 'Attest' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('radio', { name: 'Did not operate' }).check();
  await d.getByRole('textbox', { name: /Comment/ }).fill('Reconciliation tool was down for three days.');
  await d.getByRole('button', { name: 'Attest' }).click();
  await expect(page.getByText('Attestation recorded and an issue raised')).toBeVisible();
  await expect(page.getByText(/This control is not working/)).toBeVisible();
});

test('9. a control test is planned, worked by an independent tester and signed off', async ({ as }) => {
  const admin = await as('admin');
  await admin.goto('/controls');
  await admin.getByRole('link', { name: 'Call-back check before vendor bank detail changes' }).click();
  await admin.getByRole('tab', { name: /Tests/ }).click();
  await admin.getByRole('button', { name: 'Plan a test' }).click();
  let d = admin.getByRole('dialog');
  await d.getByRole('textbox', { name: /Period/ }).fill(quarter);
  await d.getByRole('combobox', { name: /Tester/ }).fill('Divya');
  await admin.getByRole('option', { name: /Divya Nair/ }).click();
  await d.getByLabel(/Due date/).fill(inDays(10));
  await d.getByRole('button', { name: 'Plan a test' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: `Test for ${quarter}` })).toBeVisible();
  const testUrl = admin.url();

  const tester = await as('tester');
  await tester.goto(testUrl);
  await expect(tester.getByRole('textbox', { name: 'Reference for sample 1', exact: true })).toBeVisible();
  const size = Number(await tester.getByRole('textbox', { name: /Samples needed/ }).inputValue());
  expect(size).toBeGreaterThan(0);
  for (let i = 1; i <= size; i++) await tester.getByRole('textbox', { name: `Reference for sample ${i}`, exact: true }).fill(`VB-${i}`);
  await tester.getByRole('textbox', { name: /^Conclusion/ }).fill('All sampled changes had a recorded call-back.');
  await tester.getByRole('button', { name: 'Submit for review' }).click();
  await expect(tester.getByText(/Submitted: no exceptions/)).toBeVisible();

  const reviewer = await as('compliance');
  await reviewer.goto(testUrl);
  await reviewer.getByRole('button', { name: 'Sign off' }).click();
  d = reviewer.getByRole('dialog');
  await d.getByRole('button', { name: 'Sign off' }).click();
  await expect(reviewer.getByText('Signed off').first()).toBeVisible();
});

test('10. compliance asks for evidence, the owner provides it and compliance accepts', async ({ as }) => {
  const compliance = await as('compliance');
  await compliance.goto('/controls');
  await compliance.getByRole('link', { name: CONTROL }).click();
  await compliance.getByRole('tab', { name: 'Evidence' }).click();
  await compliance.getByRole('button', { name: 'Ask someone for evidence' }).click();
  const d = compliance.getByRole('dialog');
  await d.getByRole('textbox', { name: /What you need/ }).fill(`Reconciliation log ${stamp}`);
  await d.getByLabel(/Due date/).fill(inDays(7));
  await d.getByRole('button', { name: 'Send request' }).click();
  await expect(compliance.getByText('Request sent')).toBeVisible();

  const owner = await as('finOwner');
  await owner.goto('/compliance/evidence');
  const chooser = owner.waitForEvent('filechooser');
  await owner.getByRole('button', { name: 'Upload and submit' }).first().click();
  await (await chooser).setFiles({ name: 'recon-log.txt', mimeType: 'text/plain', buffer: Buffer.from('UPI settlement reconciled: 0 breaks.') });
  await expect(owner.getByText('Evidence submitted')).toBeVisible();

  await compliance.goto('/compliance/evidence');
  await compliance.getByRole('button', { name: 'View evidence' }).first().click();
  await expect(compliance.getByText('0 breaks')).toBeVisible();
  await compliance.getByRole('button', { name: 'Close' }).first().click();
  await compliance.getByRole('button', { name: 'Accept' }).first().click();
  await compliance.getByRole('dialog').getByRole('button', { name: 'Accept' }).click();
  await expect(compliance.getByText('Evidence accepted')).toBeVisible();
});

test('11. compliance records that a requirement does not apply, with a reason', async ({ as }) => {
  const page = await as('compliance');
  await page.goto('/compliance');
  await page.getByRole('link', { name: /Digital Personal Data Protection/ }).first().click();
  await page.getByRole('button', { name: "Record that it doesn't apply" }).first().click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /Why/ }).fill('Handled by the group data protection office for this sandbox.');
  await d.getByRole('button', { name: 'Record decision' }).click();
  await expect(page.getByText('Decision recorded')).toBeVisible();
});

test('12. an issue is fixed, then validated and closed by someone independent', async ({ as }) => {
  const owner = await as('finOwner');
  await owner.goto('/events/issues');
  await owner.getByRole('link', { name: /did not operate/ }).first().click();
  await owner.getByRole('button', { name: 'Add a remediation action' }).click();
  const d = owner.getByRole('dialog');
  await d.getByRole('textbox', { name: /What will be done/ }).fill('Move reconciliation to the resilient scheduler');
  await d.getByRole('combobox', { name: /Owner/ }).fill('Neha');
  await owner.getByRole('option', { name: /Neha Gupta/ }).click();
  await d.getByLabel(/Due date/).fill(inDays(5));
  await d.getByRole('checkbox', { name: /Needs evidence/ }).uncheck();
  await d.getByRole('button', { name: 'Add action' }).click();
  const issueUrl = owner.url();
  await owner.goto('/risks/actions');
  await owner.getByRole('button', { name: /Update A-/ }).first().click();
  const u = owner.getByRole('dialog');
  await u.getByRole('combobox', { name: /Status/ }).selectOption('done');
  await u.getByRole('textbox', { name: /What was done/ }).fill('Moved and monitored for a week.');
  await u.getByRole('button', { name: 'Save changes' }).click();
  await owner.goto(issueUrl);
  await owner.getByRole('button', { name: 'Ask for validation' }).click();
  await owner.getByRole('dialog').getByRole('textbox', { name: /What was done/ }).fill('Scheduler moved; no misses since.');
  await owner.getByRole('dialog').getByRole('button', { name: 'Send for validation' }).click();
  await expect(owner.getByText('Waiting for someone independent to validate the fix.')).toBeVisible();

  const validator = await as('compliance');
  await validator.goto(issueUrl);
  await validator.getByRole('button', { name: 'Validate and close' }).click();
  await validator.getByRole('dialog').getByRole('textbox', { name: /What you checked/ }).fill('Checked a week of scheduler logs.');
  await validator.getByRole('dialog').getByRole('button', { name: 'Validate and close' }).click();
  await expect(validator.getByText('Issue closed')).toBeVisible();
});

test('13. a board pack is prepared, approved, released and read by the board', async ({ as }) => {
  const prep = await as('riskManager');
  await prep.goto('/reports/board-packs');
  await prep.getByRole('button', { name: 'New board pack' }).click();
  await prep.getByRole('dialog').getByRole('textbox', { name: /Period/ }).fill(quarter);
  await prep.getByRole('dialog').getByRole('button', { name: 'Assemble' }).click();
  await prep.getByRole('link', { name: new RegExp(quarter) }).first().click();
  for (const s of ['Summary', 'Risks', 'Appetite', 'Controls', 'Incidents', 'Issues', 'Outlook']) await prep.getByRole('textbox', { name: `Commentary on ${s}` }).fill(`${s}: steady quarter.`);
  await prep.getByRole('button', { name: 'Send for approval' }).click();
  await expect(prep.getByText('Sent for approval')).toBeVisible();

  const cro = await as('cro');
  await cro.goto('/work');
  await cro.getByRole('row', { name: new RegExp(`Board pack: ${quarter}`) }).getByRole('button', { name: /Decide/ }).click();
  await cro.getByRole('textbox', { name: 'Comment' }).fill('Approved for the board.');
  await cro.getByRole('button', { name: 'Approve', exact: true }).last().click();
  await cro.goto('/reports/board-packs');
  await cro.getByRole('link', { name: new RegExp(quarter) }).first().click();
  await cro.getByRole('button', { name: 'Release to the board' }).click();
  await expect(cro.getByText('Released to the board')).toBeVisible();

  const board = await as('board');
  await board.goto('/reports/board-packs');
  await board.getByRole('link', { name: new RegExp(quarter) }).click();
  await expect(board.getByText('Checked: unchanged since frozen')).toBeVisible();
});

test('14. a spreadsheet import checks every row before loading and balances afterwards', async ({ as }) => {
  const { code } = sandbox();
  const page = await as('admin');
  await page.goto('/import');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose a CSV file' }).click();
  const csv = `Risk,Department,Category,Owner,Ref\nATM cash shortfall ${stamp},FIN,OP_EXECUTION,finowner@${code}.example,L-1\nBad row,NOPE,OP_EXECUTION,nobody@x.in,L-2\n`;
  await (await chooser).setFiles({ name: 'legacy.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByRole('combobox', { name: 'What column Owner becomes' })).toHaveValue('ownerEmail');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText(/unknown org unit NOPE/)).toBeVisible();
  await page.getByRole('button', { name: 'Load 1 row' }).click();
  await expect(page.getByText(/Every row is accounted for/)).toBeVisible();
});

test('15. an administrator creates a role and gives it permissions', async ({ as }) => {
  const page = await as('admin');
  await page.goto('/admin/roles');
  await page.getByRole('button', { name: 'New role' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill(`Treasury reviewer ${stamp}`);
  await page.getByRole('textbox', { name: 'Code' }).fill(`TREASURY_${stamp.toUpperCase()}`.replace(/[^A-Z0-9_]/g, '_'));
  await page.getByRole('button', { name: 'Create role' }).click();
  await page.getByRole('checkbox', { name: 'Display risks' }).check();
  await page.getByRole('button', { name: /Save 1 permission/ }).click();
  await expect(page.getByText('Role saved')).toBeVisible();
  const roles = await apiAs('admin', 'GET', '/v1/roles');
  expect((roles.body as { name: string }[]).some((r) => r.name === `Treasury reviewer ${stamp}`)).toBe(true);
});
