import type { Locator, Page } from '@playwright/test';
import { apiAs, expect, test } from './fixtures';

/**
 * Projects, ESG, customer keys and sandbox promotions (F10a) through the real screens. The rules
 * checked: a project risk at the threshold goes to the risk team, who alone decide; an ESG figure is
 * approved by someone other than the person who sent it; a customer key is activated by a second
 * administrator; and a promotion is applied in production by someone other than its requester.
 */
test.describe.configure({ mode: 'serial' });

const pickPerson = async (page: Page, scope: Locator, label: RegExp, name: string, option: RegExp) => {
  await scope.getByRole('combobox', { name: label }).fill(name);
  await page.getByRole('option', { name: option }).click();
};
const project = async (name: string) => ((await apiAs('projectMgr', 'GET', '/v1/projects')).body as { id: string; name: string }[]).find((p) => p.name === name)!;

test('1. a project risk at the threshold goes to the risk team, who create an enterprise risk from it', async ({ as }) => {
  const pm = await as('projectMgr');
  const erp = await project('ERP migration');
  await pm.goto(`/projects/${erp.id}`);
  await expect(pm.getByRole('heading', { level: 1, name: 'ERP migration' })).toBeVisible();
  await pm.getByRole('button', { name: 'Add a risk' }).click();
  const d = pm.getByRole('dialog');
  await d.getByRole('textbox', { name: /^What could go wrong/ }).fill('Payroll interface fails parallel run');
  await d.getByRole('combobox', { name: /^Likelihood/ }).selectOption({ label: '4: likely' });
  await d.getByRole('combobox', { name: /^Impact/ }).selectOption({ label: '5: severe' });
  await expect(d.getByText('This will send the risk to the risk team.')).toBeVisible();
  await d.getByRole('button', { name: 'Add a risk' }).click();
  await expect(pm.getByRole('heading', { level: 1, name: 'Payroll interface fails parallel run' })).toBeVisible();
  await expect(pm.getByText(/is waiting for the risk team/)).toBeVisible();
  await expect(pm.getByRole('button', { name: 'Escalate' })).toHaveCount(0);

  // The project manager cannot decide; the risk manager can.
  await pm.getByRole('link', { name: 'Open the escalation' }).click();
  await expect(pm.getByText('Waiting for the risk team to decide.')).toBeVisible();
  const url = pm.url();
  const rm = await as('riskManager');
  await rm.goto(new URL(url).pathname);
  await rm.getByRole('button', { name: 'Decide' }).click();
  const dd = rm.getByRole('dialog');
  await dd.getByRole('radio', { name: /^New enterprise risk/ }).check();
  await dd.getByRole('combobox', { name: /^Category/ }).selectOption({ label: 'Technology and cyber' });
  await pickPerson(rm, dd, /^Owner of the new enterprise risk/, 'Neha', /Neha Gupta/);
  await dd.getByRole('button', { name: 'Create the enterprise risk' }).click();
  await expect(rm.getByText('Enterprise risk created')).toBeVisible();
  await expect(rm.getByRole('link', { name: 'Open the enterprise risk' })).toBeVisible();
  const risk = ((await apiAs('projectMgr', 'GET', '/v1/project-risks')).body as { title: string; enterpriseRiskId: string | null }[]).find((r) => r.title === 'Payroll interface fails parallel run')!;
  expect(risk.enterpriseRiskId).toEqual(expect.any(String));
});

test('2. a pattern across the program is escalated once and rejected with a reason', async ({ as }) => {
  const pm = await as('projectMgr');
  const program = ((await apiAs('projectMgr', 'GET', '/v1/programs')).body as { id: string }[])[0]!;
  await pm.goto(`/projects/programs/${program.id}`);
  await expect(pm.getByText('Systemic', { exact: true })).toBeVisible();
  await pm.getByRole('button', { name: 'Escalate the pattern' }).click();
  await expect(pm.getByRole('dialog').getByRole('textbox', { name: /^Reason/ })).toHaveValue(/Third party/);
  await pm.getByRole('dialog').getByRole('button', { name: 'Send to the risk team' }).click();
  await expect(pm.getByRole('heading', { level: 1, name: /^Escalation ESC-/ })).toBeVisible();
  await expect(pm.getByRole('table').getByRole('row')).toHaveCount(4);

  const rm = await as('riskManager');
  await rm.goto(new URL(pm.url()).pathname);
  await rm.getByRole('button', { name: 'Decide' }).click();
  const d = rm.getByRole('dialog');
  await d.getByRole('radio', { name: /^Rejected/ }).check();
  await d.getByRole('textbox', { name: /^Why it stays/ }).fill('Covered by the vendor concentration risk on the register');
  await d.getByRole('button', { name: 'Reject' }).click();
  await expect(rm.getByText('Escalation rejected')).toBeVisible();
  await pm.reload();
  await expect(pm.getByText('Covered by the vendor concentration risk on the register')).toBeVisible();
});

test('3. a figure sent back is fixed by its owner and approved by the ESG manager, never by the sender', async ({ as }) => {
  const it = await as('itOwner');
  await it.goto('/work?tab=esg');
  await expect(it.getByText(/figures? (is|are) waiting for you/)).toBeVisible();
  await it.getByRole('button', { name: /^Send Employees and workers who are women again/ }).click();
  const d = it.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Figure/ }).fill('58');
  await d.getByRole('textbox', { name: /^How it was measured/ }).fill('HR system head count on 30 November');
  await d.getByRole('button', { name: 'Send for review' }).click();
  await expect(it.getByText('Sent for review')).toBeVisible();

  const esg = await as('esgMgr');
  await esg.goto('/esg/review');
  await esg.getByRole('link', { name: 'Employees and workers who are women' }).click();
  await esg.getByRole('button', { name: 'Review' }).click();
  await esg.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(esg.getByText('Figure approved')).toBeVisible();
  await expect(esg.getByText(/^Approved · 58/)).toBeVisible();

  // The restated Scope 2 figure was sent by finance; the ESG manager reviews it, finance cannot.
  const fin = await as('finOwner');
  const s2 = ((await apiAs('finOwner', 'GET', '/v1/me/esg-values')).body as { id: string; metricCode: string }[]).find((v) => v.metricCode === 'SCOPE2_EMISSIONS')!;
  await fin.goto(`/esg/values/${s2.id}`);
  await expect(fin.getByRole('heading', { level: 1, name: /^Scope 2 emissions/ })).toBeVisible();
  await expect(fin.getByRole('button', { name: 'Review' })).toHaveCount(0);
  await expect(fin.getByText(/^Restated · 884/)).toBeVisible();
});

test('4. the ESG manager requests figures and the owner sees them under My work', async ({ as }) => {
  const esg = await as('esgMgr');
  await esg.goto('/esg/collection');
  await esg.getByRole('button', { name: 'Request data' }).click();
  const d = esg.getByRole('dialog');
  await pickPerson(esg, d, /^Asked of/, 'Neha', /Neha Gupta/);
  await d.getByRole('checkbox', { name: /Finance/ }).check();
  await d.getByRole('checkbox', { name: /^Total water consumption/ }).check();
  await d.getByRole('button', { name: 'Send the request' }).click();
  await expect(esg.getByText(/figure requested from Neha Gupta/)).toBeVisible();

  const fin = await as('finOwner');
  await fin.goto('/work?tab=esg');
  await expect(fin.getByRole('button', { name: /^Enter Total water consumption/ })).toBeVisible();
});

test('5. a climate attribute is added to a register risk and shows on the climate view', async ({ as }) => {
  const rm = await as('riskManager');
  await rm.goto('/esg/climate');
  await expect(rm.getByText('Monsoon flooding at the Chennai warehouse')).toBeVisible();
  await rm.getByRole('button', { name: 'Tag a risk' }).click();
  const d = rm.getByRole('dialog');
  await d.getByRole('searchbox', { name: /^Find a risk|^Risk/ }).fill('supplier');
  await d.getByRole('button', { name: /Key supplier insolvency/ }).click();
  await d.getByRole('combobox', { name: /^Type/ }).selectOption({ label: 'Physical, chronic' });
  await d.getByRole('combobox', { name: /^Time horizon/ }).selectOption({ label: 'Long term' });
  await d.getByRole('textbox', { name: /^Financial impact/ }).fill('40000000');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(rm.getByText('Climate attributes saved')).toBeVisible();
  await expect(rm.getByRole('link', { name: /Key supplier insolvency/ })).toBeVisible();
});

test('6. a customer key is activated by the second administrator, not the one who registered it', async ({ as }) => {
  const admin = await as('admin');
  await admin.goto('/admin/keys');
  await expect(admin.getByText('Another administrator activates it, not the person who registered it.')).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Activate' })).toHaveCount(0);
  const second = await as('admin2');
  await second.goto('/admin/keys');
  await second.getByRole('button', { name: 'Activate' }).click();
  await expect(second.getByText(/Key activated/)).toBeVisible();
  await expect(second.getByText('Active', { exact: true })).toBeVisible();
});

test('7. a sandbox promotion is applied in production by someone other than its requester', async ({ as }) => {
  const sbx = await as('sbxAdmin');
  await sbx.goto('/admin/promotions');
  await expect(sbx.getByText('Sandbox', { exact: true })).toBeVisible();
  await expect(sbx.getByText(/A request is waiting in production/)).toBeVisible();

  // The same person in production may not decide on their own request.
  const admin = await as('admin');
  await admin.goto('/admin/promotions');
  await admin.getByRole('link', { name: /supply chain emissions/ }).click();
  await expect(admin.getByText('You made this request in the sandbox, so another administrator decides.')).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Apply' })).toHaveCount(0);

  const second = await as('admin2');
  await second.goto(new URL(admin.url()).pathname);
  await expect(second.getByRole('cell', { name: 'ESG_SUPPLY_CHAIN' })).toBeVisible();
  await second.getByRole('button', { name: 'Apply' }).click();
  await second.getByRole('dialog').getByRole('button', { name: 'Apply' }).click();
  await expect(second.getByText('Promotion applied')).toBeVisible();
  const cats = (await apiAs('admin', 'GET', '/v1/risk-categories')).body as { code: string }[];
  expect(cats.map((c) => c.code)).toContain('ESG_SUPPLY_CHAIN');
  await sbx.reload();
  await expect(sbx.getByRole('table').getByText('Applied', { exact: true })).toBeVisible();
});
