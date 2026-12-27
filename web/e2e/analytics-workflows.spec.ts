import { apiAs, expect, test } from './fixtures';

/**
 * Quantification, risk graph and analytics workflows (F8) through the real screens, including
 * the rules the API enforces: the author of a loss scenario can't approve it, a chain of causes
 * can't loop, a bow-tie barrier must be a control linked to the risk, and correlations must be
 * able to hold together.
 */
test.describe.configure({ mode: 'serial' });

const stamp = Date.now().toString(36);
const SCENARIO = `Vendor master data altered by an insider ${stamp}`;
const PORTFOLIO = `Payment losses ${stamp}`;
const REPORT = `Risks by band ${stamp}`;
let scenarioUrl = '';

const riskId = async (q: string) => ((await apiAs('riskManager', 'GET', `/v1/risks?q=${encodeURIComponent(q)}&limit=1`)).body.items[0] as { id: string }).id;

test('1. the risk manager estimates a loss from the risk page and simulates it', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto(`/risks/${await riskId('fraud')}`);
  await page.getByRole('tab', { name: 'Loss estimates', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Payment diverted through a false bank detail change' })).toBeVisible();
  await page.getByRole('button', { name: 'New scenario' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('button', { name: 'Create scenario' }).click();
  await expect(d.getByText('Explain the numbers in at least 10 characters.')).toBeVisible();
  await d.getByRole('textbox', { name: /^Name/ }).fill(SCENARIO);
  await d.getByRole('textbox', { name: /^Fewest a year/ }).fill('0.1');
  await d.getByRole('textbox', { name: /^Most likely/ }).fill('0.3');
  await d.getByRole('textbox', { name: /^Most a year/ }).fill('0.2');
  await d.getByRole('textbox', { name: /^Low end/ }).fill('200000');
  await d.getByRole('textbox', { name: /^High end/ }).fill('8000000');
  await d.getByRole('textbox', { name: /^Why these numbers/ }).fill('One insider case in the last decade; amounts from our payment runs.');
  await d.getByRole('button', { name: 'Create scenario' }).click();
  await expect(d.getByText('Keep fewest ≤ most likely ≤ most.')).toBeVisible();
  await d.getByRole('textbox', { name: /^Most a year/ }).fill('1');
  await expect(d.getByText('₹80 lakh')).toBeVisible();
  await d.getByRole('button', { name: 'Create scenario' }).click();
  await expect(page.getByRole('heading', { level: 1, name: SCENARIO })).toBeVisible();
  scenarioUrl = page.url();
  await expect(page.getByText('Run the simulation before this scenario can be approved.')).toBeVisible();

  await page.getByRole('button', { name: 'Run simulation' }).click();
  const r = page.getByRole('dialog');
  await r.getByRole('textbox', { name: /^Seed/ }).fill('2026');
  await r.getByRole('button', { name: 'Run simulation' }).click();
  await expect(page.getByRole('img', { name: /Loss exceedance curve/ })).toBeVisible();
  await expect(page.getByText('1-in-100-year loss', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Waiting for approval by someone who can approve loss estimates.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  // the chart's table view carries the same curve in words
  await page.getByRole('button', { name: 'Show as table' }).click();
  await expect(page.getByRole('columnheader', { name: 'Chance of more in a year' })).toBeVisible();

  // a replay reproduces the stored run exactly
  await page.getByRole('button', { name: /^Replay the run from/ }).first().click();
  await expect(page.getByText('Replay matched the stored result')).toBeVisible();
});

test('2. the CRO approves the estimate; the auditor can only read it', async ({ as }) => {
  const cro = await as('cro');
  await cro.goto(scenarioUrl);
  await cro.getByRole('button', { name: 'Approve' }).click();
  await cro.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(cro.getByText('Scenario approved')).toBeVisible();
  await expect(cro.getByText(/^Approved ·|· Approved ·/).first()).toBeVisible();

  const auditor = await as('auditor');
  await auditor.goto(scenarioUrl);
  await expect(auditor.getByRole('heading', { level: 1, name: SCENARIO })).toBeVisible();
  for (const b of ['Run simulation', 'Change', 'Retire', 'Approve']) await expect(auditor.getByRole('button', { name: b, exact: true })).toHaveCount(0);
  await auditor.goto('/quantification/model');
  await expect(auditor.getByRole('heading', { level: 1, name: 'How the model works' })).toBeVisible();
});

test('3. the risk manager checks the fraud estimate against losses actually booked', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/quantification');
  await page.getByRole('link', { name: 'Payment diverted through a false bank detail change' }).click();
  await page.getByRole('button', { name: 'Check against actual losses' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^From year/ }).fill('2030');
  await d.getByRole('button', { name: 'Check' }).click();
  await expect(d.getByText('Use years from 1990 to 2100, with the first no later than the last.')).toBeVisible();
  await d.getByRole('textbox', { name: /^From year/ }).fill(String(new Date().getFullYear() - 2));
  await d.getByRole('button', { name: 'Check' }).click();
  await expect(page.getByRole('heading', { name: 'Against actual losses' })).toBeVisible();
  await expect(page.getByText('The estimate fits the losses booked.')).toBeVisible();
  await expect(page.getByText('0.3 events a year, inside the 0.2–2 assumed')).toBeVisible();
});

test('4. a portfolio refuses correlations that cannot hold, then shows the benefit of spreading', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/quantification/portfolios');
  await page.getByRole('button', { name: 'New portfolio' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(PORTFOLIO);
  await d.getByRole('checkbox', { name: /Payment diverted through a false bank detail change/ }).check();
  await d.getByRole('checkbox', { name: new RegExp(SCENARIO) }).check();
  await d.getByRole('checkbox', { name: /Customer data exposed from cloud storage/ }).check();
  const rho = d.getByRole('textbox', { name: /^Correlation/ });
  await rho.nth(0).fill('0.9');
  await rho.nth(1).fill('0.9');
  await rho.nth(2).fill('-0.9');
  for (const w of await d.getByRole('textbox', { name: /^Why/ }).all()) await w.fill('Same payment process');
  await d.getByRole('button', { name: 'Create portfolio' }).click();
  await expect(d.getByRole('alert')).toContainText('These correlations can’t all hold at once.');
  await rho.nth(1).fill('');
  await rho.nth(2).fill('');
  await d.getByRole('button', { name: 'Create portfolio' }).click();
  await expect(page.getByRole('heading', { level: 1, name: PORTFOLIO })).toBeVisible();
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Run simulation' }).click();
  await expect(page.getByText('Diversification benefit')).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'Simulated together' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Same payment process' })).toBeVisible();
});

test('5. a link that would make a loop of causes is refused; a valid one is added and removed', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/risks/graph');
  await expect(page.getByRole('link', { name: /^R-\d+ Ransomware encrypts core systems, .*knock-on weight/ })).toBeVisible();
  await page.getByRole('button', { name: 'Link risks' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('searchbox', { name: /^From risk/ }).fill('financial close');
  await d.getByRole('button', { name: /^Use R-\d+ Late financial close/ }).click();
  await d.getByRole('searchbox', { name: /^To risk/ }).fill('privileged');
  await d.getByRole('button', { name: /^Use R-\d+ Privileged access/ }).click();
  await d.getByRole('button', { name: 'Save link' }).click();
  await expect(d.getByRole('alert')).toContainText('that would make a loop');
  await expect(d.getByRole('alert')).toContainText('link them as correlated instead');
  await d.getByRole('combobox', { name: /^How/ }).selectOption({ label: 'Tends to happen with' });
  await d.getByRole('button', { name: 'Save link' }).click();
  await expect(page.getByText('Risks linked')).toBeVisible();
  const remove = page.getByRole('button', { name: /^Remove the link from R-\d+ to R-\d+$/ });
  const before = await remove.count();
  const row = page.getByRole('row').filter({ hasText: 'Late financial close' }).filter({ hasText: 'Tends to happen with' });
  await row.getByRole('button', { name: /^Remove the link/ }).click();
  await expect(page.getByText('Link removed')).toBeVisible();
  await expect(remove).toHaveCount(before - 1);
});

test('6. placing a linked control as a barrier closes a bow-tie gap', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto(`/risks/${await riskId('fraud')}`);
  await page.getByRole('tab', { name: 'Bow-tie', exact: true }).click();
  await expect(page.getByText('2 causes or consequences have no working barrier.')).toBeVisible();
  await page.getByRole('button', { name: 'Change “Vendor mailbox taken over by an attacker”' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('checkbox', { name: /Call-back check before vendor bank detail changes/ }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('1 cause or consequence has no working barrier.')).toBeVisible();

  await page.getByRole('button', { name: 'Add consequence' }).click();
  const a = page.getByRole('dialog');
  await a.getByRole('textbox', { name: /^What happens/ }).fill(`Regulator fine for weak payment controls ${stamp}`);
  await a.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('2 causes or consequences have no working barrier.')).toBeVisible();
});

test('7. a report is built, saved, shared, run and deleted', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/reports/designer');
  await page.getByRole('button', { name: 'Totals', exact: true }).click();
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByText('Add at least one total.')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Residual band' }).check();
  await page.getByRole('button', { name: 'Add a total' }).click();
  await page.getByRole('combobox', { name: /^Sort by/ }).selectOption({ label: 'Count' });
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('columnheader', { name: 'Count' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'HIGH' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download CSV' })).toBeEnabled();

  await page.getByRole('button', { name: 'Save as report' }).click();
  const d = page.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(REPORT);
  await d.getByRole('checkbox', { name: 'Share with everyone who can see reports' }).check();
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { level: 1, name: REPORT })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'HIGH' })).toBeVisible();

  const cro = await as('cro');
  await cro.goto('/reports/saved');
  await expect(cro.getByRole('link', { name: REPORT })).toBeVisible();

  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Saved reports' })).toBeVisible();
  await expect(page.getByRole('link', { name: REPORT })).toHaveCount(0);
});

test('8. trends draw from month-end snapshots, with a table view', async ({ as }) => {
  const page = await as('riskManager');
  await page.goto('/reports/trends');
  await expect(page.getByRole('img', { name: 'Count' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Lines on this chart' })).toContainText('HIGH');
  await page.getByRole('button', { name: 'Show as table' }).click();
  await expect(page.getByRole('rowheader', { name: 'HIGH' })).toBeVisible();
  await page.goto('/reports/data');
  await expect(page.getByText('Up to date', { exact: true }).or(page.getByText(/not yet in reports/))).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Snapshots' })).toBeVisible();
});
