import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { AdminHome } from './AdminLayout';
import { ScoringPage, WorkflowsPage } from './Configuration';
import { OrganisationPage } from './Organisation';
import { PeoplePage } from './People';
import { PersonDetailPage } from './PersonDetail';
import { RoleDetailPage } from './Roles';
import { SecurityPage } from './SecurityData';

const ORG = [
  { id: 'root', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/root/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 },
  { id: 'fin', parentId: 'root', code: 'FIN', name: 'Finance', type: 'business_unit', path: '/root/fin/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 3 },
  { id: 'old', parentId: 'root', code: 'OLD', name: 'Old branch', type: 'site', path: '/root/old/', entityTypes: [], validFrom: '2020-01-01', validTo: '2021-01-01', version: 2 },
];
const USERS = [
  { id: 'u1', idpSubject: 'asha', email: 'asha@acme.in', name: 'Asha Rao', orgUnitId: 'root', status: 'active', version: 1 },
  { id: 'u2', idpSubject: 'ravi', email: 'ravi@acme.in', name: 'Ravi Kumar', orgUnitId: 'fin', status: 'inactive', version: 4 },
];
const admin = [perm('IAM_USER', 'DISPLAY'), perm('IAM_USER', 'CHANGE'), perm('IAM_USER', 'HANDOVER'), perm('IAM_USER', 'ERASE'), perm('IAM_ROLE', 'DISPLAY'), perm('IAM_ROLE', 'CHANGE'), perm('IAM_ASSIGNMENT', 'CREATE'), perm('ORG_UNIT', 'DISPLAY'), perm('ORG_UNIT', 'CREATE'), perm('ORG_UNIT', 'CHANGE'), perm('CONFIG', 'DISPLAY'), perm('CONFIG', 'CHANGE'), perm('WORKFLOW', 'DISPLAY'), perm('AUDIT_LOG', 'VERIFY'), perm('AUDIT_LOG', 'DISPLAY'), perm('SECURITY_EVENT', 'DISPLAY')];
const base = (perms = admin) => ({ '/v1/me': ME, '/v1/me/permissions': perms, '/v1/tenant/settings': SETTINGS, '/v1/org-units': ORG });

describe('administration', () => {
  it('shows only the sections the person may open', async () => {
    mockApi(base([perm('IAM_USER', 'DISPLAY'), perm('WORKFLOW', 'DISPLAY')]));
    const { container } = renderWithApp(<AdminHome />);
    expect(await screen.findByRole('link', { name: /People/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Workflows/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Scoring/ })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('lists active people by default and filters by name', async () => {
    mockApi({ ...base(), '/v1/users': { items: USERS, nextCursor: null } });
    const { container } = renderWithApp(<PeoplePage />);
    expect(await screen.findByRole('link', { name: 'Asha Rao' })).toHaveAttribute('href', '/admin/people/u1');
    expect(screen.queryByText('Ravi Kumar')).toBeNull();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), '');
    expect(screen.getByText('Ravi Kumar')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Find a person' }), 'asha');
    expect(screen.queryByText('Ravi Kumar')).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('checks a handover before doing it, then hands over', async () => {
    const calls: unknown[] = [];
    mockApi({
      ...base(),
      '/v1/users/u2': USERS[1],
      '/v1/users/u2/work': { user: { id: 'u2', name: 'Ravi Kumar', status: 'inactive' }, total: 2, counts: { RISK: 1, ACTION_PLAN: 1 }, items: [{ type: 'RISK', id: 'r1', no: 'R-1', title: 'Card fraud', orgUnitId: 'fin' }, { type: 'ACTION_PLAN', id: 'a1', no: 'A-1', title: 'Tighten limits', orgUnitId: 'fin' }] },
      '/v1/role-assignments': [],
      '/v1/roles': [],
      '/v1/people': [{ id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' }],
      'POST /v1/users/u2/handover': async (_u: URL, req: Request) => {
        const b = (await req.json()) as { dryRun: boolean };
        calls.push(b);
        return { dryRun: b.dryRun, from: { id: 'u2', name: 'Ravi Kumar' }, to: { id: 'u1', name: 'Asha Rao' }, moved: 2, skipped: [], items: [] };
      },
    });
    renderWithApp(
      <Routes>
        <Route path="/admin/people/:id" element={<PersonDetailPage />} />
      </Routes>,
      { path: '/admin/people/u2' },
    );
    expect(await screen.findByRole('heading', { name: 'Ravi Kumar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Erase personal data' })).toBeInTheDocument(); // inactive, so erasure is offered
    await userEvent.click(screen.getByRole('tab', { name: 'Work held' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Hand over work' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Hand over to' }), 'Ash');
    await userEvent.click(await screen.findByRole('option', { name: /Asha Rao/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Check handover' }));
    expect(await within(dialog).findByText('2 items will move to Asha Rao.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hand over 2 items' }));
    await screen.findByText('2 items handed over to Asha Rao');
    expect(calls).toEqual([
      { toUserId: 'u1', types: ['RISK', 'ACTION_PLAN'], dryRun: true },
      { toUserId: 'u1', types: ['RISK', 'ACTION_PLAN'], dryRun: false },
    ]);
  });

  it('saves a custom role’s permissions with the version it showed', async () => {
    let sent: { headers: Headers; body: unknown } | null = null;
    mockApi({
      ...base(),
      '/v1/roles': [
        { id: 'r1', code: 'TREASURY', name: 'Treasury reviewer', isSystem: false, version: 7, permissions: [{ object: 'RISK', activity: 'DISPLAY' }] },
        { id: 'r2', code: 'CRO', name: 'Chief risk officer', isSystem: true, version: 1, permissions: [] },
      ],
      '/v1/roles/catalog': [
        { object: 'RISK', activity: 'DISPLAY', description: 'Display risks' },
        { object: 'RISK', activity: 'CHANGE', description: 'Change risks' },
      ],
      'PATCH /v1/roles/r1': async (_u: URL, req: Request) => ((sent = { headers: req.headers, body: await req.json() }), { id: 'r1' }),
    });
    const { container } = renderWithApp(
      <Routes>
        <Route path="/admin/roles/:id" element={<RoleDetailPage />} />
      </Routes>,
      { path: '/admin/roles/r1' },
    );
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Change risks' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save 2 permissions' }));
    await screen.findByText('Role saved');
    expect(sent!.headers.get('if-match')).toBe('"7"');
    expect(sent!.body).toEqual({ permissions: [{ object: 'RISK', activity: 'DISPLAY' }, { object: 'RISK', activity: 'CHANGE' }] });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows system roles read-only', async () => {
    mockApi({ ...base(), '/v1/roles': [{ id: 'r2', code: 'CRO', name: 'Chief risk officer', isSystem: true, version: 1, permissions: [{ object: 'RISK', activity: 'DISPLAY' }] }], '/v1/roles/catalog': [{ object: 'RISK', activity: 'DISPLAY', description: 'Display risks' }] });
    renderWithApp(
      <Routes>
        <Route path="/admin/roles/:id" element={<RoleDetailPage />} />
      </Routes>,
      { path: '/admin/roles/r2' },
    );
    expect(await screen.findByRole('checkbox', { name: 'Display risks' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
  });

  it('edits the org tree: closed units hidden, new units added under a parent', async () => {
    let created: unknown = null;
    mockApi({ ...base(), 'POST /v1/org-units': async (_u: URL, req: Request) => ((created = await req.json()), { id: 'trs' }) });
    const { container } = renderWithApp(<OrganisationPage />);
    expect(await screen.findByText('Finance')).toBeInTheDocument();
    expect(screen.queryByText('Old branch')).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show closed units' }));
    expect(screen.getByText('Old branch')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Add a unit under Finance' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Treasury');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Code' }), 'TRS');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add unit' }));
    await screen.findByText('Unit added');
    expect(created).toEqual({ parentId: 'fin', code: 'TRS', name: 'Treasury', type: 'business_unit' });
  });

  const PROFILE = {
    id: 'p1',
    code: 'DEFAULT',
    version: 1,
    status: 'active',
    definition: {
      method: 'product',
      scoredDimensions: ['likelihood', 'impact'],
      dimensions: [
        { key: 'likelihood', label: 'Likelihood', levels: [1, 2, 3, 4, 5].map((level) => ({ level, label: `L${level}` })) },
        { key: 'impact', label: 'Impact', levels: [1, 2, 3, 4, 5].map((level) => ({ level, label: `I${level}` })) },
      ],
      bands: [
        { code: 'LOW', label: 'Low', min: 1, max: 4, color: '' },
        { code: 'MEDIUM', label: 'Medium', min: 5, max: 9, color: '' },
        { code: 'HIGH', label: 'High', min: 10, max: 16, color: '' },
        { code: 'CRITICAL', label: 'Critical', min: 17, max: 25, color: '' },
      ],
    },
  };

  it('shows the active scoring profile read-only and scores a preview', async () => {
    mockApi({
      ...base(),
      '/v1/scoring-profiles': [{ ...PROFILE, name: 'Default 5 x 5', effectiveFrom: '2026-01-01', activatedAt: '', createdAt: '' }],
      '/v1/scoring-profiles/active': PROFILE,
      'POST /v1/scoring-profiles/preview': { score: 9, band: { code: 'MEDIUM', label: 'Medium', color: '' } },
    });
    const { container } = renderWithApp(<ScoringPage />);
    expect(await screen.findByRole('heading', { name: 'Default 5 x 5 v1' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Low 1–4, Medium 5–9, High 10–16, Critical 17–25/ })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Label for LOW' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Score it' }));
    expect(await screen.findByText((_, el) => el?.tagName === 'SPAN' && el.classList.contains('chip') && el.textContent === 'Medium 9')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('renders workflows with the approver’s role name and SLA', async () => {
    mockApi({
      ...base(),
      '/v1/roles': [{ id: 'r', code: 'RISK_MANAGER', name: 'Risk manager', isSystem: true, version: 1, permissions: [] }],
      '/v1/workflow-definitions': [{ objectType: 'RISK', version: 1, initial: 'draft', states: { draft: {}, in_review: { approval: { stepCode: 'risk_manager_review', approverRole: 'RISK_MANAGER', slaHours: 72 } }, active: { final: true } }, transitions: [{ from: 'draft', action: 'submit', to: 'in_review' }] }],
    });
    const { container } = renderWithApp(<WorkflowsPage />);
    expect(await screen.findByText('Approved by Risk manager within 72 hours')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Steps for Risk' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('verifies the audit trail and lists security events', async () => {
    mockApi({
      ...base(),
      'POST /v1/audit/verify': { ok: true, checked: 159, headSeq: '159', headHash: 'a'.repeat(64) },
      '/v1/security-events': { items: [{ id: 'e1', eventType: 'auth.sign_in', actorId: 'u1', requestId: 'r', ip: '10.0.0.1', detail: {}, occurredAt: '2026-12-23T04:00:00Z' }], nextCursor: null },
      '/v1/people': [{ id: 'u1', name: 'Asha Rao', email: 'a', status: 'active' }],
    });
    const { container } = renderWithApp(<SecurityPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Check the audit trail' }));
    expect(await screen.findByText('Intact')).toBeInTheDocument();
    expect(screen.getByText('159')).toBeInTheDocument();
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });
});
