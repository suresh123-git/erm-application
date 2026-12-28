import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, ME, mockApi, perm, renderWithApp, SETTINGS } from '../../test/helpers';
import { EvidenceRequestsPage, FrameworkPage } from '../compliance/Compliance';
import { EvidencePanel } from '../evidence/EvidencePanel';
import { ControlPage, LibraryPage, MatrixPage } from './Controls';

// jsdom can't put a File into a fetch Request body, so uploads are checked at the function boundary.
const uploads: { name: string; target: unknown }[] = [];
vi.mock('../../api/control-queries', async (orig) => {
  const real = await orig<typeof import('../../api/control-queries')>();
  const { ApiProblem } = await import('../../api/problem');
  return {
    ...real,
    uploadEvidence: async (file: File, target: Record<string, string>) => {
      uploads.push({ name: file.name, target });
      if (file.name === 'bad.txt') throw new ApiProblem(422, { code: 'malware_detected', detail: 'blocked' } as never);
      return { id: 'd1', title: target.title, currentVersion: 1 };
    },
  };
});
import { TestPage } from './Testing';

const ORG = [{ id: 'o1', parentId: null, code: 'ROOT', name: 'Acme Bank', type: 'root', path: '/o1/', entityTypes: [], validFrom: '2026-01-01', validTo: null, version: 1 }];
const PEOPLE = [
  { id: 'u1', name: 'Asha Rao', email: 'asha@acme.in', status: 'active' },
  { id: 'u2', name: 'Sanjay Pillai', email: 'sanjay@acme.in', status: 'active' },
  { id: 'u3', name: 'Divya Nair', email: 'divya@acme.in', status: 'active' },
];
const ctl = (id: string, title: string, operating: string, extra = {}) => ({
  id,
  controlNo: `C-00000${id.slice(1)}`,
  title,
  description: null,
  type: 'preventive',
  nature: 'automated',
  frequency: 'daily',
  keyControl: true,
  ownerId: 'u2',
  orgUnitId: 'o1',
  status: 'active',
  ext: {},
  version: 2,
  operating,
  ...extra,
});
const CONTROLS = [ctl('c1', 'Multi-factor sign-in for admin access', 'effective'), ctl('c2', 'Quarterly privileged access review', 'ineffective', { frequency: 'quarterly', type: 'detective', nature: 'manual' }), ctl('c3', 'Restore test', 'not_tested')];
const base = (perms = [perm('CONTROL', 'DISPLAY'), perm('CONTROL', 'CREATE'), perm('CONTROL', 'CHANGE'), perm('RISK', 'DISPLAY'), perm('RISK', 'CHANGE'), perm('CONTROL_TEST', 'REVIEW'), perm('COMPLIANCE', 'DISPLAY'), perm('COMPLIANCE', 'CHANGE')]) => ({
  '/v1/me': ME,
  '/v1/me/permissions': perms,
  '/v1/tenant/settings': SETTINGS,
  '/v1/org-units': ORG,
  '/v1/people': PEOPLE,
});

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }));
});

describe('control library', () => {
  it('lists controls with how they operate and summarises failing and untested key controls', async () => {
    const api = mockApi({ ...base(), '/v1/controls': CONTROLS });
    const { container } = renderWithApp(<LibraryPage />, { path: '/controls' });
    const row = (await screen.findByRole('link', { name: 'Quarterly privileged access review' })).closest('tr')!;
    expect(within(row).getByText('Not effective')).toBeInTheDocument();
    expect(within(row).getByText('Quarterly')).toBeInTheDocument();
    expect(screen.getByText('3 controls; 1 failing, 1 key controls not yet tested.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Key controls' }));
    await waitFor(() => expect(api.calls.some((c) => new URL(c.url).searchParams.get('key') === 'true')).toBe(true));
  });

  it('groups the risk and control matrix by risk', async () => {
    mockApi({
      ...base(),
      '/v1/control-matrix': [
        { riskId: 'r1', riskNo: 'R-000001', riskTitle: 'Ransomware', controlId: 'c1', controlNo: 'C-000001', controlTitle: 'MFA', keyControl: true, designRating: 'effective', operating: 'effective' },
        { riskId: 'r1', riskNo: 'R-000001', riskTitle: 'Ransomware', controlId: 'c3', controlNo: 'C-000003', controlTitle: 'Restore test', keyControl: true, designRating: 'partially_effective', operating: 'ineffective' },
      ],
    });
    const { container } = renderWithApp(<MatrixPage />, { path: '/controls/matrix' });
    expect(await screen.findByText('1 risks and 2 links; 1 not working.')).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /Ransomware/ })).toHaveAttribute('rowspan', '2');
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('control page', () => {
  const links = {
    controlId: 'c2',
    risks: [{ riskId: 'r1', riskNo: 'R-000001', title: 'Privileged access not reviewed', status: 'active', designRating: 'effective', rationale: 'Second reviewer' }],
    requirements: [{ requirementId: 'q1', ref: 'V-L', title: 'Least privilege and MFA', frameworkId: 'f1', frameworkCode: 'RBI_CYBER', frameworkName: 'RBI cyber', coverage: 'full', rationale: null }],
    attestations: [{ id: 'a1', period: '2026-Q3', result: 'not_operating', comment: 'Reviewer on leave', attestedBy: 'u2', attestedAt: '2026-10-02T10:00:00Z' }],
  };

  it('shows a failing control, its links, and unlinks a risk', async () => {
    let unlinked = false;
    mockApi({
      ...base([perm('CONTROL', 'DISPLAY'), perm('CONTROL', 'CHANGE'), perm('RISK', 'CHANGE'), perm('COMPLIANCE', 'CHANGE')]),
      '/v1/controls/c2': CONTROLS[1],
      '/v1/controls/c2/links': links,
      '/v1/control-tests': [],
      'DELETE /v1/risks/r1/controls/c2': () => {
        unlinked = true;
        return new Response(null, { status: 204 });
      },
    });
    const { container } = renderWithApp(<ControlPage />, { path: '/controls/c2', route: '/controls/:id' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Quarterly privileged access review' })).toBeInTheDocument();
    expect(screen.getByText(/This control is not working/)).toBeInTheDocument();
    expect(await screen.findByText('Did not operate, 2026-Q3')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Unlink R-000001' }));
    await waitFor(() => expect(unlinked).toBe(true));
    await userEvent.click(screen.getByRole('tab', { name: 'Requirements (1)' }));
    expect(screen.getByRole('link', { name: /RBI_CYBER V-L/ })).toHaveAttribute('href', '/compliance/frameworks/f1');
  });

  it('asks for a reason when attesting that a control did not operate', async () => {
    let sent: unknown = null;
    mockApi({
      ...base([perm('CONTROL', 'DISPLAY'), perm('CONTROL', 'ATTEST')]),
      '/v1/me': { ...ME, user: { ...ME.user, id: 'u2' } },
      '/v1/controls/c2': CONTROLS[1],
      '/v1/controls/c2/links': links,
      '/v1/control-tests': [],
      'POST /v1/controls/c2/attestations': async (_u: URL, r: Request) => {
        sent = await r.json();
        return { id: 'a2', issue: { id: 'i1' } };
      },
    });
    renderWithApp(<ControlPage />, { path: '/controls/c2', route: '/controls/:id' });
    await userEvent.click(await screen.findByRole('button', { name: 'Attest' }));
    const d = screen.getByRole('dialog');
    const period = within(d).getByRole('textbox', { name: /Period/ });
    await userEvent.clear(period);
    await userEvent.type(period, '2026-Q9');
    expect(within(d).getByText('Use a period like 2026-Q4.')).toBeInTheDocument();
    await userEvent.clear(period);
    await userEvent.type(period, '2026-Q4');
    await userEvent.click(within(d).getByRole('radio', { name: 'Did not operate' }));
    await userEvent.click(within(d).getByRole('button', { name: 'Attest' }));
    expect(sent).toBeNull();
    await userEvent.type(within(d).getByRole('textbox', { name: /Comment/ }), 'Reviewer on leave');
    await userEvent.click(within(d).getByRole('button', { name: 'Attest' }));
    expect(await screen.findByText('Attestation recorded and an issue raised')).toBeInTheDocument();
    expect(sent).toEqual({ period: '2026-Q4', result: 'not_operating', comment: 'Reviewer on leave' });
  });
});

const TEST = {
  id: 't1', testNo: 'CT-000001', controlId: 'c2', controlNo: 'C-000002', controlTitle: 'Quarterly privileged access review', period: '2026-Q4', method: 'inspection',
  testerId: 'u1', reviewerId: null, populationSize: null, sampleSize: 2, exceptions: 0, result: null, conclusion: null, status: 'planned', dueDate: '2027-01-02',
  submittedAt: null, signedOffAt: null, version: 1, orgUnitId: 'o1', keyControl: true, controlOwnerId: 'u2', steps: [], samples: [],
};

describe('control test', () => {
  it('needs every sample and a conclusion, then saves the work and submits', async () => {
    const calls: string[] = [];
    let body: Record<string, unknown> | null = null;
    mockApi({
      ...base([perm('CONTROL_TEST', 'EXECUTE')]),
      '/v1/control-tests/t1': TEST,
      '/v1/documents': [],
      'PATCH /v1/control-tests/t1': async (_u: URL, r: Request) => {
        calls.push('PATCH');
        body = (await r.json()) as Record<string, unknown>;
        return { ...TEST, status: 'in_progress' };
      },
      'POST /v1/control-tests/t1/submit': () => {
        calls.push('SUBMIT');
        return { ...TEST, status: 'in_review', result: 'ineffective', exceptions: 1 };
      },
    });
    const { container } = renderWithApp(<TestPage />, { path: '/controls/tests/t1', route: '/controls/tests/:id' });
    await userEvent.type(await screen.findByRole('textbox', { name: 'Reference for sample 1' }), 'VM-1');
    await userEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(screen.getByText('Test 1 more sample before submitting.')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Reference for sample 2' }), 'VM-2');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Outcome for sample 2' }), 'exception');
    expect(screen.getByText('Will fail: exceptions found')).toBeInTheDocument();
    expect(screen.getByText('2 of 2 tested, 1 exceptions')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(screen.getByText('Write a conclusion before submitting.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.type(screen.getByRole('textbox', { name: /^Conclusion/ }), 'One change lacked approval.');
    await userEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    await waitFor(() => expect(calls).toEqual(['PATCH', 'SUBMIT']));
    expect(body).toMatchObject({ sampleSize: 2, samples: [{ reference: 'VM-1', result: 'pass' }, { reference: 'VM-2', result: 'exception' }], conclusion: 'One change lacked approval.' });
  });

  it('lets someone else sign off, and warns what a failed test will do', async () => {
    let decision: unknown = null;
    mockApi({
      ...base(),
      '/v1/control-tests/t1': { ...TEST, testerId: 'u3', status: 'in_review', result: 'ineffective', exceptions: 1, conclusion: 'One change lacked approval.', samples: [{ seq: 1, reference: 'VM-1', result: 'pass', notes: null }, { seq: 2, reference: 'VM-2', result: 'exception', notes: 'No approver' }] },
      '/v1/documents': [],
      'POST /v1/control-tests/t1/review': async (_u: URL, r: Request) => {
        decision = await r.json();
        return { test: TEST, issue: { id: 'i1' } };
      },
    });
    renderWithApp(<TestPage />, { path: '/controls/tests/t1', route: '/controls/tests/:id' });
    expect(await screen.findByRole('textbox', { name: 'Reference for sample 2' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Sign off' }));
    expect(screen.getByText(/1 exception: the control will count as not working/)).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign off' }));
    expect(await screen.findByText('Signed off; an issue was raised and risk owners were told')).toBeInTheDocument();
    expect(decision).toEqual({ decision: 'sign_off' });
  });
});

describe('compliance coverage', () => {
  it('summarises coverage, hides what does not apply, and records an applicability decision', async () => {
    let decided: unknown = null;
    mockApi({
      ...base(),
      '/v1/frameworks': [{ id: 'f1', code: 'RBI_CYBER', name: 'RBI cyber directions', version: null, jurisdiction: 'IN', obligationType: 'DIRECTION', appliesTo: ['bank'], effectiveFrom: null, effectiveTo: null, status: 'in_force', supersededBy: null, checkedOn: null, sourceUrl: 'https://rbi.org.in', notes: null, reviewStatus: 'unreviewed', requirements: 3 }],
      '/v1/frameworks/f1/requirements': [],
      '/v1/compliance/coverage': {
        framework: { id: 'f1', code: 'RBI_CYBER', name: 'RBI cyber directions', status: 'in_force' },
        orgUnitId: 'o1',
        summary: { covered: 1, covered_untested: 0, partial: 0, gap: 1, not_applicable: 1 },
        items: [
          { requirementId: 'q1', ref: 'V-L', title: 'Least privilege and MFA', applicable: true, applicabilitySource: 'entity_type', rationale: null, status: 'covered', controls: [{ controlId: 'c1', controlNo: 'C-000001', title: 'MFA', coverage: 'full', operating: 'effective', effectiveness: 'effective' }] },
          { requirementId: 'q2', ref: 'V-Z', title: 'Report incidents within 6 hours', applicable: true, applicabilitySource: 'entity_type', rationale: null, status: 'gap', controls: [] },
          { requirementId: 'q3', ref: 'VII', title: 'IS audit policy', applicable: false, applicabilitySource: 'not_matched', rationale: null, status: 'not_applicable', controls: [] },
        ],
      },
      'PUT /v1/applicability': async (_u: URL, r: Request) => {
        decided = await r.json();
        return { ok: true };
      },
    });
    const { container } = renderWithApp(<FrameworkPage />, { path: '/compliance/frameworks/f1', route: '/compliance/frameworks/:id' });
    expect(await screen.findByText('Report incidents within 6 hours')).toBeInTheDocument();
    expect(screen.queryByText('IS audit policy')).not.toBeInTheDocument();
    expect(screen.getByText('1 of 2 applicable requirements covered by working controls; 1 gaps.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getAllByRole('button', { name: "Record that it doesn't apply" })[1]!);
    const d = screen.getByRole('dialog');
    await userEvent.type(within(d).getByRole('textbox', { name: /Why/ }), 'Handled by the group CERT team');
    await userEvent.click(within(d).getByRole('button', { name: 'Record decision' }));
    await waitFor(() => expect(decided).toEqual({ requirementId: 'q2', orgUnitId: 'o1', applicable: false, rationale: 'Handled by the group CERT team' }));
  });
});

describe('evidence', () => {
  it('uploads a file as evidence and reports a blocked file', async () => {
    mockApi({ ...base([perm('EVIDENCE', 'UPLOAD')]), '/v1/documents': [] });
    const { container } = renderWithApp(<EvidencePanel objectType="CONTROL" objectId="c1" canUpload />);
    expect(await screen.findByText('No evidence yet')).toBeInTheDocument();
    const input = screen.getByTestId('evidence-file') as HTMLInputElement;
    await userEvent.upload(input, new File(['log'], 'restore-log.txt', { type: 'text/plain' }));
    const d = screen.getByRole('dialog', { name: 'Add evidence' });
    expect(within(d).getByRole('textbox', { name: /Title/ })).toHaveValue('restore-log');
    await userEvent.click(within(d).getByRole('button', { name: 'Upload' }));
    expect(await screen.findByText('restore-log.txt uploaded and scanned')).toBeInTheDocument();
    expect(uploads[0]).toEqual({ name: 'restore-log.txt', target: { objectType: 'CONTROL', objectId: 'c1', title: 'restore-log' } });
    await userEvent.upload(input, new File(['X5O'], 'bad.txt', { type: 'text/plain' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Add evidence' })).getByRole('button', { name: 'Upload' }));
    expect(await screen.findByText('The file was blocked by the malware scanner and not stored.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('lets the requester view submitted evidence and accept it', async () => {
    let decided: unknown = null;
    mockApi({
      ...base(),
      '/v1/evidence-requests': [
        { id: 'e1', objectType: 'CONTROL', objectId: 'c3', title: 'December restore report', description: null, requestedBy: 'u1', assigneeId: 'u2', dueDate: '2027-01-02', status: 'submitted', documentId: 'd1', response: 'Signed log attached', decidedAt: null, overdue: false },
      ],
      '/v1/documents/d1': { id: 'd1', title: 'Restore log', objectType: 'CONTROL', objectId: 'c3', currentVersion: 1, createdBy: 'u2', createdAt: '2026-12-22T10:00:00Z', versions: [{ version: 1, filename: 'restore.txt', mime: 'text/plain', sizeBytes: 40, sha256: 'ab'.repeat(32), scanStatus: 'clean', uploadedBy: 'u2', uploadedAt: '2026-12-22T10:00:00Z' }] },
      '/v1/documents/d1/preview': () => new Response('412 files restored', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }),
      'POST /v1/evidence-requests/e1/decision': async (_u: URL, r: Request) => {
        decided = await r.json();
        return { ok: true };
      },
    });
    const { container } = renderWithApp(<EvidenceRequestsPage />, { path: '/compliance/evidence' });
    expect(await screen.findByText('0 waiting for you to provide; 1 for you to check.')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'View evidence' }));
    expect(await screen.findByText('412 files restored')).toBeInTheDocument();
    expect(screen.getByText('Scanned, clean')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Accept this evidence?' })).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(decided).toEqual({ decision: 'accept' }));
  });
});
