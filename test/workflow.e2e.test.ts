import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import { WorkflowService } from '../src/workflow/workflow.service.js';
import { assign, newTenant, newUser, startApp, type TestApp, type TestTenant } from './helpers.js';

let t: TestApp;
let ten: TestTenant;
let finance: string;
let requester: { id: string; token: string };
let reviewer: { id: string; token: string };
let outsider: { id: string; token: string };

const objectId = () => crypto.randomUUID();

/** Starts a TEST_REQUEST workflow as the requester and submits it, like a business module will. */
async function startAndSubmit(): Promise<string> {
  const wf = t.app.get(WorkflowService);
  const db = t.app.get(Db);
  const inst = await db.txAs(ten.tenantId, requester.id, (q) => wf.start(q, requester.id, { objectType: 'TEST_REQUEST', objectId: objectId(), orgUnitId: finance }));
  await t.http.post(`/v1/workflow-instances/${inst.id}/actions`).set(ten.auth(requester.token)).send({ action: 'submit' }).expect(200);
  return inst.id;
}

beforeAll(async () => {
  t = await startApp();
  ten = await newTenant(t, 'wf');
  finance = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'FIN', name: 'Finance', type: 'business_unit' }).expect(201)).body.id;
  const hr = (await t.http.post('/v1/org-units').set(ten.auth()).send({ parentId: ten.rootOrgUnitId, code: 'HR', name: 'HR', type: 'business_unit' }).expect(201)).body.id;
  const role = (await t.http.post('/v1/roles').set(ten.auth()).send({ code: 'REVIEWER', name: 'Reviewer', permissions: [{ object: 'WORKFLOW', activity: 'DISPLAY' }] }).expect(201)).body.id;
  requester = await newUser(t, ten, finance, 'Riya');
  reviewer = await newUser(t, ten, finance, 'Ravi');
  outsider = await newUser(t, ten, hr, 'Omar');
  await assign(t, ten, reviewer.id, role, finance);
  await assign(t, ten, requester.id, role, finance); // also a reviewer: must still not approve their own request
  await assign(t, ten, outsider.id, role, hr); // reviewer elsewhere: must not see Finance steps
});
afterAll(() => t.close());

describe('approval workflow', () => {
  it('routes a submitted request to approvers covering its org unit, never to the requester', async () => {
    const id = await startAndSubmit();
    const inbox = await t.http.get('/v1/inbox').set(ten.auth(reviewer.token)).expect(200);
    expect(inbox.body.approvals.map((s: { instanceId: string }) => s.instanceId)).toContain(id);
    const own = await t.http.get('/v1/inbox').set(ten.auth(requester.token)).expect(200);
    expect(own.body.approvals.map((s: { instanceId: string }) => s.instanceId)).not.toContain(id);
    expect(own.body.myRequests.map((s: { id: string }) => s.id)).toContain(id);
    const other = await t.http.get('/v1/inbox').set(ten.auth(outsider.token)).expect(200);
    expect(other.body.approvals.map((s: { instanceId: string }) => s.instanceId)).not.toContain(id);
    const notes = await t.http.get('/v1/notifications').set(ten.auth(reviewer.token)).expect(200);
    const note = notes.body.items.find((n: { templateCode: string }) => n.templateCode === 'approval.requested');
    expect(note).toBeTruthy();
    expect(note.subject).toBe('Approval needed'); // same wording as the email
    expect(note.text).toMatch(/waiting for your approval/);
  });

  it('enforces segregation of duties and approver scope, then completes on approval', async () => {
    const id = await startAndSubmit();
    const detail = await t.http.get(`/v1/workflow-instances/${id}`).set(ten.auth()).expect(200);
    const stepId = detail.body.steps[0].id;
    const self = await t.http.post(`/v1/approvals/${stepId}/decision`).set(ten.auth(requester.token)).send({ decision: 'approve' }).expect(403);
    expect(self.body.detail).toMatch(/Segregation of duties/);
    await t.http.post(`/v1/approvals/${stepId}/decision`).set(ten.auth(outsider.token)).send({ decision: 'approve' }).expect(403);
    const ok = await t.http.post(`/v1/approvals/${stepId}/decision`).set(ten.auth(reviewer.token)).send({ decision: 'approve', comment: 'Looks right' }).expect(200);
    expect(ok.body).toMatchObject({ state: 'approved' });
    expect(ok.body.completedAt).toBeTruthy();
    await t.http.post(`/v1/approvals/${stepId}/decision`).set(ten.auth(reviewer.token)).send({ decision: 'reject' }).expect(409);
    const history = await t.http.get(`/v1/audit/history/WORKFLOW_INSTANCE/${id}`).set(ten.auth()).expect(200);
    expect(history.body.map((h: { action: string }) => h.action)).toEqual(['create', 'transition', 'transition']);
  });

  it('lets the requester withdraw, cancelling the open step', async () => {
    const id = await startAndSubmit();
    const res = await t.http.post(`/v1/workflow-instances/${id}/actions`).set(ten.auth(requester.token)).send({ action: 'withdraw' }).expect(200);
    expect(res.body.state).toBe('draft');
    const detail = await t.http.get(`/v1/workflow-instances/${id}`).set(ten.auth()).expect(200);
    expect(detail.body.steps[0].decision).toBe('cancelled');
    await t.http.post(`/v1/workflow-instances/${id}/actions`).set(ten.auth(reviewer.token)).send({ action: 'submit' }).expect(403);
    await t.http.post(`/v1/workflow-instances/${id}/actions`).set(ten.auth(requester.token)).send({ action: 'approve' }).expect(400);
    await t.http.post(`/v1/workflow-instances/${id}/actions`).set(ten.auth(requester.token)).send({ action: 'teleport' }).expect(409);
  });

  it('escalates overdue steps once and notifies approvers and requester', async () => {
    const id = await startAndSubmit();
    await t.owner.query("UPDATE approval_step SET sla_due_at = now() - interval '1 hour' WHERE instance_id = $1", [id]);
    const wf = t.app.get(WorkflowService);
    expect(await wf.sweepOverdue()).toBeGreaterThanOrEqual(1);
    expect(await wf.sweepOverdue()).toBe(0);
    const notes = await t.http.get('/v1/notifications').set(ten.auth(requester.token)).expect(200);
    const overdue = notes.body.items.find((n: { templateCode: string }) => n.templateCode === 'approval.overdue');
    expect(overdue).toBeTruthy();
    await t.http.post(`/v1/notifications/${overdue.id}/read`).set(ten.auth(requester.token)).expect(204);
    await t.http.post(`/v1/notifications/${overdue.id}/read`).set(ten.auth(reviewer.token)).expect(404);
  });
});

describe('workflow definitions viewer', () => {
  it('lists the registered definitions read-only to people with workflow display, and refuses others', async () => {
    const res = await t.http.get('/v1/workflow-definitions').set(ten.auth(reviewer.token)).expect(200);
    const risk = res.body.find((d: { objectType: string }) => d.objectType === 'RISK');
    expect(risk.initial).toBeTruthy();
    expect(Object.values(risk.states).some((s) => (s as { approval?: { approverRole: string } }).approval?.approverRole)).toBe(true);
    expect(res.body.map((d: { objectType: string }) => d.objectType)).toEqual([...res.body.map((d: { objectType: string }) => d.objectType)].sort());
    const nobody = await newUser(t, ten, finance, 'Nina');
    await t.http.get('/v1/workflow-definitions').set(ten.auth(nobody.token)).expect(403);
  });
});
