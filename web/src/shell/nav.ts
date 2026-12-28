import type { IconName } from './icons';

export interface NavItem {
  key: string;
  to: string;
  icon?: IconName;
  /** Shown when the user holds any of these object/activity pairs. Empty: everyone. */
  anyOf: [string, string][];
  /** Frontend milestone that builds the screen (for the "comes next" placeholder). */
  milestone: string;
}

export const PRIMARY: NavItem[] = [
  { key: 'home', to: '/', icon: 'home', anyOf: [], milestone: 'F1' },
  { key: 'myWork', to: '/work', icon: 'work', anyOf: [], milestone: 'F2' },
  { key: 'risks', to: '/risks', icon: 'risks', anyOf: [['RISK', 'DISPLAY']], milestone: 'F3' },
  { key: 'controls', to: '/controls', icon: 'controls', anyOf: [['CONTROL', 'DISPLAY']], milestone: 'F4' },
  { key: 'compliance', to: '/compliance', icon: 'compliance', anyOf: [['COMPLIANCE', 'DISPLAY']], milestone: 'F4' },
  { key: 'events', to: '/events', icon: 'events', anyOf: [['INCIDENT', 'DISPLAY'], ['INCIDENT', 'CREATE'], ['ISSUE', 'DISPLAY']], milestone: 'F5' },
  { key: 'reports', to: '/reports', icon: 'reports', anyOf: [['REPORT', 'DISPLAY'], ['BOARD_PACK', 'DISPLAY']], milestone: 'F5' },
];

export const MORE: NavItem[] = [
  { key: 'vendors', to: '/vendors', anyOf: [['VENDOR', 'DISPLAY']], milestone: 'F6' },
  { key: 'continuity', to: '/continuity', anyOf: [['BCM', 'DISPLAY']], milestone: 'F6' },
  { key: 'cyber', to: '/cyber', anyOf: [['SECURITY_FINDING', 'DISPLAY'], ['ASSET', 'DISPLAY']], milestone: 'F6' },
  { key: 'audit', to: '/audit', anyOf: [['AUDIT', 'DISPLAY']], milestone: 'F7' },
  { key: 'policies', to: '/policies', anyOf: [['POLICY', 'DISPLAY']], milestone: 'F7' },
  { key: 'quant', to: '/quantification', anyOf: [['QUANT', 'DISPLAY']], milestone: 'F8' },
  { key: 'regulatory', to: '/regulatory', anyOf: [['REG_CHANGE', 'DISPLAY']], milestone: 'F9' },
  { key: 'aiGovernance', to: '/ai-governance', anyOf: [['AI_SYSTEM', 'DISPLAY']], milestone: 'F9' },
  { key: 'projects', to: '/projects', anyOf: [['PROJECT', 'DISPLAY']], milestone: 'F10' },
  { key: 'esg', to: '/esg', anyOf: [['ESG', 'DISPLAY']], milestone: 'F10' },
  {
    key: 'admin',
    to: '/admin',
    icon: 'admin',
    // Only administrative permissions: many roles can display org units or workflows for their own work.
    anyOf: [['IAM_USER', 'DISPLAY'], ['IAM_ROLE', 'DISPLAY'], ['CONFIG', 'CHANGE'], ['ORG_UNIT', 'CHANGE'], ['TENANT', 'SECURITY'], ['TENANT', 'EXPORT'], ['INTEGRATION', 'DISPLAY'], ['SECURITY_EVENT', 'DISPLAY'], ['AI', 'CONFIGURE'], ['AI', 'LOGS'], ['TENANT_KEY', 'DISPLAY']],
    milestone: 'F2',
  },
];

export const ALL_NAV = [...PRIMARY, ...MORE];
