/**
 * Response shapes the screens rely on. The contract does not describe responses yet, so these mirror the
 * backend's SQL (rows come back camelCased). Keep each one next to the endpoint it belongs to.
 */

/** GET /v1/me */
export interface Me {
  user: { id: string; idpSubject: string; email: string; name: string; orgUnitId: string; status: string; version: number };
  tenant: { id: string; code: string; name: string; region: string };
}

/** GET /v1/me/permissions */
export interface EffectivePermission {
  object: string;
  activity: string;
  scopeOrgId: string;
  includeChildren: boolean;
  tenantWide: boolean;
}

/** GET /v1/tenant/settings */
export interface TenantSettings {
  id: string;
  code: string;
  name: string;
  region: string;
  dataResidency?: string;
  timeZone: string;
  fiscalYearStartMonth: number;
  status: string;
  calendar: { today: string; timeZone: string; quarter: string; half: string; year: string; fiscalYearStartMonth: number };
}

/** GET /v1/org-units */
export interface OrgUnit {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  type: string;
  path: string;
}

/** GET /v1/dashboards/risk-owner */
export interface RiskOwnerDashboard {
  risks: { id: string; riskNo: string; title: string; status: string; residualScore: number | string | null; residualBand: string | null; appetiteBreached: boolean | null }[];
  actions: { id: string; actionNo: string; title: string; dueDate: string | null; status: string; pctDone: number | null; overdue: boolean }[];
  indicators: { id: string; code: string; name: string; value: number | string | null; status: 'green' | 'amber' | 'red' | null; periodEnd: string | null }[];
  issues: { id: string; issueNo: string; title: string; severity: string; status: string; dueDate: string | null; overdue: boolean }[];
  approvalsWaiting: number;
}

/** GET /v1/inbox */
export interface Inbox {
  approvals: {
    stepId: string;
    stepCode: string;
    slaDueAt: string | null;
    escalatedAt: string | null;
    createdAt: string;
    instanceId: string;
    objectType: string;
    objectId: string;
    state: string;
    orgUnitId: string;
    startedBy: string;
    onBehalfOf: string | null;
  }[];
  myRequests: unknown[];
}

/** GET /v1/me/work */
export interface MyWork {
  total: number;
  counts: Record<string, number>;
  items: { type: string; id: string; no: string; title: string; orgUnitId: string }[];
}

/** GET /v1/reports/heatmap */
export interface Heatmap {
  scoreType: string;
  likelihoodLevels: number;
  impactLevels: number;
  bands: { code: string; label: string; min: number; max: number; color: string }[];
  cells: { likelihood: number; impact: number; count: number; maxScore: number; band: string }[];
  total: number;
  unplotted: number;
}

/** GET /v1/config/custom-fields */
export interface CustomFieldDef {
  id: string;
  objectType: string;
  key: string;
  label: string;
  dataType: 'text' | 'number' | 'date' | 'boolean' | 'select';
  required: boolean;
  options: string[];
  active: boolean;
  version?: number;
}

// ---------- F2: work, administration and organisation ----------

/** GET /v1/users (paged) and /v1/users/{id} */
export interface User {
  id: string;
  idpSubject: string;
  email: string;
  name: string;
  orgUnitId: string;
  status: 'active' | 'inactive' | string;
  version: number;
}

/** GET /v1/roles */
export interface Role {
  id: string;
  code: string;
  name: string;
  isSystem: boolean;
  version: number;
  permissions: { object: string; activity: string }[];
}

/** GET /v1/roles/catalog */
export interface PermissionDef {
  object: string;
  activity: string;
  description: string;
}

/** GET /v1/role-assignments */
export interface RoleAssignment {
  id: string;
  userId: string;
  roleId: string;
  roleCode: string;
  scopeOrgId: string;
  includeChildren: boolean;
  validFrom: string;
  validTo: string | null;
}

/** GET /v1/org-units (full row) */
export interface OrgUnitRow extends OrgUnit {
  entityTypes: string[];
  validFrom: string;
  validTo: string | null;
  version: number;
}

/** GET /v1/users/{id}/work */
export interface UserWork extends MyWork {
  user: { id: string; name: string; status: string };
}

/** POST /v1/users/{id}/handover */
export interface HandoverResult {
  dryRun: boolean;
  from: { id: string; name: string };
  to: { id: string; name: string };
  moved: number;
  skipped: { type: string; id: string; no: string; reason: string }[] | number;
  items: unknown[];
}

/** GET /v1/workflow-instances/{id} */
export interface WorkflowInstance {
  id: string;
  definitionId: string;
  objectType: string;
  objectId: string;
  orgUnitId: string;
  state: string;
  startedBy: string;
  completedAt: string | null;
  steps: { id: string; stepCode: string; approverRole: string; decision: string | null; decidedBy: string | null; decidedAt: string | null; comment: string | null; slaDueAt: string | null; escalatedAt: string | null; createdAt: string }[];
}

/** GET /v1/workflow-definitions */
export interface WorkflowDefinition {
  objectType: string;
  version: number;
  initial: string;
  states: Record<string, { final?: boolean; approval?: { stepCode: string; approverRole: string; slaHours: number } }>;
  transitions: { from: string; action: string; to: string }[];
}

/** GET /v1/notifications */
export interface NotificationItem {
  id: string;
  templateCode: string;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
  /** Rendered by the server with the same wording as the email. */
  subject: string;
  text: string;
  path: string | null;
}

/** GET /v1/notification-templates and /v1/me/notification-preferences */
export interface NotificationTemplate {
  code: string;
  urgent: boolean;
}
export interface NotificationPreference {
  templateCode: string;
  email: 'immediate' | 'digest' | 'off';
}

/** GET /v1/delegations */
export interface Delegation {
  id: string;
  delegatorId: string;
  delegateId: string;
  roleId: string | null;
  validFrom: string;
  validTo: string;
  reason: string;
  revokedAt: string | null;
  active: boolean;
}

/** GET /v1/risk-categories */
export interface RiskCategory {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  description: string | null;
  source: string;
  active: boolean;
  version: number;
  depth: number;
  path: string[];
}

/** GET /v1/objectives */
export interface Objective {
  id: string;
  parentId: string | null;
  orgUnitId: string;
  code: string;
  name: string;
  description: string | null;
  ownerId: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  status: string;
  version: number;
}

/** Scoring profiles */
export interface ScoringDefinition {
  method: string;
  dimensions: { key: string; label: string; levels: { level: number; label: string; description?: string }[] }[];
  scoredDimensions: string[];
  bands: { code: string; label: string; min: number; max: number; color: string; escalateToRole?: string }[];
  [k: string]: unknown;
}
export interface ScoringProfileSummary {
  id: string;
  code: string;
  version: number;
  name: string;
  status: string;
  effectiveFrom: string | null;
  activatedAt: string | null;
  createdAt: string;
}
export interface ScoringProfile extends ScoringProfileSummary {
  definition: ScoringDefinition;
}

/** GET /v1/config/number-ranges */
export interface NumberRange {
  objectType: string;
  prefix: string;
  nextValue: string | number;
  padding: number;
}

/** GET /v1/tenant/saml (empty body when not set) and /v1/tenant/security */
export interface SamlSettings {
  id: string;
  idpEntityId: string;
  ssoUrl: string;
  subjectAttribute: string | null;
  active: boolean;
  certCount: number;
  updatedAt: string;
  version: number;
}
export interface TenantSecurity {
  requireMfa: boolean;
  mfaAcrValues: string[];
  kmsKeyArn: string | null;
}

/** GET /v1/scim-tokens (POST adds `token`, shown once) */
export interface ScimToken {
  id: string;
  name: string;
  subjectFrom: string;
  defaultOrgUnitId: string;
  manageRoles: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string;
  token?: string;
}

/** GET /v1/connectors */
export interface Connector {
  id: string;
  kind: 'jira' | 'servicenow' | string;
  name: string;
  settings: Record<string, unknown>;
  active: boolean;
  lastSeq: number | null;
  lastError: string | null;
  lastRunAt: string | null;
  createdAt: string;
}

/** GET /v1/webhooks (POST and rotate add `secret`, shown once) */
export interface Webhook {
  id: string;
  url: string;
  description: string | null;
  eventTypes: string[];
  active: boolean;
  consecutiveDead: number;
  disabledReason: string | null;
  createdAt: string;
  version: number;
  secret?: string;
}
export interface WebhookDelivery {
  id: string;
  eventId: string;
  eventType: string;
  status: string;
  attempts: number;
  nextAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

/** GET /v1/chat-channels */
export interface ChatChannel {
  id: string;
  kind: 'teams' | 'slack';
  name: string;
  templates: string[];
  active: boolean;
  createdAt: string;
}

/** GET /v1/security-events */
export interface SecurityEvent {
  id: string;
  eventType: string;
  actorId: string | null;
  requestId: string | null;
  ip: string | null;
  detail: Record<string, unknown>;
  occurredAt: string;
}

/** GET /v1/audit/history/{objectType}/{id} */
export interface HistoryEntry {
  id: string;
  seq: string;
  action: string;
  actorId: string | null;
  occurredAt: string;
  requestId: string | null;
  items: { fieldName: string; oldValue: string | null; newValue: string | null }[];
}

/** POST /v1/audit/verify */
export interface ChainCheck {
  ok: boolean;
  checked: number;
  headSeq: string;
  headHash: string;
  firstBadSeq?: string;
  [k: string]: unknown;
}

/** GET /v1/tenant/exports */
export interface TenantExport {
  id: string;
  status: string;
  sha256: string | null;
  sizeBytes: number | string | null;
  tables: number | null;
  rows: number | string | null;
  requestedBy?: string;
  createdAt: string;
}

/** GET /v1/config/transport/history */
export interface TransportEntry {
  id: string;
  direction: 'export' | 'import';
  bundleHash: string;
  sourceTenant: string | null;
  parts: string[];
  summary: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
}
