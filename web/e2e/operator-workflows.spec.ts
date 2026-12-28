import { expect, test } from './fixtures';

/**
 * The operator console (UPL-01..04, ADR-128) through the real screens: operators sign in as
 * themselves, each role sees only what it may do, and every change lands in the audit trail with a
 * name. The console never calls a staff route (checked by the asOperator fixture).
 */
test.describe.configure({ mode: 'serial' });
const code = `ops-${Date.now().toString(36)}`;
const kabir = `Kabir Sethi ${code.slice(-4)}`;

test('1. an admin creates a tenant, an operator suspends and reactivates it, and only an admin closes it', async ({ asOperator }) => {
  const admin = await asOperator('opAdmin');
  await admin.goto('/operator');
  await expect(admin.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
  await admin.getByRole('button', { name: 'New tenant' }).click();
  const d = admin.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Code/ }).fill(code);
  await d.getByRole('textbox', { name: /^Organisation name/ }).fill('Konkan Cooperative Bank');
  await d.getByRole('textbox', { name: /^Name/ }).fill('Meera Joshi');
  await d.getByRole('textbox', { name: /^Email/ }).fill(`meera@${code}.test`);
  await d.getByRole('textbox', { name: /^Identity provider subject/ }).fill(`meera@${code}`);
  await d.getByRole('button', { name: 'Create the tenant' }).click();
  await expect(admin.getByRole('heading', { level: 1, name: 'Konkan Cooperative Bank' })).toBeVisible();
  const url = new URL(admin.url()).pathname;

  const op = await asOperator('opOperator');
  await op.goto(url);
  await expect(op.getByRole('button', { name: 'Close' })).toHaveCount(0);
  await op.getByRole('button', { name: 'Suspend' }).click();
  await op
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Reason/ })
    .fill('Ticket OPS-2291: invoice overdue');
  await op.getByRole('dialog').getByRole('button', { name: 'Suspend' }).click();
  await expect(op.getByText('Reason: Ticket OPS-2291: invoice overdue')).toBeVisible();
  await op.getByRole('button', { name: 'Reactivate' }).click();
  await op
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Reason/ })
    .fill('OPS-2291 paid');
  await op.getByRole('dialog').getByRole('button', { name: 'Reactivate' }).click();
  await expect(op.getByRole('button', { name: 'Suspend' })).toBeVisible();

  await admin.reload();
  await admin.getByRole('button', { name: 'Close' }).click();
  await admin
    .getByRole('dialog')
    .getByRole('textbox', { name: /^Reason/ })
    .fill('Pilot ended; export sent to the customer');
  await admin.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(admin.getByRole('button', { name: 'Purge' })).toBeVisible();
  // The trail on the tenant names each person.
  const trail = admin.getByRole('region', { name: 'Operator trail' });
  await expect(trail.getByText('Closed the tenant')).toBeVisible();
  await expect(trail.getByText('Arjun Mehra · ', { exact: false }).first()).toBeVisible();
});

test('2. a viewer reads everything and changes nothing', async ({ asOperator }) => {
  const v = await asOperator('opViewer');
  await v.goto('/operator');
  await v.getByRole('searchbox', { name: 'Find' }).fill(code);
  await v.getByRole('link', { name: 'Konkan Cooperative Bank' }).click();
  await expect(v.getByText('You have the viewer role, so you can see but not change this tenant.')).toBeVisible();
  await expect(v.getByRole('main').getByRole('button')).toHaveCount(0);
  await expect(v.getByRole('link', { name: 'Operators' })).toHaveCount(0);
  for (const [link, heading] of [
    ['Databases', 'Databases'],
    ['Disaster recovery', 'Disaster recovery'],
    ['Jobs and health', 'Jobs and health'],
  ]) {
    await v.getByRole('navigation', { name: 'Operations' }).getByRole('link', { name: link }).click();
    await expect(v.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
  await expect(v.getByText('All answering')).toBeVisible();
});

test('3. an admin adds an operator, never changes their own account, and the chain checks out', async ({ asOperator }) => {
  const admin = await asOperator('opAdmin');
  await admin.goto('/operator/operators');
  await expect(admin.getByRole('row').filter({ hasText: '· you' }).getByRole('button')).toHaveCount(0);
  await admin.getByRole('button', { name: 'Add an operator' }).click();
  const d = admin.getByRole('dialog');
  await d.getByRole('textbox', { name: /^Name/ }).fill(kabir);
  await d.getByRole('textbox', { name: /^Email/ }).fill(`kabir@${code}.ops`);
  await d.getByRole('textbox', { name: /^Identity provider subject/ }).fill(`kabir@${code}.ops`);
  await d.getByRole('radio', { name: /^operator/ }).check();
  await d.getByRole('button', { name: 'Add an operator' }).click();
  await expect(admin.getByText(`${kabir} added`)).toBeVisible();
  await admin.getByRole('button', { name: `Change ${kabir}` }).click();
  await admin.getByRole('dialog').getByRole('checkbox', { name: 'Can sign in' }).uncheck();
  await admin.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(admin.getByText(`${kabir} saved`)).toBeVisible();

  await admin.getByRole('navigation', { name: 'Operations' }).getByRole('link', { name: 'Audit trail' }).click();
  await expect(admin.getByText(`Added operator ${kabir} as operator`)).toBeVisible();
  await admin.getByRole('button', { name: 'Check the chain' }).click();
  await expect(admin.getByText(/entries checked: the chain is unbroken/)).toBeVisible();
});
