import { apiAs, expect, test } from './fixtures';

/**
 * Third-party, continuity and cyber workflows (F6) through the real screens, including the
 * external vendor portal and the separation-of-duties rules the API enforces.
 */
test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36);
const VENDOR = `Ledgerline Collections ${stamp}`;
const PROCESS = `Loan disbursement ${stamp}`;
const PLAN = `Disbursement recovery plan ${stamp}`;
let inviteLink = '';
let vendorUrl = '';

test('1. a third-party manager records a vendor, and its tier follows its services', async ({ as }) => {
  const page = await as('tprm');
  await page.goto('/vendors');
  await page.getByRole('button', { name: 'New vendor' }).click();
  let d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(VENDOR);
  await d.getByRole('combobox', { name: /Org unit/ }).selectOption({ index: 2 });
  await d.getByRole('combobox', { name: /Relationship owner/ }).fill('Neha');
  await page.getByRole('option', { name: /Neha Gupta/ }).click();
  await d.getByRole('button', { name: 'Create vendor' }).click();
  await expect(page.getByRole('heading', { level: 1, name: VENDOR })).toBeVisible();
  vendorUrl = page.url();
  await expect(page.getByText('No services recorded yet, so it starts as low.')).toBeVisible();

  await page.getByRole('button', { name: 'Add service' }).click();
  d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Service/ }).fill('Loan collections and customer calls');
  await d.getByRole('combobox', { name: /Data it can reach/ }).selectOption('personal');
  await d.getByRole('combobox', { name: /How hard it is to replace/ }).selectOption('hard');
  await d.getByRole('checkbox', { name: 'Material outsourcing' }).check();
  await d.getByRole('checkbox', { name: 'Customers see it' }).check();
  await d.getByRole('button', { name: 'Add service' }).click();
  await expect(page.getByText('Service saved. The vendor is now Critical.')).toBeVisible();
  await expect(page.getByText('Material outsourcing', { exact: true })).toBeVisible();
  await expect(page.getByText('+3')).toBeVisible();
});

test('2. a contract without key clauses shows its gaps against the outsourcing directions', async ({ as }) => {
  const page = await as('tprm');
  await page.goto(vendorUrl);
  await page.getByRole('tab', { name: /Contracts/ }).click();
  await page.getByRole('button', { name: 'New contract' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /Contract title/ }).fill('Collections services agreement');
  await d.getByRole('checkbox', { name: 'Audit rights' }).check();
  await d.getByRole('spinbutton', { name: /Breach notice/ }).fill('48');
  await d.getByRole('button', { name: 'Create contract' }).click();
  await expect(page.getByText('This contract is missing 4 things the outsourcing directions expect:')).toBeVisible();
  await expect(page.getByText('Breach notice of 48 hours is longer than the 6-hour regulator clock')).toBeVisible();
});

test('3. someone at the vendor is invited and a questionnaire is sent to them', async ({ as }) => {
  const page = await as('tprm');
  await page.goto(vendorUrl);
  await page.getByRole('tab', { name: 'Portal people' }).click();
  await page.getByRole('button', { name: 'Invite someone' }).click();
  let d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill('Rekha Iyer');
  await d.getByRole('textbox', { name: /Email/ }).fill(`rekha@ledgerline-${stamp}.example`);
  await d.getByRole('button', { name: 'Send invitation' }).click();
  inviteLink = (await page.locator('.secret__value').textContent())!.trim();
  expect(inviteLink).toMatch(/\/vendor\?invite=[\w-]{20,}$/);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();

  await page.getByRole('button', { name: 'Start an assessment' }).click();
  d = page.getByRole('dialog');
  await d.getByRole('button', { name: 'Start an assessment' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Assessment of ${VENDOR}` })).toBeVisible();
  await page.getByRole('button', { name: 'Send to the vendor' }).click();
  await expect(page.getByText('The vendor is answering it in the portal.')).toBeVisible();
});

test('4. the vendor answers in the portal, without seeing any score, and submits', async ({ as }) => {
  const page = await as('employee');
  await page.goto(new URL(inviteLink).pathname + new URL(inviteLink).search);
  await expect(page.getByRole('heading', { name: 'Your questionnaires' })).toBeVisible();
  await expect(page).not.toHaveURL(/invite=/);
  await page.getByRole('link', { name: 'Vendor security and resilience baseline' }).click();
  const yes = async (q: string, v = 'Yes') => page.getByRole('group', { name: new RegExp(q) }).getByLabel(v, { exact: true }).check();
  await yes('ISO/IEC 27001');
  await yes('SOC 2 Type II', 'No');
  await page.getByRole('textbox', { name: /accountable for information security/ }).fill('Arvind Rao, CISO');
  await page.getByRole('button', { name: 'Save progress' }).click();
  await expect(page.getByText('Your answers are saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByText(/required questions? left/).first()).toBeVisible();
  await expect(page.locator('.field__error').first()).toHaveText('an answer is required');
  await yes('stored and processed in India');
  await page.getByRole('group', { name: /encrypted at rest/ }).getByLabel('Encrypted with keys you manage').check();
  await yes('DPDP Act');
  await page.getByRole('group', { name: /security incident/ }).getByLabel('Within 6 hours').check();
  await yes('multi-factor authentication');
  await page.getByRole('group', { name: /penetration test/ }).getByLabel('Within 12 months').check();
  await yes('business continuity plan');
  await yes('use subcontractors');
  await page.getByRole('textbox', { name: /List the subcontractors/ }).fill('CallPoint BPO, outbound calls');
  await yes('return our data');
  await expect(page.getByText('Every required question is answered.')).toBeVisible();
  await expect(page.getByText(/score|rating/i)).toHaveCount(0);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('heading', { name: 'Your questionnaires' })).toBeVisible();
  await expect(page.getByText('Submitted')).toBeVisible();
});

test('5. the third-party manager reviews the answers and completes the assessment with a finding', async ({ as }) => {
  const page = await as('tprm');
  await page.goto('/vendors/assessments');
  await page.getByRole('link', { name: VENDOR }).click();
  await expect(page.getByText('Arvind Rao, CISO')).toBeVisible();
  await page.getByRole('button', { name: 'Review' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByText(/Starting from Critical with a score of \d+, the residual rating is/)).toBeVisible();
  await d.getByRole('textbox', { name: /Review note/ }).fill('Good answers; SOC 2 report still missing.');
  await d.getByRole('button', { name: 'Add a finding' }).click();
  await d.getByRole('textbox', { name: /Finding 1/ }).fill('Provide a SOC 2 Type II report');
  await d.getByRole('button', { name: 'Complete' }).click();
  await expect(page.getByText('Assessment completed')).toBeVisible();
  await expect(page.getByRole('link', { name: `${VENDOR}: Provide a SOC 2 Type II report` })).toBeVisible();
  await page.goto(vendorUrl);
  await expect(page.getByText('Never assessed')).toHaveCount(0);
});

test('6. a questionnaire is built with a scored choice question and published', async ({ as }) => {
  const page = await as('tprm');
  await page.goto('/vendors/questionnaires');
  await page.getByRole('button', { name: 'New questionnaire' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(`Collections agency due diligence ${stamp}`);
  await d.getByRole('textbox', { name: /^Code/ }).fill(`COLLECT_${stamp.toUpperCase()}`);
  await d.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Collections agency due diligence/ })).toBeVisible();
  await page.getByRole('button', { name: 'Add a question' }).click();
  const q2 = page.getByRole('group', { name: 'Question 2' });
  await q2.getByRole('textbox', { name: /^Question/ }).fill('How are call recordings kept?');
  await q2.getByRole('combobox', { name: /^Answer/ }).selectOption('choice');
  await q2.getByRole('textbox', { name: /Option 1/ }).fill('Encrypted, deleted after 90 days');
  await q2.getByRole('textbox', { name: /Option 2/ }).fill('Not kept');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText('Published. New assessments use this version.')).toBeVisible();
  await expect(page.getByText('This version is frozen. Start a new version to change it.')).toBeVisible();
});

test('7. a BIA is checked as it is written, then approved by someone other than its preparer', async ({ as }) => {
  const page = await as('bcm');
  await page.goto('/continuity/processes');
  await page.getByRole('button', { name: 'New process' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /Process name/ }).fill(PROCESS);
  await d.getByRole('combobox', { name: /Org unit/ }).selectOption({ index: 2 });
  await d.getByRole('combobox', { name: /^Owner/ }).fill('Neha');
  await page.getByRole('option', { name: /Neha Gupta/ }).click();
  await d.getByRole('button', { name: 'Create process' }).click();
  await expect(page.getByRole('heading', { level: 1, name: PROCESS })).toBeVisible();
  const processUrl = page.url();
  await page.getByRole('link', { name: 'Start the BIA' }).click();
  await page.getByRole('combobox', { name: 'Customers impact after 24 h' }).selectOption('4');
  await page.getByRole('combobox', { name: 'Customers impact after 3 days' }).selectOption('5');
  await page.getByRole('spinbutton', { name: /Recovery time objective/ }).fill('12');
  await page.getByRole('spinbutton', { name: /Maximum tolerable disruption/ }).fill('48');
  await page.getByRole('textbox', { name: /Why these targets/ }).fill('Customers miss payouts and complain within a day.');
  await page.getByRole('button', { name: 'Save as draft' }).click();
  await expect(page.getByText('Impact is rated severe after 24 h, so the maximum tolerable disruption can’t be longer than that.')).toBeVisible();
  await page.getByRole('spinbutton', { name: /Maximum tolerable disruption/ }).fill('24');
  await expect(page.getByText('On approval the process will be rated High.')).toBeVisible();
  await page.getByRole('button', { name: 'Save as draft' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`BIA v1: ${PROCESS}`) })).toBeVisible();
  const biaUrl = page.url();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('You prepared this BIA, so someone else has to approve it.')).toBeVisible();

  const approver = await as('opsHead');
  await approver.goto(biaUrl);
  await approver.getByRole('button', { name: 'Approve' }).click();
  await expect(approver.getByRole('dialog')).toContainText('The process gets a recovery time of 12 h and is rated High.');
  await approver.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(approver.getByText('Approved. The process’s targets are updated.')).toBeVisible();
  await approver.goto(processUrl);
  await expect(approver.getByText('No approved continuity plan covers this process')).toBeVisible();
});

test('8. a plan is written, approved, exercised, and a missed recovery target raises an issue', async ({ as }) => {
  const page = await as('bcm');
  await page.goto('/continuity/plans/new');
  await page.getByRole('textbox', { name: /^Title/ }).fill(PLAN);
  await page.getByRole('combobox', { name: /Org unit/ }).selectOption({ index: 2 });
  await page.getByRole('combobox', { name: /^Owner/ }).fill('Neha');
  await page.getByRole('option', { name: /Neha Gupta/ }).click();
  await page.getByRole('checkbox', { name: new RegExp(PROCESS) }).check();
  await page.getByRole('textbox', { name: /^Scope/ }).fill('Paying out approved loans when the disbursement system is down.');
  await page.getByRole('textbox', { name: /When to activate it/ }).fill('Activate when no disbursement has gone out for two hours.');
  await page.getByRole('textbox', { name: /Role 1/ }).fill('Plan lead');
  await page.getByRole('textbox', { name: /Step 1/ }).fill('Switch payouts to the bank portal with dual approval');
  await page.getByRole('button', { name: 'Create the draft' }).click();
  await expect(page.getByRole('heading', { level: 1, name: PLAN })).toBeVisible();
  const planUrl = page.url();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('You wrote this version, so someone else has to approve it.')).toBeVisible();

  const approver = await as('opsHead');
  await approver.goto(planUrl);
  await approver.getByRole('button', { name: 'Approve' }).click();
  await approver.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(approver.getByText('Approved. This version is now in force.')).toBeVisible();

  await page.goto(planUrl);
  await page.getByRole('button', { name: 'Schedule an exercise' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('combobox', { name: /Kind of exercise/ }).selectOption('simulation');
  await d.getByRole('combobox', { name: /^Lead/ }).fill('Kavya');
  await page.getByRole('option', { name: /Kavya Rao/ }).click();
  await d.getByRole('button', { name: 'Schedule' }).click();
  await page.getByRole('button', { name: 'Record the results' }).click();
  const r = page.getByRole('dialog');
  await r.getByRole('spinbutton', { name: `Hours to recover ${PROCESS}` }).fill('18');
  await r.getByRole('spinbutton', { name: /Participants/ }).fill('9');
  await r.getByRole('textbox', { name: /Lessons learned/ }).fill('The bank portal needed a second approver who was on leave.');
  await r.getByRole('button', { name: 'Save the results' }).click();
  await expect(page.getByText('Results recorded')).toBeVisible();
  await expect(page.getByText('Some targets were missed or gaps were found. An issue was raised for the plan owner.')).toBeVisible();
  await expect(page.getByText('Missed', { exact: true })).toBeVisible();
});

test('9. a critical finding can only be accepted under a risk, for at most 180 days', async ({ as }) => {
  const page = await as('security');
  await page.goto('/cyber/findings?severity=critical');
  await page.getByRole('link', { name: /Remote code execution/ }).click();
  await page.getByRole('button', { name: 'Decide' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Accept the risk for now').check();
  await d.getByRole('textbox', { name: /^Note/ }).fill('Vendor patch due next week; WAF rule blocks the exploit meanwhile.');
  await d.getByRole('button', { name: 'Accept the risk for now' }).click();
  await expect(d.getByText('Choose the risk it is accepted under.')).toBeVisible();
  await d.getByRole('searchbox', { name: 'Find' }).fill('Ransomware');
  await expect(d.getByRole('combobox', { name: /Accepted under the risk/ }).locator('option').nth(1)).toBeAttached();
  await d.getByRole('combobox', { name: /Accepted under the risk/ }).selectOption({ index: 1 });
  await d.getByRole('button', { name: 'Accept the risk for now' }).click();
  await expect(page.getByText(/The risk is accepted until/)).toBeVisible();
  await page.goto('/cyber');
  await expect(page.locator('.facts__row', { hasText: 'Accepted risks' })).toContainText('1');
});

test('10. linking an asset to a risk shows its findings in the risk’s cyber exposure', async ({ as }) => {
  const page = await as('security');
  await page.goto('/cyber/assets');
  await page.getByRole('link', { name: 'Payments database' }).click();
  await page.getByRole('button', { name: 'Link a risk or control' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('searchbox', { name: 'Find' }).fill('Personal data exposed');
  await expect(d.getByRole('combobox', { name: /^Risk/ }).locator('option').nth(1)).toBeAttached();
  await d.getByRole('combobox', { name: /^Risk/ }).selectOption({ index: 1 });
  await d.getByRole('button', { name: 'Link' }).click();
  await expect(page.getByRole('link', { name: 'Personal data exposed through misconfigured cloud storage' })).toBeVisible();
  const cro = await as('cro');
  await cro.goto('/cyber/exposure');
  await expect(cro.getByRole('row', { name: /Personal data exposed/ })).toBeVisible();
  const exposure = await apiAs('cro', 'GET', '/v1/cyber/exposure-by-risk');
  expect((exposure.body as { title: string; openFindings: number }[]).find((r) => r.title.startsWith('Personal data exposed'))?.openFindings).toBe(1);
});
