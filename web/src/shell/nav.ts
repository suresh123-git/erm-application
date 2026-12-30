import type { IconName } from './icons';

/** R1: sidebar groups, in order. Grouping is presentation only: each item keeps its own permission check. */
export const NAV_GROUPS = ['workspace', 'riskMgmt', 'assurance', 'extended', 'settings'] as const;
export type NavGroup = (typeof NAV_GROUPS)[number];

export interface NavItem {
  key: string;
  group: NavGroup;
  to: string;
  icon?: IconName;
  /** Shown when the user holds any of these object/activity pairs. Empty: everyone. */
  anyOf: [string, string][];
  /** Frontend milestone that builds the screen (for the "comes next" placeholder). */
  milestone: string;
}

export const PRIMARY: NavItem[] = [
  { key: 'home', group: 'workspace', to: '/', icon: 'home', anyOf: [], milestone: 'F1' },
  { key: 'myWork', group: 'workspace', to: '/work', icon: 'work', anyOf: [], milestone: 'F2' },
  { key: 'risks', group: 'riskMgmt', to: '/risks', icon: 'risks', anyOf: [['RISK', 'DISPLAY']], milestone: 'F3' },
  { key: 'controls', group: 'riskMgmt', to: '/controls', icon: 'controls', anyOf: [['CONTROL', 'DISPLAY']], milestone: 'F4' },
  { key: 'compliance', group: 'assurance', to: '/compliance', icon: 'compliance', anyOf: [['COMPLIANCE', 'DISPLAY']], milestone: 'F4' },
  { key: 'events', group: 'riskMgmt', to: '/events', icon: 'events', anyOf: [['INCIDENT', 'DISPLAY'], ['INCIDENT', 'CREATE'], ['ISSUE', 'DISPLAY']], milestone: 'F5' },
  { key: 'reports', group: 'assurance', to: '/reports', icon: 'reports', anyOf: [['REPORT', 'DISPLAY'], ['BOARD_PACK', 'DISPLAY']], milestone: 'F5' },
];

export const MORE: NavItem[] = [
  { key: 'vendors', group: 'extended', icon: 'vendors', to: '/vendors', anyOf: [['VENDOR', 'DISPLAY']], milestone: 'F6' },
  { key: 'continuity', group: 'extended', icon: 'continuity', to: '/continuity', anyOf: [['BCM', 'DISPLAY']], milestone: 'F6' },
  { key: 'cyber', group: 'extended', icon: 'cyber', to: '/cyber', anyOf: [['SECURITY_FINDING', 'DISPLAY'], ['ASSET', 'DISPLAY']], milestone: 'F6' },
  { key: 'audit', group: 'assurance', icon: 'audit', to: '/audit', anyOf: [['AUDIT', 'DISPLAY']], milestone: 'F7' },
  { key: 'policies', group: 'assurance', icon: 'policies', to: '/policies', anyOf: [['POLICY', 'DISPLAY']], milestone: 'F7' },
  { key: 'quant', group: 'extended', icon: 'quant', to: '/quantification', anyOf: [['QUANT', 'DISPLAY']], milestone: 'F8' },
  { key: 'regulatory', group: 'extended', icon: 'regulatory', to: '/regulatory', anyOf: [['REG_CHANGE', 'DISPLAY']], milestone: 'F9' },
  { key: 'aiGovernance', group: 'extended', icon: 'aiGovernance', to: '/ai-governance', anyOf: [['AI_SYSTEM', 'DISPLAY']], milestone: 'F9' },
  { key: 'projects', group: 'extended', icon: 'projects', to: '/projects', anyOf: [['PROJECT', 'DISPLAY']], milestone: 'F10' },
  { key: 'esg', group: 'extended', icon: 'esg', to: '/esg', anyOf: [['ESG', 'DISPLAY']], milestone: 'F10' },
  {
    key: 'admin',
    group: 'settings',
    to: '/admin',
    icon: 'admin',
    // Only administrative permissions: many roles can display org units or workflows for their own work.
    anyOf: [['IAM_USER', 'DISPLAY'], ['IAM_ROLE', 'DISPLAY'], ['CONFIG', 'CHANGE'], ['ORG_UNIT', 'CHANGE'], ['TENANT', 'SECURITY'], ['TENANT', 'EXPORT'], ['INTEGRATION', 'DISPLAY'], ['SECURITY_EVENT', 'DISPLAY'], ['AI', 'CONFIGURE'], ['AI', 'LOGS'], ['TENANT_KEY', 'DISPLAY']],
    milestone: 'F2',
  },
];

export const ALL_NAV = [...PRIMARY, ...MORE];

const ORDER = ['home', 'myWork', 'risks', 'controls', 'events', 'compliance', 'audit', 'policies', 'reports', 'vendors', 'continuity', 'cyber', 'quant', 'regulatory', 'aiGovernance', 'projects', 'esg', 'admin'];

/** Items in sidebar order, grouped. */
export function grouped(items: NavItem[]): { group: NavGroup; items: NavItem[] }[] {
  const rank = (k: string) => ORDER.indexOf(k);
  return NAV_GROUPS.map((group) => ({ group, items: items.filter((i) => i.group === group).sort((a, b) => rank(a.key) - rank(b.key)) })).filter((g) => g.items.length > 0);
}

/** The nav item a path belongs to (longest matching prefix), for the breadcrumb. */
export function navFor(path: string): NavItem | undefined {
  return ALL_NAV.filter((i) => (i.to === '/' ? path === '/' : path === i.to || path.startsWith(`${i.to}/`))).sort((a, b) => b.to.length - a.to.length)[0];
}
