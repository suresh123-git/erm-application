/** Permission = object code + activity, like an SAP authorization object with its ACTVT field. */
export const OBJECTS = {
  IAM_USER: ['CREATE', 'CHANGE', 'DISPLAY', 'HANDOVER', 'ERASE', 'PROVISION'],
  IAM_ROLE: ['CREATE', 'CHANGE', 'DISPLAY', 'DELETE'],
  IAM_ASSIGNMENT: ['CREATE', 'DISPLAY', 'DELETE'],
  ORG_UNIT: ['CREATE', 'CHANGE', 'DISPLAY'],
  AUDIT_LOG: ['DISPLAY', 'VERIFY'],
  SECURITY_EVENT: ['DISPLAY'],
  CONFIG: ['CHANGE', 'DISPLAY', 'TRANSPORT'],
  WORKFLOW: ['DISPLAY'],
  RISK: ['CREATE', 'CHANGE', 'DISPLAY', 'RETIRE'],
  RISK_ASSESSMENT: ['CREATE', 'DISPLAY', 'CAMPAIGN'],
  OBJECTIVE: ['CHANGE', 'DISPLAY'],
  APPETITE: ['CHANGE', 'APPROVE', 'DISPLAY'],
  ACTION_PLAN: ['CREATE', 'CHANGE', 'DISPLAY'],
  INDICATOR: ['CHANGE', 'CAPTURE', 'DISPLAY'],
  CONTROL: ['CREATE', 'CHANGE', 'DISPLAY', 'ATTEST'],
  CONTROL_TEST: ['PLAN', 'EXECUTE', 'REVIEW', 'DISPLAY'],
  COMPLIANCE: ['CHANGE', 'DISPLAY', 'TEXT'],
  EVIDENCE: ['UPLOAD', 'DISPLAY', 'REQUEST', 'LEGAL_HOLD'],
  ISSUE: ['CREATE', 'CHANGE', 'DISPLAY', 'VALIDATE'],
  INCIDENT: ['CREATE', 'CHANGE', 'DISPLAY', 'LOSS', 'REGULATORY'],
  REPORT: ['DISPLAY', 'EXPORT', 'DESIGN'],
  BOARD_PACK: ['PREPARE', 'APPROVE', 'DISPLAY'],
  INTEGRATION: ['CHANGE', 'DISPLAY'],
  IMPORT: ['RUN', 'DISPLAY'],
  TENANT: ['EXPORT', 'CHANGE', 'SECURITY'],
  DELEGATION: ['CHANGE'],
  VENDOR: ['CREATE', 'CHANGE', 'DISPLAY', 'ASSESS'],
  BCM: ['CHANGE', 'DISPLAY', 'APPROVE'],
  ASSET: ['CHANGE', 'DISPLAY', 'SYNC'],
  SECURITY_FINDING: ['INGEST', 'CHANGE', 'DISPLAY'],
  AUDIT: ['PLAN', 'EXECUTE', 'REVIEW', 'APPROVE', 'DISPLAY', 'GRANT'],
  POLICY: ['CHANGE', 'APPROVE', 'DISPLAY', 'CAMPAIGN'],
  QUANT: ['CHANGE', 'APPROVE', 'RUN', 'DISPLAY'],
  AI: ['CONFIGURE', 'LOGS'],
  REG_CHANGE: ['CHANGE', 'REVIEW', 'DISPLAY'],
  EMERGING_RISK: ['CHANGE', 'DISPLAY'],
  AI_SYSTEM: ['CHANGE', 'ASSESS', 'APPROVE', 'DISPLAY'],
  TENANT_KEY: ['CHANGE', 'DISPLAY'],
  PROJECT: ['CHANGE', 'ESCALATE', 'DISPLAY'],
  ESG: ['CONFIGURE', 'COLLECT', 'APPROVE', 'DISPLAY'],
  DEVICE: ['MANAGE'],
} as const;

const allOf = (...objects: ObjectCode[]): [ObjectCode, string][] => objects.flatMap((o) => OBJECTS[o].map((a) => [o, a] as [ObjectCode, string]));

export type ObjectCode = keyof typeof OBJECTS;
export type Activity = (typeof OBJECTS)[ObjectCode][number];

/**
 * Where an assignment must apply for a check to pass:
 * - tenant: a tenant-wide assignment (root org unit, children included)
 * - any: an assignment at any org unit (the service then filters by scope)
 */
export type ScopeRequirement = 'tenant' | 'any';

export interface SystemRole {
  code: string;
  name: string;
  permissions: [ObjectCode, string][];
}

const all = (Object.entries(OBJECTS) as [ObjectCode, readonly string[]][]).flatMap(([o, acts]) =>
  acts.map((a) => [o, a] as [ObjectCode, string]),
);

/** Roles every tenant gets at bootstrap. System roles cannot be edited or deleted. */
export const SYSTEM_ROLES: SystemRole[] = [
  { code: 'TENANT_ADMIN', name: 'Tenant administrator', permissions: all },
  {
    code: 'AUDITOR',
    name: 'Auditor (read-only)',
    permissions: [
      ['IAM_USER', 'DISPLAY'],
      ['IAM_ROLE', 'DISPLAY'],
      ['IAM_ASSIGNMENT', 'DISPLAY'],
      ['ORG_UNIT', 'DISPLAY'],
      ['AUDIT_LOG', 'DISPLAY'],
      ['AUDIT_LOG', 'VERIFY'],
      ['SECURITY_EVENT', 'DISPLAY'],
      ['CONFIG', 'DISPLAY'],
      ['WORKFLOW', 'DISPLAY'],
      ['RISK', 'DISPLAY'],
      ['RISK_ASSESSMENT', 'DISPLAY'],
      ['OBJECTIVE', 'DISPLAY'],
      ['APPETITE', 'DISPLAY'],
      ['ACTION_PLAN', 'DISPLAY'],
      ['INDICATOR', 'DISPLAY'],
      ['CONTROL', 'DISPLAY'],
      ['CONTROL_TEST', 'DISPLAY'],
      ['COMPLIANCE', 'DISPLAY'],
      ['EVIDENCE', 'DISPLAY'],
      ['ISSUE', 'DISPLAY'],
      ['INCIDENT', 'DISPLAY'],
      ['REPORT', 'DISPLAY'],
      ['BOARD_PACK', 'DISPLAY'],
      ['INTEGRATION', 'DISPLAY'],
      ['IMPORT', 'DISPLAY'],
      ['VENDOR', 'DISPLAY'],
      ['BCM', 'DISPLAY'],
      ['ASSET', 'DISPLAY'],
      ['SECURITY_FINDING', 'DISPLAY'],
      ['AUDIT', 'DISPLAY'],
      ['POLICY', 'DISPLAY'],
      ['QUANT', 'DISPLAY'],
      ['AI', 'LOGS'],
      ['REG_CHANGE', 'DISPLAY'],
      ['EMERGING_RISK', 'DISPLAY'],
      ['AI_SYSTEM', 'DISPLAY'],
      ['TENANT_KEY', 'DISPLAY'],
      ['PROJECT', 'DISPLAY'],
      ['ESG', 'DISPLAY'],
    ],
  },
  // Anyone can report an incident (seeing only their own) and read published policies.
  { code: 'EMPLOYEE', name: 'Employee', permissions: [['ORG_UNIT', 'DISPLAY'], ['INCIDENT', 'CREATE'], ['POLICY', 'DISPLAY']] },
  {
    // Second line: owns the framework, approves assessments and treatments, runs campaigns.
    code: 'RISK_MANAGER',
    name: 'Risk manager',
    permissions: [
      ...(['RISK', 'RISK_ASSESSMENT', 'OBJECTIVE', 'APPETITE', 'ACTION_PLAN', 'INDICATOR'] as const).flatMap((o) =>
        OBJECTS[o].map((a) => [o, a] as [ObjectCode, string]),
      ),
      ['ORG_UNIT', 'DISPLAY'],
      ['WORKFLOW', 'DISPLAY'],
      ['CONFIG', 'DISPLAY'],
      ['AUDIT_LOG', 'DISPLAY'],
      ['IAM_USER', 'DISPLAY'],
      ['CONTROL', 'CREATE'],
      ['CONTROL', 'CHANGE'],
      ['CONTROL', 'DISPLAY'],
      ['CONTROL_TEST', 'DISPLAY'],
      ['COMPLIANCE', 'DISPLAY'],
      ['EVIDENCE', 'DISPLAY'],
      ['EVIDENCE', 'REQUEST'],
      ...allOf('ISSUE', 'INCIDENT', 'REPORT', 'IMPORT'),
      ['QUANT', 'CHANGE'],
      ['QUANT', 'RUN'],
      ['QUANT', 'DISPLAY'],
      ...allOf('EMERGING_RISK'),
      ['AI_SYSTEM', 'CHANGE'],
      ['AI_SYSTEM', 'ASSESS'],
      ['AI_SYSTEM', 'DISPLAY'],
      ['REG_CHANGE', 'DISPLAY'],
      ...allOf('PROJECT'),
      ['ESG', 'DISPLAY'],
      ['BOARD_PACK', 'PREPARE'],
      ['VENDOR', 'DISPLAY'],
      ['BCM', 'DISPLAY'],
      ['ASSET', 'DISPLAY'],
      ['SECURITY_FINDING', 'DISPLAY'],
    ],
  },
  {
    // First line: owns and assesses risks in their org scope, runs actions, captures indicators.
    code: 'RISK_OWNER',
    name: 'Risk owner',
    permissions: [
      ['RISK', 'CREATE'],
      ['RISK', 'CHANGE'],
      ['RISK', 'DISPLAY'],
      ['RISK_ASSESSMENT', 'CREATE'],
      ['RISK_ASSESSMENT', 'DISPLAY'],
      ['OBJECTIVE', 'DISPLAY'],
      ['APPETITE', 'DISPLAY'],
      ['ACTION_PLAN', 'CREATE'],
      ['ACTION_PLAN', 'CHANGE'],
      ['ACTION_PLAN', 'DISPLAY'],
      ['INDICATOR', 'CAPTURE'],
      ['INDICATOR', 'DISPLAY'],
      ['ORG_UNIT', 'DISPLAY'],
      ['WORKFLOW', 'DISPLAY'],
      ['CONTROL', 'DISPLAY'],
      ['CONTROL', 'ATTEST'],
      ['EVIDENCE', 'UPLOAD'],
      ['EVIDENCE', 'DISPLAY'],
      ['ISSUE', 'DISPLAY'],
      ['INCIDENT', 'CREATE'],
      ['INCIDENT', 'DISPLAY'],
      ['REPORT', 'DISPLAY'],
    ],
  },
  {
    // Runs control tests and collects evidence; cannot sign off their own tests.
    code: 'CONTROL_TESTER',
    name: 'Control tester',
    permissions: [
      ['CONTROL', 'DISPLAY'],
      ['CONTROL_TEST', 'EXECUTE'],
      ['CONTROL_TEST', 'DISPLAY'],
      ['EVIDENCE', 'UPLOAD'],
      ['EVIDENCE', 'DISPLAY'],
      ['EVIDENCE', 'REQUEST'],
      ['ISSUE', 'CREATE'],
      ['ISSUE', 'DISPLAY'],
      ['RISK', 'DISPLAY'],
      ['ORG_UNIT', 'DISPLAY'],
    ],
  },
  {
    // Second line compliance: frameworks, mappings, applicability, test planning and sign-off.
    code: 'COMPLIANCE_OFFICER',
    name: 'Compliance officer',
    permissions: [
      ...allOf('COMPLIANCE', 'CONTROL', 'CONTROL_TEST', 'EVIDENCE', 'ISSUE'),
      ['INCIDENT', 'DISPLAY'],
      ['INCIDENT', 'REGULATORY'],
      ['REPORT', 'DISPLAY'],
      ...allOf('IMPORT'),
      ['RISK', 'DISPLAY'],
      ['ORG_UNIT', 'DISPLAY'],
      ['WORKFLOW', 'DISPLAY'],
      ['AUDIT_LOG', 'DISPLAY'],
      ['POLICY', 'APPROVE'],
      ['POLICY', 'DISPLAY'],
      ['POLICY', 'CAMPAIGN'],
      ...allOf('REG_CHANGE'),
      ['AI_SYSTEM', 'DISPLAY'],
      ['ESG', 'DISPLAY'],
    ],
  },
];

const riskManager = SYSTEM_ROLES.find((r) => r.code === 'RISK_MANAGER')!;
/** Everything the read-only auditor role sees, for the internal audit roles. */
const auditorReads = () => SYSTEM_ROLES.find((r) => r.code === 'AUDITOR')!.permissions.filter(([o]) => o !== 'AUDIT');
SYSTEM_ROLES.push(
  {
    // Chief risk officer: everything a risk manager has, plus board pack approval.
    code: 'CRO',
    name: 'Chief risk officer',
    permissions: [...riskManager.permissions, ['BOARD_PACK', 'APPROVE'], ['BOARD_PACK', 'DISPLAY'], ['QUANT', 'APPROVE'], ['AI_SYSTEM', 'APPROVE']],
  },
  {
    // Third-party risk manager: vendors, assessments, contracts and the outsourcing register.
    code: 'TPRM_MANAGER',
    name: 'Third-party risk manager',
    permissions: [...allOf('VENDOR'), ['RISK', 'DISPLAY'], ['ISSUE', 'CREATE'], ['ISSUE', 'DISPLAY'], ['EVIDENCE', 'UPLOAD'], ['EVIDENCE', 'DISPLAY'], ['EVIDENCE', 'REQUEST'], ['ORG_UNIT', 'DISPLAY'], ['IAM_USER', 'DISPLAY'], ['REPORT', 'DISPLAY'], ['REPORT', 'EXPORT'], ['BCM', 'DISPLAY']],
  },
  {
    // Business continuity manager: processes, BIAs, plans and exercises; approves only others' work.
    code: 'BCM_MANAGER',
    name: 'Business continuity manager',
    permissions: [...allOf('BCM'), ['VENDOR', 'DISPLAY'], ['ASSET', 'DISPLAY'], ['RISK', 'DISPLAY'], ['ISSUE', 'CREATE'], ['ISSUE', 'DISPLAY'], ['EVIDENCE', 'UPLOAD'], ['EVIDENCE', 'DISPLAY'], ['ORG_UNIT', 'DISPLAY'], ['IAM_USER', 'DISPLAY'], ['WORKFLOW', 'DISPLAY']],
  },
  {
    // Security analyst: assets, scanner and SIEM findings and their links to risks and controls.
    code: 'SECURITY_ANALYST',
    name: 'Security analyst',
    permissions: [...allOf('ASSET', 'SECURITY_FINDING'), ['RISK', 'DISPLAY'], ['CONTROL', 'DISPLAY'], ['ISSUE', 'CREATE'], ['ISSUE', 'DISPLAY'], ['INCIDENT', 'CREATE'], ['INCIDENT', 'DISPLAY'], ['ORG_UNIT', 'DISPLAY'], ['IAM_USER', 'DISPLAY']],
  },
  {
    // Head of internal audit: plans, reviews and issues reports, grants auditor access. Read access everywhere, change nowhere else.
    code: 'CHIEF_AUDIT_EXECUTIVE',
    name: 'Chief audit executive',
    permissions: [...allOf('AUDIT'), ...auditorReads(), ['ISSUE', 'CREATE'], ['EVIDENCE', 'UPLOAD'], ['EVIDENCE', 'REQUEST']],
  },
  {
    // Internal auditor: workpapers and draft findings; reviews others' workpapers when named reviewer.
    code: 'INTERNAL_AUDITOR',
    name: 'Internal auditor',
    permissions: [['AUDIT', 'EXECUTE'], ['AUDIT', 'REVIEW'], ['AUDIT', 'DISPLAY'], ...auditorReads(), ['EVIDENCE', 'UPLOAD'], ['EVIDENCE', 'REQUEST']],
  },
  {
    // Policy manager: drafts policies and runs attestation campaigns; approval sits with someone else.
    code: 'POLICY_MANAGER',
    name: 'Policy manager',
    permissions: [['POLICY', 'CHANGE'], ['POLICY', 'DISPLAY'], ['POLICY', 'CAMPAIGN'], ['COMPLIANCE', 'DISPLAY'], ['CONTROL', 'DISPLAY'], ['RISK', 'DISPLAY'], ['ORG_UNIT', 'DISPLAY'], ['IAM_USER', 'DISPLAY'], ['IAM_ROLE', 'DISPLAY']],
  },
  {
    // Project or program manager: projects and their risk registers; escalation decisions sit with the risk team.
    code: 'PROJECT_MANAGER',
    name: 'Project manager',
    permissions: [['PROJECT', 'CHANGE'], ['PROJECT', 'DISPLAY'], ['RISK', 'DISPLAY'], ['ORG_UNIT', 'DISPLAY'], ['IAM_USER', 'DISPLAY']],
  },
  {
    // ESG lead: metrics, periods, targets and data requests; approves values others submit.
    code: 'ESG_MANAGER',
    name: 'ESG manager',
    permissions: [...allOf('ESG'), ['RISK', 'DISPLAY'], ['EVIDENCE', 'DISPLAY'], ['EVIDENCE', 'UPLOAD'], ['ORG_UNIT', 'DISPLAY'], ['IAM_USER', 'DISPLAY'], ['REPORT', 'DISPLAY']],
  },
  // Board members read released board packs and nothing else.
  { code: 'BOARD_MEMBER', name: 'Board member (read-only)', permissions: [['BOARD_PACK', 'DISPLAY']] },
);
