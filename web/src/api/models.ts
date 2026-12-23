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
}
