/**
 * Response shapes the screens rely on. The contract does not describe responses yet, so these mirror the
 * backend's SQL (rows come back camelCased). Keep each one next to the endpoint it belongs to.
 */

/** GET /v1/me */
export interface Me {
  user: { id: string; idpSubject: string; email: string; name: string; orgUnitId: string; status: string; version: number };
  tenant: { id: string; code: string; name: string; region: string; kind?: 'production' | 'sandbox' };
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
    /** The risk the step is about (risk, assessment or treatment steps). */
    subjectRiskId?: string | null;
    /** What the record is called, so approvers know what they are deciding on. */
    objectTitle?: string | null;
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

// ---------- F3: risk core ----------

type Num = number | string | null;

/** GET /v1/risks (paged) */
export interface RiskRow {
  id: string;
  riskNo: string;
  title: string;
  description: string | null;
  orgUnitId: string;
  categoryId: string;
  ownerId: string;
  templateId: string | null;
  status: 'draft' | 'in_review' | 'active' | 'retired' | string;
  treatment: string | null;
  ext: Record<string, unknown>;
  version: number;
  updatedAt: string;
  orgUnitName?: string;
  categoryCode?: string;
  inherentScore?: Num;
  inherentBand?: string | null;
  residualScore?: Num;
  residualBand?: string | null;
}

/** GET /v1/risks/{id}/aggregate */
export interface RiskAggregate {
  risk: RiskRow;
  drivers: { id: string; description: string; category: string | null }[];
  impacts: { id: string; description: string; category: string | null }[];
  objectives: { id: string; code: string; name: string }[];
  currentScores: { scoreType: 'inherent' | 'residual' | 'target'; score: Num; bandCode: string; exposure: Num; currency: string | null; postedAt: string }[];
  assessments: { id: string; kind: string; status: string; finalScore: Num; finalBand: string | null; assessorId: string; submittedAt: string | null; decidedAt: string | null }[];
  actions: { id: string; actionNo: string; title: string; ownerId: string; dueDate: string; status: string; pctDone: number }[];
  controls: { id: string; controlNo: string; title: string; keyControl: boolean; designRating: string }[];
  indicators: { id: string; code: string; name: string; kind: string; lastValue: Num; lastStatus: 'green' | 'amber' | 'red' | null; lastPeriod: string | null }[];
  openBreaches: { id: string; score: Num; bandCode: string; detectedAt: string; indicatorId?: string | null }[];
  treatment: { id: string; decision: string; rationale: string; status: string; proposedBy: string; proposedAt: string } | null;
  workflow: { id: string; state: string; steps?: unknown[] } | null;
  history: HistoryEntry[];
}

/** GET /v1/risks/{id}/assessments and /v1/assessments/{id} */
export interface Assessment {
  id: string;
  riskId: string;
  profileId: string;
  kind: 'inherent' | 'residual' | 'target';
  campaignId: string | null;
  status: 'draft' | 'in_review' | 'approved' | 'rejected' | string;
  assessorId: string;
  computedScore: Num;
  computedBand: string | null;
  overrideBand: string | null;
  overrideReason: string | null;
  finalScore: Num;
  finalBand: string | null;
  exposure: Num;
  currency: string | null;
  comment: string | null;
  dueDate: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  version: number;
  scores?: { dimension: string; level: number; rawValue: number | null; rationale: string | null; source: string }[];
}

/** GET /v1/risks/{id}/control-effectiveness */
export interface ControlEffectiveness {
  riskId: string;
  overall: string;
  controls: { controlId?: string; id?: string; controlNo?: string; title?: string; designRating?: string; operating?: string; [k: string]: unknown }[];
}

export interface Category2 {
  id: string;
  code: string;
  name: string;
  active: boolean;
  unit?: string;
}

/** GET /v1/saved-views */
export interface SavedView {
  id: string;
  name: string;
  query: Record<string, string>;
  shared: boolean;
  userId: string;
}

/** GET /v1/risk-templates */
export interface RiskTemplate {
  id: string;
  code: string;
  title: string;
  description: string | null;
  categoryId: string;
  defaultDrivers: string[];
  defaultImpacts: string[];
  active?: boolean;
}

/** GET /v1/assessment-campaigns */
export interface Campaign {
  id: string;
  name: string;
  kind: string;
  scopeOrgId: string;
  includeChildren: boolean;
  dueDate: string;
  status: 'draft' | 'launched' | string;
  launchedAt: string | null;
  total?: number;
  done?: number;
  overdue?: number;
  progress?: { status: string; count: number; overdue: number }[];
}

/** GET /v1/appetite, /v1/appetite/status, /v1/appetite/breaches */
export interface AppetiteStatement {
  id: string;
  orgUnitId: string;
  categoryId: string | null;
  statement: string;
  toleranceScore: Num;
  status: string;
  validFrom?: string | null;
  validTo?: string | null;
  version?: number;
  [k: string]: unknown;
}
export interface AppetiteStatus {
  id: string;
  orgUnitId: string;
  orgUnitName: string;
  categoryId: string | null;
  categoryCode: string | null;
  toleranceScore: Num;
  statement: string;
  openBreaches: Num;
  openKriBreaches: Num;
  kriLimits: Num;
  worstResidual: Num;
}
export interface AppetiteBreach {
  id: string;
  riskId: string | null;
  riskNo: string | null;
  title: string | null;
  indicatorId: string | null;
  indicatorCode: string | null;
  indicatorName: string | null;
  value: Num;
  appetiteId: string;
  score: Num;
  bandCode: string | null;
  status: string;
  detectedAt: string;
  resolvedAt: string | null;
}

/** GET /v1/action-plans */
export interface ActionPlan {
  id: string;
  actionNo: string;
  parentType: string;
  parentId: string;
  orgUnitId: string;
  title: string;
  description: string | null;
  ownerId: string;
  dueDate: string;
  status: 'open' | 'in_progress' | 'done' | 'cancelled' | string;
  pctDone: number;
  evidenceRequired: boolean;
  completionNote: string | null;
  completedAt: string | null;
  version: number;
  overdue: boolean;
}

/** GET /v1/indicators and /v1/indicators/{id}/values */
export interface Indicator {
  id: string;
  code: string;
  kind: string;
  name: string;
  description: string | null;
  riskId: string | null;
  orgUnitId: string;
  unit: string;
  frequency: string;
  direction: 'higher_is_worse' | 'lower_is_worse' | string;
  amber: Num;
  red: Num;
  ownerId: string;
  source: string;
  active: boolean;
  version: number;
  lastValue: Num;
  lastStatus: 'green' | 'amber' | 'red' | null;
  lastPeriod: string | null;
}
export interface IndicatorValue {
  periodEnd: string;
  value: Num;
  status: 'green' | 'amber' | 'red';
  [k: string]: unknown;
}

/* ---------- F4 controls, testing, compliance, evidence ---------- */
export type Effectiveness = 'effective' | 'partially_effective' | 'ineffective' | 'not_tested' | 'not_rated';
export interface Control {
  id: string;
  controlNo: string;
  title: string;
  description: string | null;
  type: 'preventive' | 'detective' | 'corrective';
  nature: 'manual' | 'automated' | 'it_dependent_manual';
  frequency: 'event' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual' | 'multiple_daily';
  keyControl: boolean;
  ownerId: string;
  orgUnitId: string;
  status: 'draft' | 'active' | 'retired';
  ext: Record<string, unknown>;
  version: number;
  /** Latest signed-off test result, else the latest attestation. */
  operating: 'effective' | 'ineffective' | 'not_tested';
}
export interface ControlLinks {
  controlId: string;
  risks: { riskId: string; riskNo: string; title: string; status: string; designRating: string; rationale: string | null }[];
  requirements: { requirementId: string; ref: string; title: string; frameworkId: string; frameworkCode: string; frameworkName: string; coverage: 'full' | 'partial'; rationale: string | null }[];
  attestations: { id: string; period: string; result: 'operating' | 'not_operating'; comment: string | null; attestedBy: string; attestedAt: string }[];
}
export interface MatrixRow {
  riskId: string;
  riskNo: string;
  riskTitle: string;
  controlId: string;
  controlNo: string;
  controlTitle: string;
  keyControl: boolean;
  designRating: string;
  operating: string;
}
export interface ControlTest {
  id: string;
  testNo: string;
  controlId: string;
  controlNo: string;
  controlTitle: string;
  period: string;
  method: 'inquiry' | 'observation' | 'inspection' | 'reperformance';
  testerId: string;
  reviewerId: string | null;
  populationSize: number | null;
  sampleSize: number;
  exceptions: number;
  result: 'effective' | 'ineffective' | null;
  conclusion: string | null;
  status: 'planned' | 'in_progress' | 'in_review' | 'signed_off';
  dueDate: string | null;
  submittedAt: string | null;
  signedOffAt: string | null;
  version: number;
  orgUnitId?: string;
  keyControl?: boolean;
  controlOwnerId?: string;
  steps?: { seq: number; description: string; result: 'pass' | 'fail' | 'not_applicable' | null; notes: string | null }[];
  samples?: { seq: number; reference: string; result: 'pass' | 'exception'; notes: string | null }[];
}
export interface Framework {
  id: string;
  code: string;
  name: string;
  version: string | null;
  jurisdiction: string | null;
  obligationType: string;
  appliesTo: string[];
  effectiveFrom: string | null;
  effectiveTo: string | null;
  status: string;
  supersededBy: string | null;
  checkedOn: string | null;
  sourceUrl: string | null;
  notes: string | null;
  reviewStatus: string | null;
  requirements: number;
}
export interface Requirement {
  id: string;
  ref: string;
  title: string;
  detail: string | null;
  parentId: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  citation: string | null;
  sourceUrl: string | null;
  verifyNote: string | null;
  licensedText: string | null;
  licensedTextSource: string | null;
}
export type CoverageStatus = 'covered' | 'covered_untested' | 'partial' | 'gap' | 'not_applicable';
export interface Coverage {
  framework: { id: string; code: string; name: string; status: string };
  orgUnitId: string;
  summary: Record<CoverageStatus, number>;
  items: {
    requirementId: string;
    ref: string;
    title: string;
    applicable: boolean;
    applicabilitySource: 'decision' | 'entity_type' | 'not_matched';
    rationale: string | null;
    status: CoverageStatus;
    controls: { controlId: string; controlNo: string; title: string; coverage: string; operating: string; effectiveness: string }[];
  }[];
}
export interface DocumentVersion {
  version: number;
  filename: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  scanStatus: string;
  uploadedBy: string;
  uploadedAt: string;
}
export interface EvidenceDocument {
  id: string;
  title: string;
  objectType: string;
  objectId: string;
  orgUnitId: string;
  currentVersion: number;
  retentionUntil: string | null;
  legalHold: boolean;
  status: string;
  createdBy: string;
  createdAt: string;
  versions?: DocumentVersion[];
}
export interface EvidenceRequest {
  id: string;
  objectType: string;
  objectId: string;
  title: string;
  description: string | null;
  requestedBy: string;
  assigneeId: string;
  dueDate: string;
  status: 'open' | 'submitted' | 'accepted' | 'rejected';
  documentId: string | null;
  response: string | null;
  decidedAt: string | null;
  overdue: boolean;
}

/* ---------- F5 incidents, issues, reporting, imports ---------- */
export type Severity4 = 'low' | 'medium' | 'high' | 'critical';
export interface Incident {
  id: string;
  incidentNo: string;
  title: string;
  description: string | null;
  occurredAt: string | null;
  detectedAt: string | null;
  awareAt: string;
  reportedBy: string;
  orgUnitId: string;
  categoryId: string | null;
  severity: Severity4;
  cyber: boolean;
  personalDataInvolved: boolean;
  status: 'reported' | 'triaged' | 'investigating' | 'closed';
  handlerId: string | null;
  rootCause: string | null;
  rootCauseCategory: 'people' | 'process' | 'systems' | 'external' | null;
  closedAt: string | null;
  version: number;
  nextDueAt?: string | null;
}
export interface RegClock {
  id: string;
  regulator: string;
  ruleCode: string;
  description: string;
  dueAt: string;
  submittedAt: string | null;
  submissionRef: string | null;
  reason: string | null;
  status: 'pending' | 'overdue' | 'submitted' | 'not_required';
  hoursLeft: number;
}
export interface LossEntry {
  id: string;
  entryType: 'gross_loss' | 'recovery' | 'insurance_recovery' | 'provision' | 'provision_release';
  amount: string;
  currency: string;
  bookedOn: string;
  glRef: string | null;
  note: string | null;
  createdBy: string;
  createdAt: string;
}
export interface IncidentDetail {
  incident: Incident;
  links: { linkedType: 'risk' | 'control'; linkedId: string; linkRole: string }[];
  clocks: RegClock[];
  losses: LossEntry[];
  totals: { currency: string; gross: string; recovered: string; net: string; openProvision: string }[];
}
export interface RegulatorRule {
  id: string;
  code: string;
  regulator: string;
  description: string;
  hours: number;
  whenCyber: boolean;
  whenPersonal: boolean;
  minSeverity: string | null;
  entityTypes: string[];
  requirementRef: string | null;
  active: boolean;
}
export interface Issue {
  id: string;
  issueNo: string;
  sourceType: string;
  sourceId: string | null;
  title: string;
  description: string | null;
  severity: Severity4;
  orgUnitId: string;
  ownerId: string;
  dueDate: string | null;
  status: 'open' | 'in_progress' | 'pending_validation' | 'closed';
  validationRequestedBy: string | null;
  validatedBy: string | null;
  validatedAt: string | null;
  closureNote: string | null;
  closedAt: string | null;
  version: number;
  createdAt: string;
}
export interface IssueDetail {
  issue: Issue;
  actions: { id: string; actionNo: string; title: string; ownerId: string; dueDate: string; status: string; pctDone: number; evidenceRequired: boolean; completedAt: string | null }[];
  extensions: { id: string; oldDue: string | null; newDue: string; reason: string; status: 'pending' | 'approved' | 'rejected'; requestedBy: string; decidedBy: string | null; decidedAt: string | null; createdAt: string }[];
}
export interface Ageing {
  buckets: { bucket: string; total: number; overdue: number; bySeverity: Partial<Record<Severity4, number>> }[];
  total: number;
  overdue: number;
}
export interface CellRisk {
  id: string;
  riskNo: string;
  title: string;
  ownerId: string;
  orgUnitId: string;
  score: string;
  bandCode: string;
  likelihood: number;
  impact: number;
}
export interface CroDashboard {
  generatedAt: string;
  risksByResidualBand: Record<string, number>;
  topRisks: { id: string; riskNo: string; title: string; residualScore: string; residualBand: string; inherentScore: string; appetiteBreached: boolean }[];
  openAppetiteBreaches: number;
  openKriAppetiteBreaches: number;
  kriStatus: Record<string, number>;
  openIssues: { bySeverity: Partial<Record<Severity4, number>>; overdue: number };
  actions: { open: number; overdue: number };
  incidents: { open: number; ytd: number; netLossYtd: { currency: string; net: string }[] };
  pendingRegulatoryClocks: { id: string; incidentNo: string; ruleCode: string; regulator: string; dueAt: string; overdue: boolean }[];
  controlTestsLast12Months: { effective?: number; ineffective?: number };
}
export interface ControlOwnerDashboard {
  period: string;
  controls: { id: string; controlNo: string; title: string; keyControl: boolean; lastTestResult: string | null; lastTestedAt: string | null; attestation: string | null; attestationDue: boolean }[];
  attestationsDue: number;
  issues: { id: string; issueNo: string; title: string; severity: string; status: string; dueDate: string | null }[];
}
export interface AuditorDashboard {
  lastAnchor: { anchorDate: string; headSeq: string; chainHeadHash: string; createdAt: string } | null;
  changesLast30Days: { objectType: string; n: number }[];
  securityEvents: { eventType: string; n: number; lastAt: string }[];
  testsSignedOffLast90Days: number;
  issuesAwaitingValidation: { id: string; issueNo: string; title: string; severity: string; validationRequestedAt: string }[];
  lateRegulatorySubmissions: { incidentNo: string; ruleCode: string; dueAt: string; submittedAt: string | null }[];
}

export interface BoardPackRow {
  id: string;
  period: string;
  status: 'draft' | 'in_review' | 'approved' | 'released' | 'rejected';
  contentSha256: string;
  frozenAt: string;
  preparedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  releasedAt: string | null;
}
export interface BoardPackData {
  from: string;
  to: string;
  period: string;
  risks: { top: { riskNo: string; title: string; residualBand: string; residualScore: number; inherentScore: number; appetiteBreached: boolean }[]; newInPeriod: number; byResidualBand: { band: string; n: number }[] };
  appetite: { openBreaches: { riskNo?: string; title?: string; score?: number }[]; openKriBreaches: { code?: string; name?: string; value?: number }[] };
  kri: { status: string; n: number }[];
  controls: { effective: number; ineffective: number };
  issues: { closedInPeriod: number; openBySeverity: { severity: string; n: number; overdue: number }[] };
  incidents: { inPeriod: { severity: string; n: number }[]; losses: { currency: string; net: number | string }[]; regulatoryLate: unknown[] };
}
export interface BoardPack extends BoardPackRow {
  reportType: string;
  data: BoardPackData;
  commentary: Partial<Record<'summary' | 'risks' | 'appetite' | 'controls' | 'incidents' | 'issues' | 'outlook', string>>;
  version: number;
  integrity?: 'verified' | 'mismatch';
}
export interface ExportSchedule {
  id: string;
  exportType: 'risk_register' | 'issues' | 'incidents';
  frequency: 'weekly' | 'monthly';
  format: 'xlsx' | 'pdf';
  recipients: string[];
  ownerId: string;
  lastRunOn: string | null;
  active: boolean;
}
export interface ImportJob {
  id: string;
  target: 'risk' | 'control';
  templateId?: string | null;
  fileName: string;
  fileSha256?: string;
  status: string;
  sourceRows: number;
  validRows: number;
  duplicateRows: number;
  errorRows: number;
  loadedRows: number;
  createdBy: string;
  createdAt: string;
  loadedBy?: string | null;
  loadedAt?: string | null;
}
export interface ImportReport {
  job: ImportJob;
  problems: { rowNo: number; status: 'error' | 'duplicate'; errors: string[] | null; duplicateOf: string | null }[];
}

// ---------- F6: third-party risk ----------
export type Tier = 'low' | 'medium' | 'high' | 'critical';
export interface Vendor {
  id: string;
  vendorNo: string;
  name: string;
  legalName: string | null;
  country: string;
  website: string | null;
  orgUnitId: string;
  ownerId: string;
  status: 'prospective' | 'active' | 'offboarding' | 'exited';
  tier: Tier | null;
  tierBasis: { points: number; basis: { factor: string; points: number }[] } | null;
  tierOverride: Tier | null;
  tierOverrideReason: string | null;
  effectiveTier: Tier | null;
  annualSpend: string | null;
  residualRating: Tier | null;
  lastAssessedOn: string | null;
  nextReviewOn: string | null;
  version: number;
  createdAt: string;
}
export interface VendorService {
  id: string;
  name: string;
  description: string | null;
  dataAccess: 'none' | 'internal' | 'confidential' | 'personal' | 'sensitive_personal';
  materialOutsourcing: boolean;
  itService: boolean;
  cloud: boolean;
  dataLocation: string;
  substitutability: 'easy' | 'moderate' | 'hard';
  customerFacing: boolean;
  active: boolean;
}
export interface VendorDetail extends Vendor {
  services: VendorService[];
  contracts: { id: string; contractNo: string; title: string; startDate: string; endDate: string | null; status: string; auditRights: boolean; regulatorAccess: boolean; dataLocalisation: boolean }[];
  assessments: { id: string; assessmentNo: string; status: AssessmentStatus; score: string | null; inherentRating: Tier | null; residualRating: Tier | null; dueDate: string; submittedAt: string | null; reviewedAt: string | null }[];
  risks: { id: string; riskNo: string; title: string }[];
}
export interface Contract {
  id: string;
  contractNo: string;
  vendorId: string;
  title: string;
  serviceIds: string[];
  startDate: string;
  endDate: string | null;
  renewalNoticeDays: number;
  terminationNoticeDays: number | null;
  annualValue: string | null;
  currency: string;
  slas: { metric: string; target: string; penalty?: string }[];
  auditRights: boolean;
  regulatorAccess: boolean;
  dataLocalisation: boolean;
  subcontractingNeedsApproval: boolean;
  breachNoticeHours: number | null;
  exitPlan: string | null;
  exitPlanTestedOn: string | null;
  status: 'draft' | 'active' | 'expired' | 'terminated';
  version: number;
  subcontractors: { id: string; name: string; service: string; country: string; status: 'proposed' | 'approved' | 'rejected' | 'removed'; decidedBy: string | null; decidedAt: string | null }[];
  gaps: string[];
}
export type AssessmentStatus = 'draft' | 'sent' | 'submitted' | 'in_review' | 'completed';
export interface QuestionOption {
  value: string;
  label: string;
  score: number;
}
export interface Question {
  id: string;
  text: string;
  type: 'yes_no' | 'choice' | 'multi' | 'text' | 'number' | 'date';
  required: boolean;
  weight: number;
  options?: QuestionOption[];
  yesScore: number;
  guidance?: string;
  showIf?: { question: string; equals: string | boolean };
}
export interface QuestionnaireDefinition {
  sections: { id: string; title: string; weight: number; questions: Question[] }[];
}
export interface QuestionnaireRow {
  id: string;
  code: string;
  version: number;
  name: string;
  status: 'draft' | 'published' | 'retired';
  publishedAt: string | null;
  createdAt: string;
}
export interface Questionnaire extends QuestionnaireRow {
  definition: QuestionnaireDefinition;
}
export interface VendorAssessmentRow {
  id: string;
  assessmentNo: string;
  vendorId: string;
  vendorNo: string;
  vendorName: string;
  vendorOwnerId: string;
  status: AssessmentStatus;
  score: number | null;
  inherentRating: Tier | null;
  residualRating: Tier | null;
  dueDate: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  questionnaire: string;
}
export interface VendorAssessment {
  id: string;
  assessmentNo: string;
  vendorId: string;
  status: AssessmentStatus;
  dueDate: string;
  answers: Record<string, unknown>;
  score: string | null;
  sectionScores: Record<string, number | null> | null;
  inherentRating: Tier | null;
  residualRating: Tier | null;
  reviewerNote: string | null;
  requestedBy: string;
  submittedAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  version: number;
  questionnaireCode: string;
  questionnaireVersion: number;
  definition: QuestionnaireDefinition;
  issues: { id: string; issueNo: string; title: string; severity: string; status: string }[];
}
export interface VendorSignal {
  id: string;
  source: string;
  kind: 'security_rating' | 'breach' | 'adverse_media' | 'sanctions' | 'financial';
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  score: number | null;
  title: string;
  url: string | null;
  observedAt: string;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
}
export interface PortalUser {
  id: string;
  email: string;
  name: string;
  status: 'invited' | 'active' | 'disabled';
  lastSignInAt: string | null;
  createdAt: string;
}
export interface OutsourcingRow {
  vendorNo: string;
  vendor: string;
  country: string;
  service: string;
  itService: boolean;
  cloud: boolean;
  dataAccess: string;
  dataLocation: string;
  tier: Tier | null;
  residualRating: Tier | null;
  lastAssessedOn: string | null;
  nextReviewOn: string | null;
  contractNo: string | null;
  startDate: string | null;
  endDate: string | null;
  auditRights: boolean | null;
  regulatorAccess: boolean | null;
  dataLocalisation: boolean | null;
  subcontractingNeedsApproval: boolean | null;
  breachNoticeHours: number | null;
  exitPlan: boolean | null;
  exitPlanTestedOn: string | null;
  subcontractors: string | null;
}

// ---------- F6: continuity ----------
export interface Process {
  id: string;
  processNo: string;
  name: string;
  description: string | null;
  orgUnitId: string;
  ownerId: string;
  rtoHours: number | null;
  rpoHours: number | null;
  mtpdHours: number | null;
  criticality: Tier | null;
  currentBiaId: string | null;
  status: 'active' | 'retired';
  version: number;
}
export interface ProcessDetail extends Process {
  dependencies: { dependsType: 'process' | 'vendor_service' | 'asset'; dependsId: string; note: string | null; name: string | null; rtoHours: number | null }[];
  plans: { id: string; planNo: string; version: number; title: string; kind: string; status: string }[];
  gaps: string[];
}
export interface ImpactPoint {
  afterHours: number;
  financial: number;
  regulatory: number;
  customer: number;
  reputation: number;
}
export interface Bia {
  id: string;
  processId: string;
  version: number;
  status: 'draft' | 'in_review' | 'approved' | 'rejected' | 'superseded';
  impacts: ImpactPoint[];
  proposedRtoHours: number;
  proposedRpoHours: number;
  mtpdHours: number;
  peakPeriods: string | null;
  minimumStaff: number | null;
  rationale: string;
  preparedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
}
export interface PlanContent {
  scope: string;
  activation: string;
  roles: { role: string; name?: string; deputy?: string }[];
  steps: { order: number; action: string; owner?: string; withinHours?: number }[];
  contacts: { name: string; phone?: string; email?: string }[];
  workarounds?: string;
}
export type PlanKind = 'bcp' | 'drp' | 'crisis' | 'pandemic';
export interface PlanRow {
  id: string;
  planNo: string;
  version: number;
  kind: PlanKind;
  title: string;
  status: 'draft' | 'in_review' | 'approved' | 'rejected' | 'superseded';
  ownerId: string;
  approvedAt: string | null;
  nextReviewOn: string | null;
}
export interface Plan extends PlanRow {
  processIds: string[];
  content: PlanContent;
  orgUnitId: string;
  approvedBy: string | null;
  createdBy: string;
  createdAt: string;
}
export type ExerciseKind = 'tabletop' | 'walkthrough' | 'simulation' | 'dr_failover' | 'full_interruption';
export interface ExerciseRow {
  id: string;
  exerciseNo: string;
  kind: ExerciseKind;
  scheduledFor: string;
  status: 'planned' | 'completed' | 'cancelled';
  outcome: 'passed' | 'passed_with_gaps' | 'failed' | null;
  planNo: string;
  planTitle: string;
}
export interface Exercise {
  id: string;
  exerciseNo: string;
  kind: ExerciseKind;
  planId: string;
  scheduledFor: string;
  status: 'planned' | 'completed' | 'cancelled';
  conductedOn: string | null;
  participants: number | null;
  results: { processId: string; achievedRtoHours: number; achievedRpoHours?: number; targetRtoHours: number | null; targetRpoHours: number | null; rtoMet: boolean | null; rpoMet: boolean | null }[] | null;
  outcome: 'passed' | 'passed_with_gaps' | 'failed' | null;
  lessons: string | null;
  leadId: string;
  version: number;
  issues: { id: string; issueNo: string; title: string; severity: string; status: string }[];
}
export interface BcmMetrics {
  processes: number;
  withoutBia: number;
  keyProcesses: number;
  keyWithPlan: number;
  keyExercised12m: number;
  keyMetRtoLastExercise: number;
  keyMissedRtoLastExercise: number;
  keyBiaOlderThan12m: number;
  plansOverdueReview: number;
  exercisesOverdue: number;
  openExerciseIssues: number;
  pctKeyWithPlan: number | null;
  pctKeyExercised12m: number | null;
  pctKeyMetRtoLastExercise: number | null;
}
export interface ResilienceRow {
  processNo: string;
  name: string;
  criticality: Tier | null;
  rtoHours: number | null;
  rpoHours: number | null;
  mtpdHours: number | null;
  approvedPlans: string | null;
  lastExercisedOn: string | null;
  lastOutcome: string | null;
}

// ---------- F6: cyber ----------
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingStatus = 'open' | 'fixed' | 'risk_accepted' | 'false_positive';
export interface Asset {
  id: string;
  assetNo: string;
  name: string;
  kind: string;
  environment: 'production' | 'staging' | 'development' | 'dr';
  criticality: Tier;
  dataClass: 'public' | 'internal' | 'confidential' | 'personal' | 'sensitive_personal';
  internetFacing: boolean;
  orgUnitId: string;
  ownerId: string | null;
  source: string;
  externalId: string | null;
  status: 'active' | 'retired';
  lastSeenAt: string | null;
  version: number;
  openFindings?: number;
}
export interface Finding {
  id: string;
  findingNo: string;
  kind: 'vulnerability' | 'misconfiguration' | 'siem_alert';
  source: string;
  assetId: string | null;
  title: string;
  detail: string | null;
  cve: string | null;
  cvss: number | null;
  severity: FindingSeverity;
  knownExploited: boolean;
  status: FindingStatus;
  firstSeenAt: string;
  lastSeenAt: string;
  dueAt: string | null;
  closedAt: string | null;
  decisionNote: string | null;
  decidedBy: string | null;
  acceptedUntil: string | null;
  acceptedRiskId: string | null;
  issueId: string | null;
  version: number;
  assetNo?: string | null;
  assetName?: string | null;
}
export interface AssetDetail extends Omit<Asset, 'openFindings'> {
  links: { objectType: 'RISK' | 'CONTROL'; objectId: string; ref: string; title: string }[];
  openFindings: Finding[];
  processes: { id: string; processNo: string; name: string; criticality: Tier | null }[];
}
export interface CyberSummary {
  bySeverity: { severity: FindingSeverity; open: number; overdue: number; knownExploited: number; fixed90d: number; medianDaysToFix: number | null; fixedWithinSlaPct: number | null }[];
  exposure: { internetFacingAssetsWithCriticalOrHigh: number; criticalAssetsWithOpenFindings: number; findingsWithoutAsset: number; openSiemAlerts: number };
  inventory: { assets: number; withoutOwner: number; notSeen30d: number; keyAssetsWithoutRisk: number };
  riskAccepted: { open: number; expiringIn30Days: number };
  sla: Record<'critical' | 'high' | 'medium' | 'low', number>;
  asOf: string;
}
export interface ExposureRow {
  riskId: string;
  riskNo: string;
  title: string;
  assets: number;
  openFindings: number;
  openCritical: number;
  openHigh: number;
  overdue: number;
  knownExploited: number;
  accepted: number;
}

// ---------- Internal audit and policy (F7) ----------

export type EntityKind = 'process' | 'business_unit' | 'application' | 'vendor' | 'regulation' | 'project' | 'other';
export type Opinion = 'satisfactory' | 'needs_improvement' | 'unsatisfactory';
export interface AuditEntity {
  id: string;
  entityNo: string;
  name: string;
  kind: EntityKind;
  description: string | null;
  orgUnitId: string;
  auditeeId: string;
  inherentRisk: number;
  controlEnvironment: number;
  regulatory: boolean;
  frequencyMonths: number;
  lastAuditedOn: string | null;
  lastOpinion: Opinion | null;
  status: 'active' | 'retired';
  version: number;
  priority: { score: number; due: boolean; basis: { factor: string; points: number }[] };
}
export type AuditLinkType = 'RISK' | 'CONTROL' | 'PROCESS' | 'VENDOR' | 'ASSET';
export interface AuditEntityDetail extends AuditEntity {
  links: { objectType: AuditLinkType; objectId: string; ref: string | null; title: string | null }[];
  engagements: { id: string; engagementNo: string; title: string; status: EngagementStatus; opinion: Opinion | null; issuedAt: string | null }[];
}
export type PlanStatus = 'draft' | 'in_review' | 'approved' | 'rejected' | 'superseded';
export interface AuditPlanRow {
  id: string;
  periodLabel: string;
  version: number;
  status: PlanStatus;
  capacityDays: number;
  approvedAt: string | null;
}
export interface AuditPlanItem {
  entityId: string;
  entityNo: string;
  name: string;
  quarter: number;
  plannedDays: number;
  priorityScore: number;
  rationale: string;
  engagementId: string | null;
}
export interface AuditPlan extends AuditPlanRow {
  periodStart: string;
  periodEnd: string;
  notes: string | null;
  createdBy: string;
  approvedBy: string | null;
  createdAt: string;
  items: AuditPlanItem[];
  plannedDays: number;
  overCapacity: boolean;
  /** Only on the answer to creating a plan: entities that were due or high but did not fit. */
  notPlanned?: { entityId: string; score: number; due: boolean }[];
}
export type EngagementStatus = 'planning' | 'fieldwork' | 'reporting' | 'issued' | 'closed' | 'cancelled';
export type EngagementKind = 'assurance' | 'advisory' | 'follow_up' | 'regulatory';
export interface EngagementRow {
  id: string;
  engagementNo: string;
  title: string;
  kind: EngagementKind;
  status: EngagementStatus;
  plannedStart: string;
  plannedEnd: string;
  opinion: Opinion | null;
  leadId: string;
  entityName: string;
}
export type WorkpaperStatus = 'draft' | 'prepared' | 'reviewed';
export type WorkpaperConclusion = 'effective' | 'exception' | 'not_effective' | 'not_tested';
export type AuditRating = 'low' | 'medium' | 'high' | 'critical';
export type AuditFindingStatus = 'draft' | 'awaiting_response' | 'responded' | 'withdrawn';
export type ManagementResponse = 'agree' | 'partially_agree' | 'disagree';
export interface Engagement {
  id: string;
  engagementNo: string;
  title: string;
  kind: EngagementKind;
  entityId: string;
  planId: string | null;
  orgUnitId: string;
  scope: string;
  objectives: string;
  plannedStart: string;
  plannedEnd: string;
  status: EngagementStatus;
  leadId: string;
  reviewerId: string;
  opinion: Opinion | null;
  reportSummary: string | null;
  reportSha256: string | null;
  issuedBy: string | null;
  issuedAt: string | null;
  version: number;
  createdBy: string;
  team: { userId: string; name: string; role: 'lead' | 'reviewer' | 'auditor' | 'specialist' }[];
  workpapers: { id: string; ref: string; title: string; status: WorkpaperStatus; conclusion: WorkpaperConclusion | null; preparerId: string; reviewerId: string | null; version: number; openNotes: number }[];
  findings: { id: string; findingNo: string; title: string; rating: AuditRating; status: AuditFindingStatus; response: ManagementResponse | null; responderId: string; issueId: string | null }[];
  readiness: { ready: boolean; blockers: string[] };
}
export interface Workpaper {
  id: string;
  engagementId: string;
  ref: string;
  title: string;
  procedure: string;
  controlId: string | null;
  sampleSize: number | null;
  exceptions: number | null;
  results: string | null;
  conclusion: WorkpaperConclusion | null;
  status: WorkpaperStatus;
  preparerId: string;
  preparedAt: string | null;
  reviewerId: string | null;
  reviewedAt: string | null;
  version: number;
  reviewNotes: { id: string; note: string; raisedBy: string; raisedAt: string; response: string | null; clearedBy: string | null; clearedAt: string | null }[];
  documents: { id: string; title: string; currentVersion: number }[];
}
export interface AuditFinding {
  id: string;
  findingNo: string;
  engagementId: string;
  title: string;
  rating: AuditRating;
  condition: string;
  criteria: string;
  cause: string | null;
  effect: string;
  recommendation: string;
  workpaperIds: string[];
  responderId: string;
  status: AuditFindingStatus;
  response: ManagementResponse | null;
  responseText: string | null;
  actionPlan: string | null;
  actionOwnerId: string | null;
  targetDate: string | null;
  respondedBy: string | null;
  respondedAt: string | null;
  issueId: string | null;
  createdBy: string;
  version: number;
}
export interface AuditReport {
  engagementNo: string;
  title: string;
  entity: { entityNo: string; name: string };
  opinion: Opinion | null;
  summary: string | null;
  issuedAt: string | null;
  findings: {
    findingNo: string;
    title: string;
    rating: AuditRating;
    condition: string;
    criteria: string;
    cause: string | null;
    effect: string;
    recommendation: string;
    response: ManagementResponse | null;
    responseText: string | null;
    actionPlan: string | null;
    actionOwner: string | null;
    targetDate: string | null;
    issueNo: string | null;
  }[];
  ratings: Record<AuditRating, number>;
}
export interface FindingToAnswer {
  id: string;
  findingNo: string;
  title: string;
  rating: AuditRating;
  status: AuditFindingStatus;
  engagementNo: string;
  engagementTitle: string;
}
export interface AccessGrant {
  id: string;
  userId: string;
  userName: string;
  email: string;
  engagementId: string | null;
  orgUnitId: string;
  reason: string;
  validFrom: string;
  validTo: string;
  grantedBy: string;
  grantedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
  active: boolean;
  requests: number;
}
export interface AccessLog {
  grant: AccessGrant;
  requests: { method: string; path: string; status: number; at: string }[];
}

export type PolicyCategory = 'information_security' | 'risk' | 'compliance' | 'hr' | 'finance' | 'operations' | 'conduct' | 'privacy' | 'other';
export type PolicyStatus = 'draft' | 'active' | 'retired';
export type PolicyVersionStatus = 'draft' | 'in_review' | 'approved' | 'published' | 'superseded' | 'rejected';
export interface PolicyRow {
  id: string;
  policyNo: string;
  title: string;
  category: PolicyCategory;
  ownerId: string;
  status: PolicyStatus;
  nextReviewOn: string | null;
  currentVersion: number | null;
  effectiveFrom: string | null;
  reviewOverdue: boolean;
}
export interface PolicyVersion {
  id: string;
  policyId: string;
  versionNo: number;
  content: string;
  contentSha256: string;
  changeSummary: string;
  changeKind: 'material' | 'minor';
  status: PolicyVersionStatus;
  effectiveFrom: string | null;
  authorId: string;
  approvedBy: string | null;
  approvedAt: string | null;
  publishedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
}
export type PolicyMapType = 'REQUIREMENT' | 'CONTROL' | 'RISK';
export interface PolicyDetail {
  id: string;
  policyNo: string;
  title: string;
  category: PolicyCategory;
  ownerId: string;
  orgUnitId: string;
  reviewMonths: number;
  currentVersionId: string | null;
  nextReviewOn: string | null;
  status: PolicyStatus;
  version: number;
  current: PolicyVersion | null;
  /** Only for people who manage or approve policies in its unit. */
  versions?: Omit<PolicyVersion, 'policyId' | 'content' | 'contentSha256' | 'decisionNote' | 'createdAt'>[];
  mappings?: { objectType: PolicyMapType; objectId: string; note: string | null; label: string | null }[];
  reviews?: { id: string; outcome: 'no_change' | 'revision_started'; note: string; reviewedBy: string; reviewedAt: string; versionId: string }[];
}
export type AttestationStatus = 'pending' | 'attested' | 'declined' | 'overdue' | 'excused';
export interface AttestationCampaignRow {
  id: string;
  campaignNo: string;
  title: string;
  status: 'draft' | 'open' | 'closed';
  dueDate: string;
  launchedAt: string | null;
  closedAt: string | null;
}
export interface AttestationCampaign extends AttestationCampaignRow {
  versionIds: string[];
  audience: { orgUnits: { orgUnitId: string; includeChildren: boolean }[]; roleCodes: string[] };
  createdBy: string;
  stats: { total: number; attested: number; declined: number; pending: number; overdue: number; excused: number; completionPct: number | null };
  byOrgUnit: { orgUnitId: string; name: string; total: number; attested: number }[];
}
export interface CampaignResponse {
  userId: string;
  name: string;
  email: string;
  orgUnit: string;
  status: AttestationStatus;
  comment: string | null;
  answeredAt: string | null;
}
export interface MyAttestation {
  campaignId: string;
  campaignNo: string;
  title: string;
  dueDate: string;
  status: 'pending' | 'overdue';
  policies: { policyNo: string; title: string; versionId: string; versionNo: number; content: string; contentSha256: string }[];
}
export interface PolicyCoverage {
  framework: { id: string; code: string; name: string };
  orgUnitId: string;
  summary: Record<'covered' | 'control_only' | 'gap' | 'not_applicable', number>;
  items: { requirementId: string; ref: string; title: string; applicable: boolean; policyStatus: 'covered' | 'control_only' | 'gap' | 'not_applicable'; policies: { policyId: string; policyNo: string; title: string; via: 'direct' | 'control' }[]; controls: number }[];
}

// ---------- Quantification, risk graph and analytics (F8) ----------

export interface Range3 {
  min: number;
  mostLikely: number;
  max: number;
}
export type Magnitude = ({ distribution: 'lognormal'; p05: number; p95: number } | ({ distribution: 'pert' } & Range3)) & { cap?: number };
export type Percentiles = Record<'p50' | 'p75' | 'p90' | 'p95' | 'p99' | 'p995' | 'p999', number>;
export interface LossSummary {
  iterations: number;
  mean: number;
  stdDev: number;
  probabilityOfAnyLoss: number;
  percentiles: Percentiles;
  tailMean99: number;
  exceedance: { loss: number; probability: number }[];
}
export type ScenarioStatus = 'draft' | 'approved' | 'retired';
export interface ScenarioRow {
  id: string;
  scenarioNo: string;
  riskId: string;
  riskNo: string;
  name: string;
  kind: 'inherent' | 'residual';
  currency: string;
  status: ScenarioStatus;
  updatedAt: string;
  lastMean: number | null;
  lastP99: number | null;
}
export interface QuantScenario {
  id: string;
  scenarioNo: string;
  riskId: string;
  name: string;
  kind: 'inherent' | 'residual';
  currency: string;
  frequency: Range3;
  magnitude: Magnitude;
  rationale: string;
  dataSources: string | null;
  status: ScenarioStatus;
  ownerId: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  risk: { riskNo: string; title: string; orgUnitId: string };
  lastRun: { id: string; iterations: number; seed: string; engineVersion: string; results: { summary: LossSummary; currency: string }; createdAt: string } | null;
}
export interface QuantRunRow {
  id: string;
  iterations: number;
  seed: string;
  engineVersion: string;
  inputsSha256: string;
  durationMs: number;
  percentiles: Percentiles;
  mean: number;
  createdBy: string;
  createdAt: string;
}
export interface Correlation {
  a: string;
  b: string;
  rho: number;
  rationale: string;
}
export interface PortfolioRow {
  id: string;
  name: string;
  currency: string;
  scenarios: number;
  createdAt: string;
}
export interface PortfolioResults {
  currency: string;
  summary: LossSummary;
  standalone: { scenarioId: string; scenarioNo: string; name: string; mean: number; p99: number; p995: number }[];
  diversification: { p99: number; p995: number; p99Pct: number };
  assumptions: { dependence: string; correlations: Correlation[]; unlistedPairs: string };
}
export interface Portfolio {
  id: string;
  name: string;
  currency: string;
  scenarioIds: string[];
  correlations: Correlation[];
  createdBy: string;
  createdAt: string;
  version: number;
  lastRun: { id: string; iterations: number; seed: string; results: PortfolioResults; createdAt: string } | null;
}
export interface Backtest {
  scenarioId: string;
  currency: string;
  confidence: number;
  threshold: number;
  years: { year: number; net: number; events: number; percentile: number; exceeds: boolean }[];
  exceedances: number;
  expectedExceedances: number;
  kupiec: { lr: number; reject: boolean };
  observedEventsPerYear: number;
  frequencyRange: Range3;
  frequencyCheck: 'below_range' | 'within_range' | 'above_range';
  verdict: 'consistent' | 'underestimates' | 'overestimates';
  caveat: string | null;
}
export interface ModelCard {
  engineVersion: string;
  purpose: string;
  method: string[];
  assumptions: string[];
  limitations: string[];
  reproducibility: string;
  validation: string;
}

export type RelationKind = 'causes' | 'amplifies' | 'correlates';
export type Strength = 'weak' | 'moderate' | 'strong';
export interface RiskGraph {
  centre: string | null;
  nodes: { id: string; riskNo: string; title: string; status: string; orgUnitId: string; residualBand: string | null; residualScore: number | null; influence: number }[];
  edges: { fromRiskId: string; toRiskId: string; kind: RelationKind; strength: Strength; note: string | null; directed: boolean }[];
  hiddenNodes: number;
}
export interface BowtieBarrier {
  controlId: string;
  controlNo: string;
  title: string;
  type: string;
  designRating: string | null;
  lastResult: string | null;
}
export interface BowtieItem {
  id: string;
  side: 'cause' | 'consequence';
  title: string;
  description: string | null;
  sortOrder: number;
  barriers: BowtieBarrier[];
  gap: 'no_barrier' | 'all_barriers_failing' | null;
}
export interface Bowtie {
  risk: { id: string; riskNo: string; title: string };
  causes: BowtieItem[];
  consequences: BowtieItem[];
  upstreamRisks: { id: string; riskNo: string; title: string; kind: RelationKind; strength: Strength }[];
  downstreamRisks: { id: string; riskNo: string; title: string; kind: RelationKind; strength: Strength }[];
  unplacedControls: { controlId: string; controlNo: string; title: string; type: string }[];
  indicators: { id: string; code: string; name: string; kind: string; latestStatus: string | null }[];
  gaps: { itemId: string; side: 'cause' | 'consequence'; title: string; gap: 'no_barrier' | 'all_barriers_failing' }[];
}
export interface ConcentrationGroup<T> {
  total: number;
  hhi: number;
  items: (T & { id: string; ref: string; title: string; risks: number; share: number })[];
}
export interface Concentration {
  controls: ConcentrationGroup<{ keyControl: boolean; highRisks: number; lastResult: string | null; singlePointOfFailure: boolean }>;
  vendors: ConcentrationGroup<{ tier: string; criticalProcesses: number }>;
  assets: ConcentrationGroup<{ criticalProcesses: number; openFindings: number }>;
}

export type FieldType = 'text' | 'number' | 'boolean' | 'date' | 'timestamp';
export interface DatasetField {
  name: string;
  type: FieldType;
  label: string;
  derived?: boolean;
}
export interface DatasetInfo {
  key: string;
  label: string;
  available: boolean;
  fields: DatasetField[];
}
export type FilterOp = 'eq' | 'ne' | 'in' | 'not_in' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'is_null' | 'not_null' | 'within_days' | 'older_than_days';
export interface QueryFilter {
  field: string;
  op: FilterOp;
  value?: string | number | boolean | (string | number | boolean)[];
}
export type MeasureFn = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'count_distinct';
export interface QueryDef {
  dataset: string;
  columns: string[];
  filters: QueryFilter[];
  groupBy: string[];
  measures: { fn: MeasureFn; field?: string; as?: string }[];
  orderBy: { field: string; dir: 'asc' | 'desc' }[];
  limit: number;
}
export interface QueryResult {
  dataset: string;
  rows: Record<string, unknown>[];
  truncated: boolean;
  ms: number;
  asOf: { dataset: string; rows: number; lastRefreshed: string } | null;
}
export interface SavedReportRow {
  id: string;
  name: string;
  description: string | null;
  dataset: string;
  ownerId: string;
  shared: boolean;
  updatedAt: string;
}
export interface SavedReport extends SavedReportRow {
  definition: QueryDef;
  version: number;
  createdAt: string;
}
export interface AnalyticsStatus {
  cursor: string;
  head: string;
  lag: number;
  lastFullRefresh: string | null;
  datasets: { dataset: string; rows: number; lastRefreshed: string }[];
  snapshots: { period: string; rows: number }[];
}
export interface Trend {
  dataset: string;
  measure: { fn: 'count' | 'sum' | 'avg'; field?: string };
  groupBy: string | null;
  periods: string[];
  series: { key: string; points: { period: string; value: number; change: number | null; changePct: number | null }[] }[];
}

// ---------- AI assistance, regulatory change, emerging risk, AI governance (F9) ----------

export type AiTask = 'risk_category' | 'control_requirements' | 'duplicate_risks' | 'evidence_extraction' | 'narrative' | 'reg_summary' | 'reg_impact' | 'signal_tags';
export interface AiSettings {
  platform: { provider: string | null; region: string; models: { standard: string; fast: string } | null; allowedRegions: string[] };
  enabled: boolean;
  monthlyTokenLimit: number;
  disabledTasks: AiTask[];
  tokensUsedThisMonth: number;
}
export type SuggestionStatus = 'pending' | 'accepted' | 'rejected' | 'expired' | 'superseded';
export type SuggestionTarget = 'RISK' | 'CONTROL' | 'DOCUMENT' | 'REG_CHANGE' | 'SIGNAL' | 'REPORT' | 'ENGAGEMENT';
export interface Suggestion {
  id: string;
  kind: AiTask;
  targetType: SuggestionTarget;
  targetId: string | null;
  payload: Record<string, any>;
  rationale: string | null;
  confidence: number | null;
  status: SuggestionStatus;
  requestedBy: string;
  decidedBy: string | null;
  createdAt: string;
  citations?: { documentId?: string; version?: number; start: number; end: number; quote: string }[];
  callId?: string;
  decidedAt?: string | null;
  decisionNote?: string | null;
  applied?: Record<string, unknown> | null;
}
export interface AiCall {
  id: string;
  task: string;
  purposeType: string | null;
  purposeId: string | null;
  provider: string;
  model: string;
  region: string;
  redactions: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  status: 'ok' | 'error' | 'refused' | 'invalid_output';
  error: string | null;
  userId: string | null;
  createdAt: string;
  promptRedacted?: string;
  response?: string | null;
}
export interface AiEvaluation {
  id: string;
  provider: string;
  model: string;
  metrics: { byTask: Record<string, { cases: number; passed: number; accuracy: number }>; accuracy: number; thresholds: { accuracy: number; groundingViolations: number }; p50LatencyMs: number; groundingViolations: number };
  passed: boolean;
  createdBy: string;
  createdAt: string;
}
export interface AiMonitoring {
  acceptance: { kind: string; recentAcceptance: number | null; baselineAcceptance: number | null; dropPoints: number | null; recentDecided: number }[];
  calls: { calls7d: number; invalid7d: number; errors7d: number; p95Latency7d: number; p95LatencyPrior: number; tokensThisMonth: number };
  lastEvaluation: { passed: boolean; metrics: AiEvaluation['metrics']; createdAt: string } | null;
  alerts: { kind: string; message: string; [k: string]: unknown }[];
}
export interface DocumentFact {
  id: string;
  version: number;
  name: string;
  value: string;
  quote: string;
  charStart: number;
  charEnd: number;
  suggestionId: string;
  acceptedBy: string;
  acceptedAt: string;
}

export interface RegFeed {
  id: string;
  regulator: string;
  name: string;
  kind: 'rss' | 'html_links' | 'manual';
  url: string | null;
  linkPattern: string | null;
  enabled: boolean;
  note: string | null;
  lastPolledAt: string | null;
  lastStatus: string | null;
}
export type RegChangeStatus = 'new' | 'in_review' | 'impact' | 'no_impact' | 'closed';
export interface RegChangeRow {
  id: string;
  changeNo: string;
  regulator: string;
  title: string;
  url: string | null;
  publishedAt: string | null;
  status: RegChangeStatus;
  reviewerId: string | null;
  createdAt: string;
}
export interface RegChange extends RegChangeRow {
  feedId: string;
  excerpt: string | null;
  summary: string | null;
  decisionNote: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  version: number;
  impacts: { requirementId: string; ref: string; title: string; framework: string; note: string | null; addedBy: string; addedAt: string }[];
  issues: { id: string; issueNo: string; title: string; status: string; ownerId: string; controlId: string }[];
  suggestions: { id: string; kind: AiTask; status: SuggestionStatus; createdAt: string }[];
}

export type Horizon = '0-1y' | '1-3y' | '3-5y' | '5y+';
export interface EmergingRiskRow {
  id: string;
  erNo: string;
  title: string;
  description: string;
  categoryId: string | null;
  horizon: Horizon;
  velocity: 'slow' | 'medium' | 'fast';
  potentialImpact: number;
  status: 'watch' | 'assess' | 'promoted' | 'dismissed';
  ownerId: string;
  reviewOn: string;
  promotedRiskId: string | null;
  dismissedReason: string | null;
  createdBy: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  signals: number;
  trend: 'rising' | 'stable' | 'falling';
}
export interface EmergingRisk extends Omit<EmergingRiskRow, 'signals' | 'trend'> {
  trend: { direction: 'rising' | 'stable' | 'falling'; lastThreeMonths: number; previousThreeMonths: number; months: { month: string; n: number; rising: number; falling: number }[] };
  signals: { id: string; source: string; title: string; url: string | null; publishedAt: string; trend: string | null; taggedBy: 'ai' | 'person' | null }[];
}
export interface Signal {
  id: string;
  source: string;
  title: string;
  url: string | null;
  publishedAt: string;
  categoryId: string | null;
  emergingRiskId: string | null;
  trend: 'rising' | 'stable' | 'falling' | null;
  taggedBy: 'ai' | 'person' | null;
}

export type AiTier = 'high' | 'medium' | 'low';
export interface AiSystemRow {
  id: string;
  systemNo: string;
  name: string;
  purpose: string;
  ownerId: string;
  orgUnitId: string;
  vendorId: string | null;
  provider: string | null;
  model: string | null;
  deployment: 'built_in_house' | 'vendor_product' | 'embedded_in_vendor_service' | 'api_model';
  lifecycle: 'idea' | 'development' | 'pilot' | 'production' | 'retired';
  dataCategories: string[];
  personalData: boolean;
  automatedDecisions: boolean;
  affects: string[];
  riskTier: AiTier;
  tierBasis: string[];
  tierOverride: AiTier | null;
  tierOverrideReason: string | null;
  effectiveTier: AiTier;
  managedByPlatform: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  latestAssessment?: string | null;
}
export interface AiScores {
  overall: number;
  iso42001: Record<string, number | null>;
  functions: Record<string, { score: number; gaps: string[] }>;
}
export interface AiSystem extends AiSystemRow {
  assessments: { id: string; version: number; status: 'draft' | 'submitted' | 'approved' | 'returned'; scores: AiScores | null; assessorId: string; approverId: string | null; approvedAt: string | null; createdAt: string }[];
  risks: { id: string; riskNo: string; title: string }[];
  needsAssessment: boolean;
}
export interface AssessmentItem {
  id: string;
  fn: 'GOVERN' | 'MAP' | 'MEASURE' | 'MANAGE';
  iso: string;
  text: string;
}
export type AnswerStatus = 'implemented' | 'partial' | 'not_implemented' | 'not_applicable';
export interface AiAssessment {
  id: string;
  systemId: string;
  version: number;
  status: 'draft' | 'submitted' | 'approved' | 'returned';
  answers: Record<string, { status: AnswerStatus; evidence?: string }>;
  scores: AiScores | null;
  live: AiScores;
  assessorId: string;
  approverId: string | null;
  approvedAt: string | null;
  note: string | null;
  createdAt: string;
  rowVersion: number;
  items: AssessmentItem[];
}

// F10a: projects and programs (PRJ), ESG (ESG), customer keys and sandbox promotions (ENT).
export type ProjectPhase = 'initiation' | 'planning' | 'execution' | 'closure';
export type ProjectStatus = 'active' | 'on_hold' | 'closed';
export interface ProgramRow { id: string; programNo: string; name: string; orgUnitId: string; managerId: string; status: 'active' | 'closed' }
export interface ProjectRow {
  id: string;
  projectNo: string;
  programId: string | null;
  name: string;
  description: string | null;
  orgUnitId: string;
  managerId: string;
  sponsorId: string | null;
  phase: ProjectPhase;
  status: ProjectStatus;
  startDate: string | null;
  endDate: string | null;
  budget: number | null;
  currency: string;
  escalationScore: number | null;
  closedNote: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  openRisks?: number;
  maxScore?: number | null;
}
export interface Program extends ProgramRow { description: string | null; version: number; createdAt: string; updatedAt: string; projects: ProjectRow[] }
export interface ProjectRisk {
  id: string;
  riskNo: string;
  projectId: string;
  title: string;
  description: string | null;
  cause: string | null;
  consequence: string | null;
  categoryId: string | null;
  ownerId: string;
  likelihood: number;
  impact: number;
  score: number;
  proximityDate: string | null;
  response: 'avoid' | 'reduce' | 'transfer' | 'accept' | null;
  responsePlan: string | null;
  status: 'open' | 'closed';
  closedNote: string | null;
  enterpriseRiskId: string | null;
  escalationSuppressedBelow: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  projectNo?: string;
  projectName?: string;
}
export interface Project extends ProjectRow { members: { userId: string; name: string }[]; risks: ProjectRisk[]; escalationThreshold: number }
export interface ProjectRiskDetail extends ProjectRisk {
  project: { id: string; projectNo: string; name: string };
  escalations: { id: string; escalationNo: string; triggerKind: 'threshold' | 'manual'; status: EscalationStatus; decision: EscalationDecision | null; enterpriseRiskId: string | null; createdAt: string; scoreAtEscalation: number }[];
  /** Returned by updates: the escalation this change opened, if any. */
  escalatedNow?: string | null;
}
export type EscalationStatus = 'pending' | 'accepted' | 'rejected' | 'withdrawn';
export type EscalationDecision = 'link' | 'create' | 'reject';
export interface EscalationRow { id: string; escalationNo: string; triggerKind: 'threshold' | 'manual'; reason: string | null; orgUnitId: string; status: EscalationStatus; decision: EscalationDecision | null; enterpriseRiskId: string | null; createdAt: string; risks: number }
export interface Escalation extends Omit<EscalationRow, 'risks'> {
  requestedBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  comment: string | null;
  items: { projectRiskId: string; scoreAtEscalation: number; riskNo: string; title: string; score: number; categoryId: string | null; status: string; projectId: string; projectNo: string; projectName: string }[];
}
export interface ProgramRiskSummary {
  threshold: { score: number; projects: number };
  categories: { categoryId: string | null; category: string | null; projects: number; risks: number; maxScore: number; riskIds: string[]; systemic: boolean }[];
}

export type EsgPillar = 'E' | 'S' | 'G';
export interface EsgMetric {
  id: string;
  code: string;
  name: string;
  pillar: EsgPillar;
  topic: string;
  unit: string;
  kind: 'input' | 'derived';
  aggregation: string | null;
  formula: { num: string[]; den?: string[]; scale?: number } | null;
  decimals: number;
  higherIsBetter: boolean | null;
  brsrAttribute: number | null;
  brsrRef: string | null;
  ghgScope: number | null;
  description: string | null;
  source: 'seed' | 'custom' | string;
  active: boolean;
}
export interface EsgPeriod { id: string; code: string; startsOn: string; endsOn: string; dueOn: string; status: 'open' | 'locked'; lockedAt?: string | null }
export type EsgValueStatus = 'requested' | 'submitted' | 'approved' | 'rejected';
export interface EsgValue {
  id: string;
  periodId: string;
  metricId: string;
  orgUnitId: string;
  ownerId: string;
  value: string | null;
  method: string | null;
  evidenceIds: string[];
  comment: string | null;
  status: EsgValueStatus;
  submittedBy: string | null;
  submittedAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  restatements: number;
  version: number;
  metricCode?: string;
  metricName?: string;
  unit?: string;
  orgUnit?: string;
  period?: string;
  dueOn?: string;
}
export interface EsgValueDetail extends EsgValue {
  periodStatus?: 'open' | 'locked';
  history: { event: 'submitted' | 'approved' | 'rejected' | 'restated' | string; value: string | null; evidenceIds: string[]; actorId: string; comment: string | null; at: string }[];
}
export interface EsgSummaryMetric {
  code: string;
  name: string;
  pillar: EsgPillar;
  topic: string;
  unit: string;
  kind: 'input' | 'derived';
  value: number | null;
  previous: number | null;
  changePct: number | null;
  target: number | null;
  onTrack: boolean | null;
  brsrAttribute: number | null;
  brsrRef: string | null;
  coverage: { approved: number; requested: number; evidenced?: number } | null;
}
export interface EsgSummary { period: EsgPeriod; priorPeriod: string | null; orgUnitId: string; metrics: EsgSummaryMetric[] }
export interface BrsrCore {
  period: EsgPeriod;
  priorPeriod: string | null;
  attributes: { attribute: number; name: string; metrics: EsgSummaryMetric[]; readyForAssurance: boolean; missing: string[]; withoutEvidence: string[] }[];
  note: string;
}
export type ClimateType = 'physical_acute' | 'physical_chronic' | 'transition_policy' | 'transition_technology' | 'transition_market' | 'transition_reputation';
export interface ClimateReport {
  matrix: { climateType: ClimateType; timeHorizon: 'short' | 'medium' | 'long'; risks: number; maxResidual: number | null; impact: number | null }[];
  risks: { id: string; riskNo: string; title: string; climateType: ClimateType; timeHorizon: 'short' | 'medium' | 'long'; scenario: string | null; financialImpact: number | null; currency: string; residualScore: number | null }[];
}

export type TenantKeyStatus = 'registered' | 'verified' | 'active' | 'retired' | 'unavailable' | 'released';
export interface TenantKey {
  id: string;
  keyArn: string;
  managedBy: string;
  status: TenantKeyStatus;
  registeredBy: string;
  verifiedAt: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  retiredAt: string | null;
  lastCheckAt: string | null;
  lastError: string | null;
  rekeyed: number;
  rekeyDoneAt: string | null;
  createdAt: string;
}
export interface TenantKeys { current: string | null; keys: TenantKey[]; policy: { principal: string; statements: unknown[]; requirements: string[] } }
export type PromotionStatus = 'pending' | 'applied' | 'rejected' | 'withdrawn' | 'expired';
export interface PromotionChange { key: string; part: string; action: 'create' | 'update' | 'unchanged' | 'skipped' }
export interface PromotionPreview { changes: PromotionChange[]; summary: { create?: number; update?: number; unchanged?: number; skipped?: number } }
export interface Promotion {
  id: string;
  promotionNo: string;
  sourceTenantId: string;
  sourceCode: string;
  requestedBySubject: string;
  requestedByName: string;
  note: string;
  parts: string[];
  bundleHash: string;
  preview: PromotionPreview;
  status: PromotionStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
  result: unknown;
  expiresAt: string;
  createdAt: string;
  current?: PromotionPreview;
  changedSinceRequest?: boolean;
}
