import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations, ME, mockApi, renderWithApp, SETTINGS } from '../../test/helpers';
import { NotificationsPage, screenFor } from './NotificationsPage';
import { WorkPage } from './WorkPage';

const STEP = { stepId: 's1', stepCode: 'risk_manager_review', slaDueAt: '2026-12-26T04:54:58Z', escalatedAt: null, createdAt: '', instanceId: 'i1', objectType: 'RISK', objectId: 'r1', state: 'in_review', orgUnitId: 'o1', startedBy: 'u2', onBehalfOf: null, subjectRiskId: 'r1', objectTitle: 'Payment fraud' };

function backend(extra: Record<string, unknown> = {}) {
  let decided: unknown = null;
  const api = mockApi({
    '/v1/me': ME,
    '/v1/me/permissions': [],
    '/v1/tenant/settings': SETTINGS,
    '/v1/inbox': () => ({ approvals: decided ? [] : [STEP], myRequests: [] }),
    '/v1/people': [{ id: 'u2', name: 'Sanjay Pillai', email: 's@x.in', status: 'active' }],
    'POST /v1/approvals/s1/decision': async (_u: URL, req: Request) => {
      decided = await req.json();
      return { ok: true };
    },
    '/v1/me/work': { total: 1, counts: { RISK: 1 }, items: [{ type: 'RISK', id: 'r9', no: 'R-000009', title: 'Vendor concentration', orgUnitId: 'o1' }] },
    '/v1/delegations': [],
    ...extra,
  });
  return { ...api, decided: () => decided };
}

describe('My work', () => {
  it('lists approvals with who asked and decides with a comment', async () => {
    const api = backend();
    const { container } = renderWithApp(<WorkPage />);
    const row = (await screen.findByText('Risk manager review')).closest('tr')!;
    expect(within(row).getByText('Sanjay Pillai')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Risk: Payment fraud' })).toHaveAttribute('href', '/risks/r1');
    expect(await axeViolations(container)).toEqual([]);

    await userEvent.click(within(row).getByRole('button', { name: /Decide/ }));
    const dialog = screen.getByRole('dialog', { name: 'Decide: Risk manager review' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Comment/ }), 'Fine by me');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Nothing to approve')).toBeInTheDocument();
    expect(api.decided()).toEqual({ decision: 'approve', comment: 'Fine by me' });
  });

  it('asks for a reason before sending a request back', async () => {
    const api = backend();
    renderWithApp(<WorkPage />);
    await userEvent.click(await screen.findByRole('button', { name: /Decide/ }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Send back' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
    expect(within(dialog).getByText('Say why you’re sending it back.')).toBeInTheDocument();
    expect(api.decided()).toBeNull();
  });

  it('shows everything the user holds', async () => {
    backend();
    renderWithApp(<WorkPage />, { path: '/work?tab=held' });
    expect(await screen.findByText('You hold 1 open item.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Vendor concentration' })).toHaveAttribute('href', '/risks/r9');
  });

  it('sets up cover by picking a colleague from the directory', async () => {
    let body: Record<string, unknown> | null = null;
    backend({
      'POST /v1/delegations': async (_u: URL, req: Request) => {
        body = (await req.json()) as Record<string, unknown>;
        return { id: 'd1' };
      },
    });
    renderWithApp(<WorkPage />, { path: '/work?tab=away' });
    await userEvent.click(await screen.findByRole('button', { name: 'Set up cover' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set up cover' }));
    expect(within(dialog).getByText('Choose a colleague.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Colleague' }), 'San');
    await userEvent.click(await screen.findByRole('option', { name: /Sanjay Pillai/ }));
    await userEvent.type(within(dialog).getByLabelText('Until'), '2027-01-10');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Reason' }), 'Annual leave');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set up cover' }));
    await screen.findByText('Cover set up');
    expect(body).toMatchObject({ delegateId: 'u2', reason: 'Annual leave' });
    expect(String(body!.validTo)).toMatch(/^2027-01-1[01]T/);
  });
});

describe('Notifications', () => {
  const NOTE = { id: 'n1', templateCode: 'approval.requested', payload: { objectType: 'RISK' }, readAt: null, createdAt: '2026-12-23T04:00:00Z', subject: 'Approval needed', text: 'A risk is waiting for your approval.', path: '/inbox' };

  it('shows the server’s wording, marks read and opens the right screen', async () => {
    let read = false;
    mockApi({
      '/v1/me/permissions': [],
      '/v1/tenant/settings': SETTINGS,
      '/v1/notifications': () => ({ items: [{ ...NOTE, readAt: read ? NOTE.createdAt : null }], nextCursor: null }),
      'POST /v1/notifications/n1/read': () => ((read = true), { ok: true }),
    });
    const { container } = renderWithApp(<NotificationsPage />);
    expect(await screen.findByText('A risk is waiting for your approval.')).toBeInTheDocument();
    expect(screen.getByText('1 unread')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Mark as read: Approval needed' }));
    expect(await screen.findByText('Everything is read.')).toBeInTheDocument();
    expect(screenFor(NOTE)).toBe('/work');
    expect(screenFor({ ...NOTE, templateCode: 'risk.band_escalation', payload: { riskId: 'r1' } })).toBe('/risks/r1');
  });

  it('saves email choices per notification, falling back to the default', async () => {
    let saved: unknown = null;
    mockApi({
      '/v1/me/permissions': [],
      '/v1/notifications': { items: [], nextCursor: null },
      '/v1/notification-templates': [
        { code: 'approval.requested', urgent: true },
        { code: 'action.assigned', urgent: false },
      ],
      '/v1/me/notification-preferences': [{ templateCode: 'action.assigned', email: 'off' }],
      'PUT /v1/me/notification-preferences': async (_u: URL, req: Request) => ((saved = await req.json()), { ok: true }),
    });
    renderWithApp(<NotificationsPage />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Email settings' }));
    const urgent = await screen.findByRole('combobox', { name: 'Email for Approval requested' });
    expect(within(urgent).getByRole('option', { name: 'Same as above (Straight away)' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Email for Action assigned' })).toHaveValue('off');
    await userEvent.selectOptions(urgent, 'digest');
    await userEvent.click(screen.getByRole('button', { name: 'Save email settings' }));
    await screen.findByText('Email settings saved');
    expect(saved).toEqual({ preferences: expect.arrayContaining([{ templateCode: 'action.assigned', email: 'off' }, { templateCode: 'approval.requested', email: 'digest' }]) });
  });
});
