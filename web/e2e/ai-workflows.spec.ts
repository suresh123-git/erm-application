import { apiAs, expect, test } from './fixtures';

/**
 * AI assistance, regulatory change, emerging risk and AI governance (F9) through the real screens,
 * against the API running the local stub model. The rules checked: nothing changes until a person
 * accepts, accepting needs the rights of doing it by hand, a reviewer records each regulatory
 * decision, and an AI assessment is approved by someone other than its assessor.
 */
test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36);
const first = async (who: Parameters<typeof apiAs>[0], path: string) => {
  const b = (await apiAs(who, 'GET', path)).body;
  return (Array.isArray(b) ? b : b.items)[0] as { id: string };
};

test('1. an administrator switches a task off and back on; the call log shows the prompt as sent', async ({ as }) => {
  const admin = await as('admin');
  await admin.goto('/admin/ai');
  await expect(admin.getByRole('heading', { level: 1, name: 'AI assistant' })).toBeVisible();
  await expect(admin.getByText(/tokens used this month/)).toBeVisible();
  await admin.getByRole('button', { name: 'Change limits and tasks' }).click();
  await admin.getByRole('dialog').getByRole('checkbox', { name: 'Possible duplicate risks' }).uncheck();
  await admin.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(admin.getByText('AI settings saved')).toBeVisible();

  const rm = await as('riskManager');
  const fraud = await first('riskManager', '/v1/risks?q=fraud&limit=1');
  await rm.goto(`/risks/${fraud.id}`);
  await expect(rm.getByRole('button', { name: 'Suggest a category' })).toBeVisible();
  await expect(rm.getByRole('button', { name: 'Look for duplicates' })).toHaveCount(0);

  await admin.getByRole('button', { name: 'Change limits and tasks' }).click();
  await admin.getByRole('dialog').getByRole('checkbox', { name: 'Possible duplicate risks' }).check();
  await admin.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  // The first save's toast may still be showing: either one will do.
  await expect(admin.getByText('AI settings saved').last()).toBeVisible();

  await admin.getByRole('link', { name: 'Open the call log' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'AI call log' })).toBeVisible();
  await admin.getByRole('table').getByRole('link').first().click();
  await expect(admin.getByRole('heading', { name: 'Prompt as sent' })).toBeVisible();
});

test('2. a suggested category is rejected with a reason, and nothing about the risk changes', async ({ as }) => {
  const page = await as('riskManager');
  const fraud = await first('riskManager', '/v1/risks?q=fraud&limit=1');
  const before = (await apiAs('riskManager', 'GET', `/v1/risks/${fraud.id}`)).body.categoryId;
  await page.goto(`/risks/${fraud.id}`);
  const card = page.locator('article.ai-card', { hasText: 'Risk category' }).first();
  await expect(card.getByText('Suggested by AI')).toBeVisible();
  await card.getByRole('button', { name: 'Reject' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: /^Why/ }).fill('Already reviewed by the risk committee');
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Suggestion rejected')).toBeVisible();
  expect((await apiAs('riskManager', 'GET', `/v1/risks/${fraud.id}`)).body.categoryId).toBe(before);

  // Asking again makes a new suggestion; the auditor sees it but can't decide.
  await page.getByRole('button', { name: 'Suggest a category' }).click();
  await expect(page.getByText('Suggestion ready below')).toBeVisible();
  const auditor = await as('auditor');
  await auditor.goto(`/risks/${fraud.id}`);
  await expect(auditor.locator('article.ai-card', { hasText: 'Waiting for a decision' }).first()).toBeVisible();
  await expect(auditor.locator('article.ai-card').getByRole('button', { name: 'Accept' })).toHaveCount(0);
});

test('3. a reviewer accepts part of the AI analysis and records that changes are needed', async ({ as }) => {
  const page = await as('compliance');
  await page.goto('/regulatory');
  await page.getByRole('button', { name: 'In review', exact: true }).click();
  await page.getByRole('link', { name: /patch internet-facing VPN appliances/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: /patch internet-facing VPN appliances/ })).toBeVisible();

  const summary = page.locator('article.ai-card', { hasText: 'Summary of a regulatory change' });
  await expect(summary.locator('mark')).toContainText('Organisations must patch internet-facing VPN appliances');
  await summary.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText('Suggestion accepted')).toBeVisible();
  await expect(page.getByText('CERT-In: Sample advisory: patch internet-facing VPN appliances.')).toBeVisible();

  const impacts = page.locator('article.ai-card', { hasText: 'Requirements a regulatory change affects' });
  const boxes = impacts.getByRole('checkbox');
  const n = await boxes.count();
  for (let i = 1; i < n; i++) await boxes.nth(i).uncheck();
  await impacts.getByRole('button', { name: 'Accept 1 selected' }).click();
  await expect(page.getByText('Suggestion accepted')).toBeVisible();
  const affected = page.getByRole('region', { name: 'Affected requirements' });
  await expect(affected.getByRole('listitem')).toHaveCount(1);

  await page.getByRole('button', { name: 'Record the decision' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('radio', { name: /Changes are needed/ }).check();
  await d.getByRole('button', { name: 'Save decision' }).click();
  await expect(d.getByText('Explain in at least 10 characters.')).toBeVisible();
  await d.getByRole('textbox', { name: /^Why/ }).fill('Our patching window for VPN appliances must shrink to 14 days.');
  await d.getByRole('button', { name: 'Save decision' }).click();
  await expect(page.getByText(/· Changes needed/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record the decision' })).toHaveCount(0);
});

test('4. an item is added by hand to a feed without RSS', async ({ as }) => {
  const page = await as('compliance');
  await page.goto('/regulatory/feeds');
  await page.getByRole('button', { name: /^Add an item to MeitY/ }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Title/ }).fill(`Sample notice for testing ${stamp}`);
  await d.getByRole('textbox', { name: /^Text/ }).fill('Sandbox sample written for testing; not issued by any regulator.');
  await d.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByText('Item added')).toBeVisible();
  await page.goto('/regulatory');
  await expect(page.getByRole('link', { name: `Sample notice for testing ${stamp}` })).toBeVisible();
});

test('5. an emerging risk is watched, a signal tagged through an AI suggestion, and another risk promoted', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/risks/emerging');
  await page.getByRole('button', { name: 'Watch a new risk' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^What could happen/ }).fill(`Stablecoin payments bypass our sanctions screening ${stamp}`);
  await d.getByRole('textbox', { name: /^Why it matters/ }).fill('Customers start paying suppliers in stablecoins outside our screening.');
  await d.getByRole('combobox', { name: /^When it could matter/ }).selectOption({ label: 'In 1–3 years' });
  await d.getByRole('button', { name: 'Start watching' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`Stablecoin payments.*${stamp}`) })).toBeVisible();

  await page.goto('/risks/signals');
  const pending = page.locator('li.sg-item', { hasText: 'Heat wave warning for Mumbai' });
  await pending.locator('article.ai-card').getByRole('button', { name: 'Reject' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByText('Suggestion rejected')).toBeVisible();
  await pending.getByRole('button', { name: /^Tag Heat wave/ }).click();
  const tag = page.getByRole('dialog');
  const er = tag.getByRole('combobox', { name: /^Emerging risk/ });
  await er.selectOption((await er.locator('option', { hasText: 'Heat waves overload the Mumbai data centre' }).getAttribute('value'))!);
  await tag.getByRole('combobox', { name: /^Direction/ }).selectOption({ label: 'Rising' });
  await tag.getByRole('button', { name: 'Save tags' }).click();
  await expect(pending.getByText('tagged by a person')).toBeVisible();

  await page.goto('/risks/emerging');
  await page.getByRole('link', { name: 'Heat waves overload the Mumbai data centre' }).click();
  await expect(page.getByText(/^1 signals in the last three months/)).toBeVisible();
  await page.getByRole('button', { name: 'Promote to the register' }).click();
  const pr = page.getByRole('dialog');
  await pr.getByRole('button', { name: 'Promote to the register' }).click();
  await expect(pr.getByText('Choose the unit that will own it.')).toBeVisible();
  await expect(pr.getByText('Choose a category for the register.')).toBeVisible();
  await pr.getByRole('combobox', { name: /^Owning unit/ }).selectOption({ index: 1 });
  await pr.getByRole('combobox', { name: /^Category/ }).selectOption({ index: 1 });
  await pr.getByRole('button', { name: 'Promote to the register' }).click();
  await expect(page.getByText(/Promoted as R-\d+/)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Heat waves overload the Mumbai data centre' })).toBeVisible();
});

test('6. facts found in a document are highlighted in its text and accepted', async ({ as }) => {
  const page = await as('finOwner');
  const ctl = await first('finOwner', '/v1/controls');
  await page.goto(`/controls/${ctl.id}`);
  await page.getByRole('tab', { name: 'Evidence', exact: true }).click();
  await page.getByRole('button', { name: 'Vendor bank change call-back log, Q3', exact: true }).click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.locator('.viewer__text mark').first()).toContainText('Period covered: 1 October 2026 to 31 December 2026.');
  const card = viewer.locator('article.ai-card', { hasText: 'Facts found in a document' });
  await expect(card.locator('blockquote mark').first()).toBeVisible();
  await card.getByRole('checkbox', { name: 'Include reviewer' }).uncheck();
  await card.getByRole('button', { name: 'Accept 3 selected' }).click();
  await expect(viewer.getByRole('heading', { name: 'Accepted facts' })).toBeVisible();
  await expect(viewer.getByRole('region', { name: 'Accepted facts' }).getByRole('listitem')).toHaveCount(3);
});

test('7. the risk manager adds an AI system; the CRO approves the credit model assessment', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/ai-governance');
  await page.getByRole('button', { name: 'Add an AI system' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(`Payment fraud detection model ${stamp}`);
  await d.getByRole('textbox', { name: /^What it is for/ }).fill('Scores outgoing payments for fraud and holds the risky ones.');
  await d.getByRole('combobox', { name: /^How it is provided/ }).selectOption({ label: 'Built in house' });
  await d.getByRole('combobox', { name: /^Owning unit/ }).selectOption({ index: 1 });
  await d.getByRole('checkbox', { name: 'Makes or shapes decisions about people' }).check();
  await d.getByRole('checkbox', { name: 'Customers', exact: true }).check();
  await d.getByRole('button', { name: 'Add system' }).click();
  await expect(page.getByRole('heading', { level: 1, name: new RegExp(`Payment fraud detection model ${stamp}`) })).toBeVisible();
  await expect(page.getByText('Makes or shapes decisions about people').first()).toBeVisible();

  await page.goto('/ai-governance');
  await page.getByRole('link', { name: 'Retail credit scoring model' }).click();
  await page.getByRole('link', { name: 'Open the assessment' }).click();
  await expect(page.getByText('Waiting for approval by someone who can approve AI assessments.')).toBeVisible();

  const cro = await as('cro');
  await cro.goto(page.url());
  await cro.getByRole('button', { name: 'Approve or return' }).click();
  const dd = cro.getByRole('dialog');
  await dd.getByRole('textbox', { name: /^Note/ }).fill('Gaps accepted for this year; review the map gaps in Q2.');
  await dd.getByRole('button', { name: 'Approve' }).click();
  await expect(cro.getByText(/Approved by Meera Iyer/)).toBeVisible();
});

test('8. the CRO drafts a summary from computed figures and accepts it with edits', async ({ as }) => {
  const page = await as('cro');
  await page.goto('/reports/narratives');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByText('Suggestion ready below')).toBeVisible();
  const card = page.locator('article.ai-card', { hasText: 'Waiting for a decision' }).first();
  await expect(card.locator('dl.ai-facts')).toBeVisible();
  await card.getByRole('textbox', { name: /^Draft/ }).fill('Our risk profile is steady this quarter, with no appetite breaches to escalate.');
  await card.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText('Suggestion accepted')).toBeVisible();
  await expect(page.getByText('Our risk profile is steady this quarter, with no appetite breaches to escalate.')).toBeVisible();
});
