import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { EffectivePermission, OrgUnit } from '../api/models';
import { useOrgUnits, usePermissionList } from '../api/queries';

/**
 * Permission-aware rendering (UFN-06). The server always decides; the UI only hides what a user can never do
 * and disables what they can't do here, so nobody clicks into a refusal.
 */
export interface Permissions {
  ready: boolean;
  /** The user holds object + activity somewhere. Use for navigation and "create" entry points. */
  can(object: string, activity: string): boolean;
  /** The user holds object + activity with a scope covering this org unit. Use on a record's actions. */
  canAt(object: string, activity: string, orgUnitId: string | null | undefined): boolean;
}

export function buildPermissions(list: EffectivePermission[], units: OrgUnit[]): Omit<Permissions, 'ready'> {
  const path = new Map(units.map((u) => [u.id, u.path]));
  const matching = (o: string, a: string) => list.filter((p) => p.object === o && p.activity === a);
  return {
    can: (o, a) => matching(o, a).length > 0,
    canAt: (o, a, org) =>
      matching(o, a).some((p) => {
        if (p.tenantWide) return true;
        if (!org) return false;
        if (p.scopeOrgId === org) return true;
        if (!p.includeChildren) return false;
        const scope = path.get(p.scopeOrgId);
        const target = path.get(org);
        return !!scope && !!target && target.startsWith(scope);
      }),
  };
}

const Ctx = createContext<Permissions>({ ready: false, can: () => false, canAt: () => false });

export function PermissionProvider({ children }: { children: ReactNode }) {
  const perms = usePermissionList();
  const needsTree = !!perms.data?.some((p) => p.includeChildren && !p.tenantWide);
  const units = useOrgUnits(needsTree);
  const value = useMemo<Permissions>(
    () => ({ ready: perms.isSuccess && (!needsTree || units.isFetched), ...buildPermissions(perms.data ?? [], units.data ?? []) }),
    [perms.isSuccess, perms.data, needsTree, units.isFetched, units.data],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const usePermissions = () => useContext(Ctx);

/** Renders children only when allowed; `fallback` (e.g. a disabled button with a reason) otherwise. */
export function Can({ object, activity, orgUnitId, children, fallback = null }: { object: string; activity: string; orgUnitId?: string | null; children: ReactNode; fallback?: ReactNode }) {
  const p = usePermissions();
  const ok = orgUnitId === undefined ? p.can(object, activity) : p.canAt(object, activity, orgUnitId);
  return <>{ok ? children : fallback}</>;
}
