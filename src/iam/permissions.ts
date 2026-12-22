/** Permission = object code + activity, like an SAP authorization object with its ACTVT field. */
export const OBJECTS = {
  IAM_USER: ['CREATE', 'CHANGE', 'DISPLAY'],
  IAM_ROLE: ['CREATE', 'CHANGE', 'DISPLAY', 'DELETE'],
  IAM_ASSIGNMENT: ['CREATE', 'DISPLAY', 'DELETE'],
  ORG_UNIT: ['CREATE', 'CHANGE', 'DISPLAY'],
  AUDIT_LOG: ['DISPLAY', 'VERIFY'],
  SECURITY_EVENT: ['DISPLAY'],
  CONFIG: ['CHANGE', 'DISPLAY'],
  WORKFLOW: ['DISPLAY'],
} as const;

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
    ],
  },
  { code: 'EMPLOYEE', name: 'Employee', permissions: [['ORG_UNIT', 'DISPLAY']] },
];
