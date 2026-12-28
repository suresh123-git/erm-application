/**
 * Message texts for every notification. In-app clients build their own UI from template code and
 * payload; these texts are for email, Teams and Slack. Payload values come from the platform's own
 * records, are trimmed, and are stripped of control characters before use.
 */
type P = Record<string, unknown>;
export interface Rendered { subject: string; text: string; path: string | null }
interface Template { urgent: boolean; subject: (p: P) => string; text: (p: P) => string; path?: (p: P) => string | null }

const v = (p: P, k: string, d = '') => String(p[k] ?? d).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
const ref = (p: P, ...keys: string[]) => keys.map((k) => v(p, k)).find(Boolean) ?? '';

const T: Record<string, Template> = {
  'approval.requested': { urgent: true, subject: () => 'Approval needed', text: (p) => `A ${v(p, 'objectType').toLowerCase().replace(/_/g, ' ')} is waiting for your approval.`, path: () => '/inbox' },
  'approval.decided': { urgent: false, subject: (p) => `Your request was ${v(p, 'decision') === 'approve' ? 'approved' : 'rejected'}`, text: (p) => `Decision: ${v(p, 'decision')}. New state: ${v(p, 'state')}.`, path: () => '/inbox' },
  'approval.overdue': { urgent: true, subject: () => 'Approval overdue', text: (p) => `An approval for a ${v(p, 'objectType').toLowerCase().replace(/_/g, ' ')} is past its deadline.`, path: () => '/inbox' },
  'action.assigned': { urgent: false, subject: (p) => `Action ${v(p, 'actionNo')} assigned to you`, text: (p) => `${v(p, 'title')} (due ${v(p, 'dueDate')}).`, path: (p) => `/action-plans/${v(p, 'actionId')}` },
  'action.overdue': { urgent: false, subject: (p) => `Action ${v(p, 'actionNo')} is overdue`, text: (p) => `${v(p, 'title')} was due ${v(p, 'dueDate')}.`, path: (p) => `/action-plans/${v(p, 'actionId')}` },
  'appetite.breach': { urgent: true, subject: () => 'Risk appetite breached', text: (p) => `${ref(p, 'riskNo', 'indicatorCode')} is outside the approved appetite.`, path: (p) => (p.riskId ? `/risks/${v(p, 'riskId')}` : `/indicators/${v(p, 'indicatorId')}`) },
  'assessment.requested': { urgent: false, subject: () => 'Assessment requested', text: (p) => `Please assess ${v(p, 'riskNo', 'a risk')}.`, path: (p) => `/risks/${v(p, 'riskId')}` },
  'board_pack.released': { urgent: true, subject: (p) => `Board pack ${v(p, 'period')} released`, text: () => 'A new board risk report is ready to read.', path: (p) => `/board-packs/${v(p, 'packId')}` },
  'control.attestation_requested': { urgent: false, subject: () => 'Control attestation requested', text: (p) => `Please attest ${v(p, 'controlNo', 'your control')} for ${v(p, 'period')}.`, path: (p) => `/controls/${v(p, 'controlId')}` },
  'control.ineffective': { urgent: true, subject: (p) => `Control ${v(p, 'controlNo')} failed testing`, text: () => 'A control linked to your risk was found ineffective. Consider reassessing the residual risk.', path: (p) => `/controls/${v(p, 'controlId')}` },
  'control_test.assigned': { urgent: false, subject: () => 'Control test assigned', text: (p) => `Test ${v(p, 'testNo')} is assigned to you.`, path: (p) => `/control-tests/${v(p, 'testId')}` },
  'control_test.planned': { urgent: false, subject: () => 'Control tests planned', text: (p) => `Tests were planned for ${v(p, 'period')}.`, path: () => '/control-tests' },
  'control_test.returned': { urgent: false, subject: () => 'Control test returned', text: (p) => `Test ${v(p, 'testNo')} needs changes: ${v(p, 'comment')}`, path: (p) => `/control-tests/${v(p, 'testId')}` },
  'evidence.requested': { urgent: false, subject: () => 'Evidence requested', text: (p) => `${v(p, 'title', 'Evidence')} is due ${v(p, 'dueDate')}.`, path: () => '/evidence-requests' },
  'evidence.submitted': { urgent: false, subject: () => 'Evidence submitted', text: (p) => `${v(p, 'title', 'Requested evidence')} was submitted for review.`, path: () => '/evidence-requests' },
  'incident.reported': { urgent: true, subject: (p) => `Incident ${v(p, 'incidentNo')} reported`, text: (p) => `${v(p, 'title')}${p.cyber ? ' (cyber)' : ''}${p.personalDataInvolved ? ' (personal data)' : ''}. Regulator clocks running: ${v(p, 'clocks', '0')}.`, path: (p) => `/incidents/${v(p, 'incidentId')}` },
  'incident.assigned': { urgent: true, subject: (p) => `Incident ${v(p, 'incidentNo')} assigned to you`, text: () => 'You are the handler for this incident.', path: (p) => `/incidents/${v(p, 'incidentId')}` },
  'regulatory.due_soon': { urgent: true, subject: (p) => `Regulator deadline in under an hour: ${v(p, 'ruleCode')}`, text: (p) => `${v(p, 'regulator')} report for ${v(p, 'incidentNo')} is due ${v(p, 'dueAt')}.`, path: (p) => `/incidents/${v(p, 'incidentId')}` },
  'regulatory.overdue': { urgent: true, subject: (p) => `Regulator deadline missed: ${v(p, 'ruleCode')}`, text: (p) => `${v(p, 'regulator')} report for ${v(p, 'incidentNo')} was due ${v(p, 'dueAt')}. Submit now and record the reference.`, path: (p) => `/incidents/${v(p, 'incidentId')}` },
  'issue.raised': { urgent: false, subject: (p) => `Issue ${v(p, 'issueNo')} raised`, text: (p) => `${v(p, 'title')} (${v(p, 'severity')}).`, path: (p) => `/issues/${v(p, 'issueId')}` },
  'issue.validation_requested': { urgent: false, subject: (p) => `Issue ${v(p, 'issueNo')} ready for validation`, text: () => 'The owner says remediation is complete. Please validate it.', path: (p) => `/issues/${v(p, 'issueId')}` },
  'issue.closed': { urgent: false, subject: (p) => `Issue ${v(p, 'issueNo')} closed`, text: (p) => `Validated: ${v(p, 'note')}`, path: (p) => `/issues/${v(p, 'issueId')}` },
  'issue.reopened': { urgent: false, subject: (p) => `Issue ${v(p, 'issueNo')} reopened`, text: (p) => `Validation found: ${v(p, 'note')}`, path: (p) => `/issues/${v(p, 'issueId')}` },
  'issue.extension_requested': { urgent: false, subject: (p) => `Extension requested for ${v(p, 'issueNo')}`, text: (p) => `New due date asked: ${v(p, 'newDue')}.`, path: (p) => `/issues/${v(p, 'issueId')}` },
  'kri.persistent_breach': { urgent: true, subject: (p) => `KRI ${v(p, 'code')} red for ${v(p, 'streak', 'several')} periods`, text: (p) => `${v(p, 'name', 'An indicator')} has stayed red.`, path: (p) => `/indicators/${v(p, 'indicatorId')}` },
  'report.export_ready': { urgent: false, subject: (p) => `Your ${v(p, 'exportType').replace(/_/g, ' ')} export is ready`, text: (p) => `${v(p, 'rows', '0')} rows. Sign in to download it.`, path: (p) => `/reports/export-files/${v(p, 'exportFileId')}` },
  'risk.band_escalation': { urgent: true, subject: (p) => `Risk ${v(p, 'riskNo')} rated ${v(p, 'band')}`, text: () => 'An approved assessment placed this risk in an escalation band.', path: (p) => `/risks/${v(p, 'riskId')}` },
  'webhook.disabled': { urgent: true, subject: () => 'A webhook was switched off', text: (p) => `Deliveries to ${v(p, 'url')} stopped: ${v(p, 'reason')}.`, path: () => '/admin/webhooks' },
  'work.handed_over': { urgent: false, subject: () => 'Work handed over to you', text: (p) => `${v(p, 'count', 'Several')} items from ${v(p, 'fromName', 'a colleague')} are now yours.`, path: () => '/my-work' },
  'work.orphaned': { urgent: false, subject: (p) => `${v(p, 'name', 'A former user')} left open work`, text: (p) => `${v(p, 'count', 'Some')} open items still belong to an inactive user. Hand them over.`, path: (p) => `/admin/users/${v(p, 'userId')}/work` },
  'vendor.assessment_submitted': { urgent: false, subject: (p) => `Vendor assessment ${v(p, 'assessmentNo')} submitted`, text: (p) => `${v(p, 'vendorName', 'A vendor')} answered the questionnaire (score ${v(p, 'score')}). Please review it.`, path: (p) => `/vendor-assessments/${v(p, 'assessmentId')}` },
  'vendor.contract_renewal': { urgent: false, subject: (p) => `Contract ${v(p, 'contractNo')} needs a renewal decision`, text: (p) => `${v(p, 'vendorName', 'The vendor')}'s contract ends ${v(p, 'endDate')}. The notice period starts now.`, path: (p) => `/vendors/${v(p, 'vendorId')}` },
  'vendor.review_due': { urgent: false, subject: (p) => `Vendor ${v(p, 'vendorNo')} is due for reassessment`, text: (p) => `${v(p, 'vendorName', 'A vendor')} (tier ${v(p, 'tier')}) was due for review on ${v(p, 'dueOn')}.`, path: (p) => `/vendors/${v(p, 'vendorId')}` },
  'vendor.signal': { urgent: true, subject: (p) => `${v(p, 'vendorName', 'A vendor')}: ${v(p, 'kindLabel', 'monitoring alert')}`, text: (p) => `${v(p, 'title')} (${v(p, 'severity')}). The vendor is now due for reassessment.`, path: (p) => `/vendors/${v(p, 'vendorId')}` },
  'bcm.target_missed': { urgent: true, subject: (p) => `Exercise ${v(p, 'exerciseNo')} missed a recovery target`, text: (p) => `${v(p, 'processName', 'A process')} recovered in ${v(p, 'achieved')} h against a target of ${v(p, 'target')} h.`, path: (p) => `/bcm/exercises/${v(p, 'exerciseId')}` },
  'security.finding_overdue': { urgent: true, subject: (p) => `${v(p, 'severity')} finding ${v(p, 'findingNo')} is past its fix deadline`, text: (p) => `${v(p, 'title')} on ${v(p, 'assetName', 'an asset')} was due ${v(p, 'dueAt')}.`, path: (p) => `/security-findings/${v(p, 'findingId')}` },
  'audit.response_requested': { urgent: false, subject: (p) => `Audit finding ${v(p, 'findingNo')} needs your response`, text: (p) => `${v(p, 'title')} (rated ${v(p, 'rating')}). Please respond by ${v(p, 'respondBy')}.`, path: (p) => `/audit/findings/${v(p, 'findingId')}` },
  'audit.report_issued': { urgent: false, subject: (p) => `Audit report ${v(p, 'engagementNo')} issued`, text: (p) => `${v(p, 'title')}: ${v(p, 'opinion')}.`, path: (p) => `/audit/engagements/${v(p, 'engagementId')}` },
  'audit.workpaper_ready': { urgent: false, subject: (p) => `Workpaper ${v(p, 'ref')} is ready for review`, text: (p) => `${v(p, 'title')} on ${v(p, 'engagementNo')}.`, path: (p) => `/audit/engagements/${v(p, 'engagementId')}` },
  'policy.review_due': { urgent: false, subject: (p) => `Policy ${v(p, 'policyNo')} is due for review`, text: (p) => `${v(p, 'title')} was due for review on ${v(p, 'dueOn')}.`, path: (p) => `/policies/${v(p, 'policyId')}` },
  'policy.attestation_requested': { urgent: false, subject: (p) => `Please read and confirm: ${v(p, 'title')}`, text: (p) => `Confirm you have read and will follow the policies in ${v(p, 'campaignNo')} by ${v(p, 'dueDate')}.`, path: () => '/attestations' },
  'regulatory.change_received': { urgent: false, subject: (p) => `${v(p, 'count')} new ${v(p, 'regulator')} item(s) to review`, text: (p) => `Latest: ${v(p, 'first')}.`, path: () => '/regulatory-changes' },
  'regulatory.change_assigned': { urgent: false, subject: (p) => `Review regulatory change ${v(p, 'changeNo')}`, text: (p) => `${v(p, 'title')}`, path: (p) => `/regulatory-changes/${v(p, 'changeId')}` },
  'emerging.review_due': { urgent: false, subject: (p) => `Emerging risk ${v(p, 'erNo')} is due for review`, text: (p) => `${v(p, 'title')} was due for review on ${v(p, 'dueOn')}.`, path: (p) => `/emerging-risks/${v(p, 'id')}` },
  'tenant.key_activated': { urgent: true, subject: () => 'A new encryption key is active', text: (p) => `New files are now encrypted with ${v(p, 'keyArn')}. Keep the previous key enabled until re-encryption finishes.`, path: () => '/admin/encryption' },
  'tenant.key_unavailable': { urgent: true, subject: () => 'Your encryption key cannot be used', text: (p) => `Files cannot be read or saved until the key is enabled again or access is restored (${v(p, 'error', 'access refused')}).`, path: () => '/admin/encryption' },
  'tenant.key_restored': { urgent: true, subject: () => 'Your encryption key works again', text: () => 'Files can be read and saved again.', path: () => '/admin/encryption' },
  'config.promotion_requested': { urgent: false, subject: (p) => `Sandbox ${v(p, 'source')} asks to promote configuration (${v(p, 'promotionNo')})`, text: (p) => `${v(p, 'note')}`, path: (p) => `/admin/promotions/${v(p, 'id')}` },
  'project.escalation_requested': { urgent: false, subject: (p) => `Project risk escalation ${v(p, 'escalationNo')}`, text: (p) => `${v(p, 'count')} project risk(s) need an enterprise decision: ${v(p, 'first')}.`, path: (p) => `/project-escalations/${v(p, 'id')}` },
  'project.escalation_decided': { urgent: false, subject: (p) => `Escalation ${v(p, 'escalationNo')} was ${v(p, 'status')}`, text: (p) => `${v(p, 'comment', '')}`, path: (p) => `/project-escalations/${v(p, 'id')}` },
  'esg.data_requested': { urgent: false, subject: (p) => `ESG data requested for ${v(p, 'period')}`, text: (p) => `${v(p, 'count')} value(s) due by ${v(p, 'dueOn')}.`, path: () => '/esg/my-data' },
  'esg.value_submitted': { urgent: false, subject: (p) => `ESG value to review: ${v(p, 'metric')}`, text: (p) => `${v(p, 'orgUnit')} submitted ${v(p, 'value')} for ${v(p, 'period')}.`, path: (p) => `/esg/values/${v(p, 'id')}` },
  'esg.value_rejected': { urgent: false, subject: (p) => `ESG value sent back: ${v(p, 'metric')}`, text: (p) => `${v(p, 'comment')}`, path: (p) => `/esg/values/${v(p, 'id')}` },
  'delegation.started': { urgent: true, subject: () => 'You are covering approvals', text: (p) => `You can approve on behalf of ${v(p, 'delegatorName', 'a colleague')} until ${v(p, 'validTo')}.`, path: () => '/inbox' },
};

const FALLBACK: Template = { urgent: false, subject: (p) => v(p, 'title', 'New notification'), text: () => 'You have a new notification.', path: () => '/notifications' };

export const isUrgent = (code: string) => (T[code] ?? FALLBACK).urgent;
export const knownTemplates = () => Object.keys(T);

export function render(code: string, payload: P): Rendered {
  const t = T[code] ?? FALLBACK;
  return { subject: t.subject(payload).slice(0, 150), text: t.text(payload).slice(0, 1000), path: t.path?.(payload) ?? null };
}

/** Preference filters: exact code, '<prefix>.*' or '*'. The most specific match wins. */
export function preferenceFor(prefs: { templateCode: string; email: string }[], code: string): string | null {
  const exact = prefs.find((p) => p.templateCode === code);
  if (exact) return exact.email;
  const prefix = prefs.filter((p) => p.templateCode.endsWith('.*') && code.startsWith(p.templateCode.slice(0, -1))).sort((a, b) => b.templateCode.length - a.templateCode.length)[0];
  if (prefix) return prefix.email;
  return prefs.find((p) => p.templateCode === '*')?.email ?? null;
}

/** Push preference: same matching as email, over the rows that set push. Unset: urgent ones only. */
export function pushPreferenceFor(prefs: { templateCode: string; push: string | null }[], code: string): boolean {
  const set = prefs.filter((p) => p.push !== null);
  const pick =
    set.find((p) => p.templateCode === code) ??
    set.filter((p) => p.templateCode.endsWith('.*') && code.startsWith(p.templateCode.slice(0, -1))).sort((a, b) => b.templateCode.length - a.templateCode.length)[0] ??
    set.find((p) => p.templateCode === '*');
  return pick ? pick.push === 'on' : isUrgent(code);
}

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
