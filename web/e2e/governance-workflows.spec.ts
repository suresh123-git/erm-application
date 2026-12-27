import { expect, test } from './fixtures';

/**
 * Internal audit and policy workflows (F7) through the real screens, including the
 * separation-of-duties rules the API enforces: a plan's preparer can't approve it, a workpaper's
 * preparer can't sign it off, only the named reviewer issues a report, and a policy version's
 * author can't approve it.
 */
test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36);
const ENTITY = `Treasury dealing ${stamp}`;
const ENGAGEMENT = `Treasury dealing review ${stamp}`;
const FINDING = `Dealer limits overridden without approval ${stamp}`;
const POLICY = `Treasury dealing policy ${stamp}`;
const CAMPAIGN = `Treasury policy confirmation ${stamp}`;
const TECH = '\u2003Technology';
const FIN = '\u2003Finance';
const plusDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
let entityUrl = '';
let engagementUrl = '';
let workpaperUrl = '';
let findingUrl = '';
let policyUrl = '';

const pickPerson = async (page: import('@playwright/test').Page, scope: import('@playwright/test').Locator, label: RegExp, name: string, option: RegExp) => {
  await scope.getByRole('combobox', { name: label }).fill(name);
  await page.getByRole('option', { name: option }).click();
};

test('1. the chief audit executive adds an entity, links a risk, and sees why it ranks where it does', async ({ as }) => {
  const page = await as('cae');
  await page.goto('/audit/universe');
  await page.getByRole('button', { name: 'Add entity' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(ENTITY);
  await d.getByRole('combobox', { name: /^Unit/ }).selectOption({ label: FIN });
  await pickPerson(page, d, /^Auditee/, 'Neha', /Neha Gupta/);
  await d.getByRole('combobox', { name: /Inherent risk/ }).selectOption('5');
  await d.getByRole('combobox', { name: /Control environment/ }).selectOption('2');
  await d.getByRole('checkbox', { name: 'A regulator expects this to be audited' }).check();
  await d.getByRole('button', { name: 'Add entity' }).click();
  await expect(page.getByRole('heading', { level: 1, name: ENTITY })).toBeVisible();
  entityUrl = page.url();
  await expect(page.getByText('Never audited', { exact: true })).toBeVisible();
  await expect(page.getByText('Regulatory requirement to audit')).toBeVisible();

  await page.getByRole('button', { name: 'Link a record' }).click();
  const l = page.getByRole('dialog');
  await l.getByRole('searchbox', { name: /Find a risk/ }).fill('fraud');
  await l.getByRole('combobox', { name: /^Risk/ }).selectOption({ index: 1 });
  await l.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(page.getByText('Links saved')).toBeVisible();
  await expect(page.getByRole('link', { name: /Payment fraud/ })).toBeVisible();
});

test('2. a new plan version is changed and sent for approval; its preparer can’t approve it, the committee chair does', async ({ as }) => {
  const page = await as('cae');
  await page.goto('/audit/plans');
  await page.getByRole('link', { name: /plan, version 1/ }).click();
  await page.getByRole('button', { name: 'Start a new version' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Propose plan' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /plan, version 2/ })).toBeVisible();
  const planUrl = page.url();

  // A new, never-audited regulatory entity scores high enough to be proposed by itself.
  await expect(page.locator('.plan-item', { hasText: ENTITY })).toContainText('Due for audit.');
  await page.getByRole('button', { name: 'Change the plan' }).click();
  const added = page.locator('.plan-item', { hasText: ENTITY });
  await added.getByRole('spinbutton', { name: /Days/ }).fill('0');
  await page.getByRole('button', { name: 'Save plan' }).click();
  await expect(page.getByText(`Give planned days for ${ENTITY}, up to 1,000.`)).toBeVisible();
  await added.getByRole('spinbutton', { name: /Days/ }).fill('12');
  await added.getByRole('combobox', { name: /Quarter/ }).selectOption('2');
  await page.getByRole('button', { name: 'Save plan' }).click();
  await expect(page.getByText('Plan saved')).toBeVisible();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('You prepared this plan, so someone else records the approval.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  const chair = await as('auditChair');
  await chair.goto(planUrl);
  await chair.getByRole('button', { name: 'Approve' }).click();
  await chair.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(chair.getByText('Plan approved')).toBeVisible();
  await expect(chair.getByText(/Approved ·/)).toBeVisible();
});

test('3. an engagement is planned from the approved plan and its lead starts fieldwork', async ({ as }) => {
  const page = await as('cae');
  await page.goto(entityUrl);
  await page.getByRole('button', { name: 'Plan an engagement' }).click();
  const d = page.getByRole('dialog');
  await expect(d.getByRole('checkbox', { name: /Part of the approved plan/ })).toBeChecked();
  await d.getByRole('textbox', { name: /^Title/ }).fill(ENGAGEMENT);
  await d.getByRole('textbox', { name: /^Scope/ }).fill('Deals booked in the last two quarters and the limit checks around them.');
  await d.getByRole('textbox', { name: /^Objectives/ }).fill('Confirm that dealer limits are enforced and overrides approved.');
  await pickPerson(page, d, /^Lead auditor/, 'Rohan', /Rohan Mehta/);
  await pickPerson(page, d, /^Reviewer/, 'Lakshmi', /Lakshmi Narayan/);
  await d.getByRole('button', { name: 'Create engagement' }).click();
  await expect(page.getByRole('heading', { level: 1, name: ENGAGEMENT })).toBeVisible();
  engagementUrl = page.url();
  // Only the lead moves the engagement on.
  await expect(page.getByRole('button', { name: 'Start fieldwork' })).toHaveCount(0);

  const lead = await as('intAuditor');
  await lead.goto(engagementUrl);
  await lead.getByRole('button', { name: 'Start fieldwork' }).click();
  await expect(lead.getByText('Stage changed')).toBeVisible();
  await expect(lead.getByRole('region', { name: 'Before the report can be issued' })).toContainText('Add at least one workpaper.');
});

test('4. a workpaper is prepared, sent back with a note, answered and signed off by the reviewer', async ({ as }) => {
  const lead = await as('intAuditor');
  await lead.goto(engagementUrl);
  await lead.getByRole('button', { name: 'Add workpaper' }).click();
  const d = lead.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Reference/ }).fill('TD-01');
  await d.getByRole('textbox', { name: /^Title/ }).fill('Limit override sample');
  await d.getByRole('textbox', { name: /^Procedure/ }).fill('Select 30 deals and check each limit override has an approval before execution.');
  await d.getByRole('button', { name: 'Add workpaper' }).click();
  await expect(lead.getByRole('heading', { level: 1, name: 'TD-01 Limit override sample' })).toBeVisible();
  workpaperUrl = lead.url();

  await lead.getByRole('button', { name: 'Sign as prepared' }).click();
  await expect(lead.getByText('Record the results. Choose a conclusion.')).toBeVisible();
  await lead.getByRole('button', { name: 'Record results' }).click();
  await lead.getByRole('spinbutton', { name: /Sample size/ }).fill('30');
  await lead.getByRole('spinbutton', { name: /Exceptions/ }).fill('2');
  await lead.getByRole('textbox', { name: /^Results/ }).fill('Two overrides were executed before the head of treasury approved them.');
  await lead.getByRole('combobox', { name: /Conclusion/ }).selectOption('exception');
  await lead.getByRole('button', { name: 'Save results' }).click();
  await expect(lead.getByText('Results saved')).toBeVisible();
  await lead.getByRole('button', { name: 'Sign as prepared' }).click();
  await expect(lead.getByText('Signed as prepared. Waiting for the reviewer.')).toBeVisible();

  const reviewer = await as('cae');
  await reviewer.goto(workpaperUrl);
  await reviewer.getByRole('button', { name: 'Send back with a note' }).click();
  await reviewer.getByRole('dialog').getByRole('textbox', { name: /^Note/ }).fill('Name the two deals and attach the approval emails.');
  await reviewer.getByRole('dialog').getByRole('button', { name: 'Send back' }).click();
  await expect(reviewer.getByText('Sent back to the preparer')).toBeVisible();

  await lead.reload();
  await expect(lead.getByText('Answer the open review note before signing as prepared.')).toBeVisible();
  await lead.getByRole('textbox', { name: /Your answer/ }).fill('Deals 4471 and 4502; emails added to the evidence.');
  await lead.getByRole('button', { name: 'Answer note' }).click();
  await expect(lead.getByText('Answer saved')).toBeVisible();
  await lead.getByRole('button', { name: 'Sign as prepared' }).click();
  await expect(lead.getByText('Signed as prepared. Waiting for the reviewer.')).toBeVisible();
  await expect(lead.getByRole('button', { name: 'Sign off' })).toHaveCount(0);

  await reviewer.reload();
  await reviewer.getByRole('button', { name: 'Sign off' }).click();
  await expect(reviewer.getByText('Workpaper signed off')).toBeVisible();
});

test('5. a finding goes to Finance, who agree and commit to an action from My work', async ({ as }) => {
  const lead = await as('intAuditor');
  await lead.goto(engagementUrl);
  await lead.getByRole('tab', { name: /Findings/ }).click();
  await lead.getByRole('button', { name: 'Raise a finding' }).click();
  const d = lead.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Title/ }).fill(FINDING);
  await d.getByRole('combobox', { name: /^Rating/ }).selectOption('high');
  await d.getByRole('textbox', { name: /^What we found/ }).fill('Two of 30 limit overrides were executed before approval.');
  await d.getByRole('textbox', { name: /^What should happen/ }).fill('The dealing procedure requires approval before any override.');
  await d.getByRole('textbox', { name: /^Why it matters/ }).fill('A dealer could exceed limits and cause losses.');
  await d.getByRole('textbox', { name: /^What should change/ }).fill('Block overrides in the dealing system until approved.');
  await d.getByRole('checkbox', { name: 'TD-01 Limit override sample' }).check();
  await d.getByRole('button', { name: 'Raise a finding' }).click();
  await expect(lead.getByRole('heading', { level: 1, name: FINDING })).toBeVisible();
  findingUrl = lead.url();
  await lead.getByRole('button', { name: 'Ask management to respond' }).click();
  await lead.getByRole('dialog').getByRole('button', { name: 'Ask for response' }).click();
  await expect(lead.getByText('Response requested')).toBeVisible();

  const fin = await as('finOwner');
  await fin.goto('/work?tab=governance');
  await fin.getByRole('link', { name: FINDING }).click();
  await fin.getByRole('radio', { name: 'Agreed', exact: true }).check();
  await fin.getByRole('textbox', { name: /^Your response/ }).fill('We agree and will block overrides until approved.');
  await fin.getByRole('button', { name: 'Send response' }).click();
  await expect(fin.getByRole('alert')).toContainText('Describe the action you will take.');
  await fin.getByRole('textbox', { name: /^Agreed action/ }).fill('Configure the dealing system to hold overrides until the head of treasury approves.');
  await pickPerson(fin, fin.locator('main'), /^Action owner/, 'Neha', /Neha Gupta/);
  await fin.getByLabel(/Target date/).fill(plusDays(45));
  await fin.getByRole('button', { name: 'Send response' }).click();
  await expect(fin.getByText('Response sent to the audit team')).toBeVisible();
  await expect(fin.getByText('Agreed', { exact: true })).toBeVisible();
});

test('6. only the named reviewer issues the report, and the agreed action becomes an issue', async ({ as }) => {
  const lead = await as('intAuditor');
  await lead.goto(engagementUrl);
  await lead.getByRole('button', { name: 'Move to reporting' }).click();
  await expect(lead.getByText('Stage changed')).toBeVisible();
  await expect(lead.getByRole('button', { name: 'Issue the report' })).toHaveCount(0);

  const reviewer = await as('cae');
  await reviewer.goto(engagementUrl);
  await expect(reviewer.getByText('Everything is signed off and answered: the reviewer can issue the report.')).toBeVisible();
  await reviewer.getByRole('button', { name: 'Issue the report' }).click();
  const d = reviewer.getByRole('dialog');
  await d.getByRole('combobox', { name: /^Opinion/ }).selectOption('needs_improvement');
  await d.getByRole('textbox', { name: /^Summary/ }).fill('Dealer limits are mostly enforced, but overrides can run ahead of approval.');
  await d.getByRole('button', { name: 'Issue report' }).click();
  await expect(reviewer.getByText('Report issued')).toBeVisible();
  await reviewer.getByRole('link', { name: 'View report' }).click();
  await expect(reviewer.getByText(/Report fingerprint/)).toBeVisible();
  await expect(reviewer.getByText(/Tracked as issue/)).toBeVisible();

  await reviewer.goto(findingUrl);
  await expect(reviewer.getByText('The agreed action is being tracked as an issue.')).toBeVisible();
});

test('7. an external auditor gets access for at most 180 days, and what they open is logged', async ({ as }) => {
  const page = await as('cae');
  await page.goto('/audit/access');
  await page.getByRole('button', { name: 'Give access' }).click();
  const d = page.getByRole('dialog');
  await pickPerson(page, d, /^Person/, 'Deepa', /Deepa Menon/);
  await d.getByRole('combobox', { name: /^Unit/ }).selectOption({ label: TECH });
  await d.getByLabel(/^Until/).fill(plusDays(200));
  await d.getByRole('textbox', { name: /^Reason/ }).fill('IT general controls review for the statutory audit.');
  await d.getByRole('button', { name: 'Give access' }).click();
  await expect(d.getByText('Access must end within 180 days of its start.')).toBeVisible();
  await d.getByLabel(/^Until/).fill(plusDays(30));
  await d.getByRole('button', { name: 'Give access' }).click();
  await expect(page.getByText('Access given')).toBeVisible();

  const ext = await as('extAuditor');
  await ext.goto('/risks');
  await expect(ext.getByRole('heading', { level: 1 })).toBeVisible();

  await page.reload();
  const row = page.getByRole('row', { name: /IT general controls review/ });
  await row.getByRole('button', { name: /View log for Deepa Menon/ }).click();
  await expect(page.getByRole('dialog').getByRole('table')).toContainText('/v1/');
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await row.getByRole('button', { name: /End access for Deepa Menon/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End access' }).click();
  await expect(page.getByText('Access ended')).toBeVisible();
});

test('8. a new policy is approved by someone other than its author and is then in force for everyone', async ({ as }) => {
  const page = await as('policyMgr');
  await page.goto('/policies');
  await page.getByRole('button', { name: 'New policy' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Title/ }).fill(POLICY);
  await d.getByRole('combobox', { name: /^Category/ }).selectOption('finance');
  await d.getByRole('combobox', { name: /^Unit/ }).selectOption({ index: 1 });
  await pickPerson(page, d, /^Owner/, 'Neha', /Neha Gupta/);
  await d.getByRole('textbox', { name: /^Text/ }).fill('Purpose. Dealers stay within approved limits.\n\nOverrides. Every override is approved by the head of treasury before the deal is executed.');
  await d.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { level: 1, name: POLICY })).toBeVisible();
  policyUrl = page.url();
  await page.getByRole('link', { name: 'Open version 1' }).click();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('You wrote this version, so someone else approves it.')).toBeVisible();
  const versionUrl = page.url();

  const approver = await as('compliance');
  await approver.goto(versionUrl);
  await approver.getByRole('button', { name: 'Approve' }).click();
  await approver.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(approver.getByText('Approved and now in force')).toBeVisible();

  const employee = await as('employee');
  await employee.goto('/policies');
  await employee.getByRole('link', { name: POLICY }).click();
  await expect(employee.getByText('Every override is approved by the head of treasury before the deal is executed.')).toBeVisible();
  await expect(employee.getByRole('button', { name: 'Start a new version' })).toHaveCount(0);
});

test('9. a revision shows the approver exactly what changes', async ({ as }) => {
  const page = await as('policyMgr');
  await page.goto(policyUrl);
  await page.getByRole('button', { name: 'Start a new version' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('button', { name: 'Save draft' }).click();
  await expect(d.getByText('The text is the same as the version in force. Record a review with no change instead.')).toBeVisible();
  const text = d.getByRole('textbox', { name: /^Text/ });
  await text.fill(`${await text.inputValue()}\n\nAudit trail. The dealing system records who approved each override and when.`);
  await d.getByRole('textbox', { name: /^What changes and why/ }).fill('Adds the audit trail the internal audit asked for.');
  await d.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /version 2/ })).toBeVisible();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  const versionUrl = page.url();

  const approver = await as('compliance');
  await approver.goto(versionUrl);
  await expect(approver.getByRole('heading', { name: 'Changes from version 1' })).toBeVisible();
  await expect(approver.locator('ins')).toContainText('Audit trail. The dealing system records who approved each override and when.');
  await approver.getByRole('button', { name: 'Approve' }).click();
  await approver.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(approver.getByText('Approved and now in force')).toBeVisible();
});

test('10. people confirm the exact text they read, and the campaign shows who has', async ({ as }) => {
  const page = await as('policyMgr');
  await page.goto('/policies/campaigns');
  await page.getByRole('button', { name: 'New campaign' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Title/ }).fill(CAMPAIGN);
  await d.getByRole('checkbox', { name: new RegExp(POLICY) }).check();
  await d.getByRole('checkbox', { name: TECH.trim(), exact: true }).check();
  await d.getByRole('button', { name: 'Create campaign' }).click();
  await expect(page.getByRole('heading', { level: 1, name: CAMPAIGN })).toBeVisible();
  const campaignUrl = page.url();
  await page.getByRole('button', { name: 'Launch' }).click();
  await expect(page.getByText('Campaign launched; people have been asked')).toBeVisible();

  const employee = await as('employee');
  await employee.goto('/policies/confirm');
  const card = employee.getByRole('region', { name: CAMPAIGN });
  await card.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(card.getByText('Tick each policy to show you have read it.')).toBeVisible();
  await expect(card.getByText('Audit trail. The dealing system records who approved each override and when.')).toBeVisible();
  await card.getByRole('checkbox', { name: `I have read ${POLICY} and will follow it` }).check();
  await card.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(employee.getByText('Your answer is recorded')).toBeVisible();

  await page.goto(campaignUrl);
  await page.getByRole('button', { name: 'Confirmed' }).click();
  await expect(page.getByRole('row', { name: /Ravi Kumar/ })).toContainText('Confirmed');
});
