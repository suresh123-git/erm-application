import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type { CustomFieldDef, EffectivePermission, Heatmap, Inbox, Me, MyWork, OrgUnit, RiskOwnerDashboard, TenantSettings } from './models';
import { ApiProblem } from './problem';

const minutes = (n: number) => n * 60_000;

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: async () => data<Me>(await api.GET('/v1/me')), staleTime: minutes(5) });

export const usePermissionList = () =>
  useQuery({ queryKey: ['me', 'permissions'], queryFn: async () => data<EffectivePermission[]>(await api.GET('/v1/me/permissions')), staleTime: minutes(5) });

export const useTenantSettings = () =>
  useQuery({ queryKey: ['tenant', 'settings'], queryFn: async () => data<TenantSettings>(await api.GET('/v1/tenant/settings')), staleTime: minutes(30) });

/** Org tree for scope checks. Users without ORG_UNIT display get none, and scope falls back to exact matches. */
export const useOrgUnits = (enabled = true) =>
  useQuery({
    queryKey: ['org-units'],
    enabled,
    staleTime: minutes(10),
    queryFn: async () => {
      try {
        return data<OrgUnit[]>(await api.GET('/v1/org-units'));
      } catch (e) {
        if (e instanceof ApiProblem && (e.status === 403 || e.status === 404)) return [];
        throw e;
      }
    },
  });

export const useRiskOwnerDashboard = () =>
  useQuery({ queryKey: ['dashboards', 'risk-owner'], queryFn: async () => data<RiskOwnerDashboard>(await api.GET('/v1/dashboards/risk-owner')) });

export const useInbox = () => useQuery({ queryKey: ['inbox'], queryFn: async () => data<Inbox>(await api.GET('/v1/inbox')) });

export const useMyWork = () => useQuery({ queryKey: ['me', 'work'], queryFn: async () => data<MyWork>(await api.GET('/v1/me/work')) });

export const useHeatmap = (scoreType: 'residual' | 'inherent' = 'residual') =>
  useQuery({
    queryKey: ['heatmap', scoreType],
    queryFn: async () => data<Heatmap>(await api.GET('/v1/reports/heatmap', { params: query({ scoreType }) })),
  });

/**
 * Custom field definitions for one object type, from the form metadata endpoint that any signed-in user may read.
 * Object types without form metadata simply show no custom fields (the server still validates `ext`).
 */
export const useCustomFields = (objectType: string) =>
  useQuery({
    queryKey: ['metadata', objectType],
    staleTime: minutes(10),
    queryFn: async () => {
      try {
        return data<{ customFields: CustomFieldDef[] }>(await api.GET('/v1/metadata/{objectType}', { params: { path: { objectType } } })).customFields;
      } catch (e) {
        if (e instanceof ApiProblem && (e.status === 403 || e.status === 404)) return [];
        throw e;
      }
    },
    select: (all) => all.filter((f) => f.active !== false),
  });

/** R1: owned risks at the last month-end snapshot that records owners; nulls when there is none. */
export const useMyTrend = (enabled: boolean) =>
  useQuery({
    queryKey: ['analytics', 'my-trend'],
    enabled,
    retry: false,
    queryFn: async () => data<{ period: string | null; risksOwned: number | null }>(await api.GET('/v1/analytics/my-trend')),
  });
