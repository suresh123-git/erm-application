import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type {
  ActionPlan,
  AppetiteBreach,
  AppetiteStatement,
  AppetiteStatus,
  Assessment,
  Campaign,
  Category2,
  ControlEffectiveness,
  Indicator,
  IndicatorValue,
  RiskAggregate,
  RiskRow,
  RiskTemplate,
  SavedView,
} from './models';

export const rk = {
  risks: ['risks'] as const,
  risk: (id: string) => ['risks', id] as const,
  aggregate: (id: string) => ['risks', id, 'aggregate'] as const,
  riskAssessments: (id: string) => ['risks', id, 'assessments'] as const,
  effectiveness: (id: string) => ['risks', id, 'control-effectiveness'] as const,
  assessment: (id: string) => ['assessments', id] as const,
  mine: ['assessments', 'mine'] as const,
  campaigns: ['assessment-campaigns'] as const,
  appetite: ['appetite'] as const,
  actions: ['action-plans'] as const,
  indicators: ['indicators'] as const,
  values: (id: string) => ['indicators', id, 'values'] as const,
  views: ['saved-views'] as const,
  templates: ['risk-templates'] as const,
};

export interface RiskFilter {
  q?: string;
  status?: string;
  orgUnitId?: string;
  categoryId?: string;
  ownerId?: string;
  band?: string;
  sort?: 'riskNo' | 'title' | 'residualScore' | 'updatedAt';
  order?: 'asc' | 'desc';
}

/** One page of the register; the screen asks for the next page with the returned cursor. */
export async function fetchRisks(f: RiskFilter, cursor?: string, limit = 50) {
  return data<{ items: RiskRow[]; nextCursor: string | null }>(await api.GET('/v1/risks', { params: query({ ...f, limit, cursor }) }));
}

export const useRisk = (id: string) => useQuery({ queryKey: rk.risk(id), queryFn: async () => data<RiskRow>(await api.GET('/v1/risks/{id}', { params: { path: { id } } })) });
export const useAggregate = (id: string) =>
  useQuery({ queryKey: rk.aggregate(id), queryFn: async () => data<RiskAggregate>(await api.GET('/v1/risks/{id}/aggregate', { params: { path: { id } } })) });
export const useRiskAssessments = (id: string) =>
  useQuery({ queryKey: rk.riskAssessments(id), queryFn: async () => data<Assessment[]>(await api.GET('/v1/risks/{id}/assessments', { params: { path: { id } } })) });
export const useEffectiveness = (id: string) =>
  useQuery({ queryKey: rk.effectiveness(id), queryFn: async () => data<ControlEffectiveness>(await api.GET('/v1/risks/{id}/control-effectiveness', { params: { path: { id } } })) });
export const useAssessment = (id: string) =>
  useQuery({ queryKey: rk.assessment(id), queryFn: async () => data<Assessment>(await api.GET('/v1/assessments/{id}', { params: { path: { id } } })) });
export const useMyAssessments = () => useQuery({ queryKey: rk.mine, queryFn: async () => data<Assessment[]>(await api.GET('/v1/assessments/mine')) });
export const useCampaigns = (enabled = true) => useQuery({ queryKey: rk.campaigns, enabled, queryFn: async () => data<Campaign[]>(await api.GET('/v1/assessment-campaigns')) });
export const useAppetite = () => useQuery({ queryKey: [...rk.appetite, 'list'], queryFn: async () => data<AppetiteStatement[]>(await api.GET('/v1/appetite')) });
export const useAppetiteStatus = () => useQuery({ queryKey: [...rk.appetite, 'status'], queryFn: async () => data<AppetiteStatus[]>(await api.GET('/v1/appetite/status')) });
export const useBreaches = (status: 'open' | 'resolved' = 'open') =>
  useQuery({ queryKey: [...rk.appetite, 'breaches', status], queryFn: async () => data<AppetiteBreach[]>(await api.GET('/v1/appetite/breaches', { params: query({ status }) })) });
export const useActions = (f: { riskId?: string; ownerId?: string } = {}) =>
  useQuery({ queryKey: [...rk.actions, f], queryFn: async () => data<ActionPlan[]>(await api.GET('/v1/action-plans', { params: query(f) })) });
export const useIndicators = (riskId?: string) =>
  useQuery({ queryKey: [...rk.indicators, riskId ?? 'all'], queryFn: async () => data<Indicator[]>(await api.GET('/v1/indicators', { params: query({ riskId }) })) });
export const useIndicatorValues = (id: string, enabled = true) =>
  useQuery({ queryKey: rk.values(id), enabled, staleTime: 60_000, queryFn: async () => data<IndicatorValue[]>(await api.GET('/v1/indicators/{id}/values', { params: { path: { id } } })) });
export const useSavedViews = () => useQuery({ queryKey: rk.views, queryFn: async () => data<SavedView[]>(await api.GET('/v1/saved-views')) });
export const useTemplates = () => useQuery({ queryKey: rk.templates, queryFn: async () => data<RiskTemplate[]>(await api.GET('/v1/risk-templates')) });
export const useDriverCategories = () => useQuery({ queryKey: ['driver-categories'], staleTime: Infinity, queryFn: async () => data<Category2[]>(await api.GET('/v1/driver-categories')) });
export const useImpactCategories = () => useQuery({ queryKey: ['impact-categories'], staleTime: Infinity, queryFn: async () => data<Category2[]>(await api.GET('/v1/impact-categories')) });

export const num = (v: number | string | null | undefined) => (v === null || v === undefined || v === '' ? null : Number(v));

/** A unit followed by its parents, nearest first. */
export function chainOf<T extends { id: string; parentId: string | null }>(rows: T[] | undefined, id: string | null | undefined): T[] {
  const map = new Map((rows ?? []).map((r) => [r.id, r]));
  const out: T[] = [];
  for (let cur = id ? map.get(id) : undefined; cur && out.length < 50; cur = cur.parentId ? map.get(cur.parentId) : undefined) out.push(cur);
  return out;
}

/** "Operational › Business disruption": category names from the top down. */
export const categoryLabel = (rows: { id: string; parentId: string | null; name: string }[] | undefined, id: string | null | undefined) =>
  chainOf(rows, id)
    .reverse()
    .map((c) => c.name)
    .join(' › ');

/**
 * The appetite that applies to a risk, as the API decides it: the nearest unit up the tree with an approved
 * statement, and in that unit the nearest matching category, else the statement for all categories.
 */
export function appetiteFor<S extends { orgUnitId: string; categoryId: string | null }>(
  statements: S[] | undefined,
  units: { id: string; parentId: string | null }[] | undefined,
  categories: { id: string; parentId: string | null }[] | undefined,
  risk: { orgUnitId: string; categoryId: string },
): S | undefined {
  const cats = chainOf(categories, risk.categoryId).map((c) => c.id);
  for (const u of chainOf(units, risk.orgUnitId)) {
    const here = (statements ?? []).filter((s) => s.orgUnitId === u.id);
    for (const c of [...cats, null]) {
      const hit = here.find((s) => s.categoryId === c);
      if (hit) return hit;
    }
  }
  return undefined;
}
