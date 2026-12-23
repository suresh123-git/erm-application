import { describe, expect, it } from 'vitest';
import { buildPermissions } from './permissions';

const units = [
  { id: 'root', parentId: null, code: 'BANK', name: 'Bank', type: 'entity', path: '/root/' },
  { id: 'fin', parentId: 'root', code: 'FIN', name: 'Finance', type: 'dept', path: '/root/fin/' },
  { id: 'pay', parentId: 'fin', code: 'PAY', name: 'Payments', type: 'team', path: '/root/fin/pay/' },
  { id: 'it', parentId: 'root', code: 'IT', name: 'IT', type: 'dept', path: '/root/it/' },
];

describe('permission-aware rendering', () => {
  it('tenant-wide grants cover every unit', () => {
    const p = buildPermissions([{ object: 'RISK', activity: 'CHANGE', scopeOrgId: 'root', includeChildren: true, tenantWide: true }], units);
    expect(p.can('RISK', 'CHANGE')).toBe(true);
    expect(p.canAt('RISK', 'CHANGE', 'pay')).toBe(true);
    expect(p.can('RISK', 'RETIRE')).toBe(false);
  });

  it('a scope with children covers descendants only', () => {
    const p = buildPermissions([{ object: 'RISK', activity: 'CHANGE', scopeOrgId: 'fin', includeChildren: true, tenantWide: false }], units);
    expect(p.canAt('RISK', 'CHANGE', 'fin')).toBe(true);
    expect(p.canAt('RISK', 'CHANGE', 'pay')).toBe(true);
    expect(p.canAt('RISK', 'CHANGE', 'it')).toBe(false);
    expect(p.canAt('RISK', 'CHANGE', 'root')).toBe(false);
  });

  it('a scope without children covers that unit alone', () => {
    const p = buildPermissions([{ object: 'RISK', activity: 'CHANGE', scopeOrgId: 'fin', includeChildren: false, tenantWide: false }], units);
    expect(p.canAt('RISK', 'CHANGE', 'fin')).toBe(true);
    expect(p.canAt('RISK', 'CHANGE', 'pay')).toBe(false);
  });

  it('without the org tree, only exact matches pass (never over-grants)', () => {
    const p = buildPermissions([{ object: 'RISK', activity: 'CHANGE', scopeOrgId: 'fin', includeChildren: true, tenantWide: false }], []);
    expect(p.canAt('RISK', 'CHANGE', 'fin')).toBe(true);
    expect(p.canAt('RISK', 'CHANGE', 'pay')).toBe(false);
  });

  it('a unit whose path merely starts with the same characters is not a child', () => {
    const p = buildPermissions(
      [{ object: 'RISK', activity: 'CHANGE', scopeOrgId: 'a', includeChildren: true, tenantWide: false }],
      [
        { id: 'a', parentId: null, code: 'A', name: 'A', type: 't', path: '/r/a/' },
        { id: 'ab', parentId: null, code: 'AB', name: 'AB', type: 't', path: '/r/ab/' },
      ],
    );
    expect(p.canAt('RISK', 'CHANGE', 'ab')).toBe(false);
  });
});
