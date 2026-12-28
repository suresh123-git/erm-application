import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type {
  BrsrCore,
  ClimateReport,
  Escalation,
  EscalationRow,
  EsgMetric,
  EsgPeriod,
  EsgSummary,
  EsgValue,
  EsgValueDetail,
  Program,
  ProgramRiskSummary,
  ProgramRow,
  Project,
  ProjectRisk,
  ProjectRiskDetail,
  ProjectRow,
  Promotion,
  TenantKeys,
} from './models';

/** Query keys for projects, ESG, customer keys and sandbox promotions (F10a). */
export const fk = {
  programs: ['programs'] as const,
  program: (id: string) => ['programs', id] as const,
  programSummary: (id: string) => ['programs', id, 'summary'] as const,
  projects: ['projects'] as const,
  project: (id: string) => ['projects', id] as const,
  projectRisks: ['project-risks'] as const,
  projectRisk: (id: string) => ['project-risks', id] as const,
  escalations: ['project-escalations'] as const,
  escalation: (id: string) => ['project-escalations', id] as const,
  metrics: ['esg', 'metrics'] as const,
  periods: ['esg', 'periods'] as const,
  values: ['esg', 'values'] as const,
  value: (id: string) => ['esg', 'values', id] as const,
  myValues: ['esg', 'mine'] as const,
  summary: ['esg', 'summary'] as const,
  brsr: ['esg', 'brsr'] as const,
  climate: ['esg', 'climate'] as const,
  keys: ['encryption-keys'] as const,
  promotions: ['promotions'] as const,
  promotion: (id: string) => ['promotions', id] as const,
};

export const usePrograms = () => useQuery({ queryKey: fk.programs, queryFn: async () => data<ProgramRow[]>(await api.GET('/v1/programs')) });
export const useProgram = (id: string) => useQuery({ queryKey: fk.program(id), enabled: !!id, queryFn: async () => data<Program>(await api.GET('/v1/programs/{id}', { params: { path: { id } } })) });
export const useProgramSummary = (id: string) =>
  useQuery({ queryKey: fk.programSummary(id), enabled: !!id, queryFn: async () => data<ProgramRiskSummary>(await api.GET('/v1/programs/{id}/risk-summary', { params: { path: { id } } })) });
export const useProjects = (f: { programId?: string; status?: string } = {}) =>
  useQuery({ queryKey: [...fk.projects, f], queryFn: async () => data<ProjectRow[]>(await api.GET('/v1/projects', { params: query(f) })) });
export const useProject = (id: string) => useQuery({ queryKey: fk.project(id), enabled: !!id, queryFn: async () => data<Project>(await api.GET('/v1/projects/{id}', { params: { path: { id } } })) });
export const useProjectRisks = (f: { enterpriseRiskId?: string; minScore?: number } = {}, enabled = true) =>
  useQuery({ queryKey: [...fk.projectRisks, f], enabled, queryFn: async () => data<ProjectRisk[]>(await api.GET('/v1/project-risks', { params: query(f) })) });
export const useProjectRisk = (id: string) =>
  useQuery({ queryKey: fk.projectRisk(id), enabled: !!id, queryFn: async () => data<ProjectRiskDetail>(await api.GET('/v1/project-risks/{id}', { params: { path: { id } } })) });
export const useEscalations = (status?: string) =>
  useQuery({ queryKey: [...fk.escalations, status ?? ''], queryFn: async () => data<EscalationRow[]>(await api.GET('/v1/project-escalations', { params: query(status ? { status } : {}) })) });
export const useEscalation = (id: string) =>
  useQuery({ queryKey: fk.escalation(id), enabled: !!id, queryFn: async () => data<Escalation>(await api.GET('/v1/project-escalations/{id}', { params: { path: { id } } })) });

export const useEsgMetrics = (enabled = true) => useQuery({ queryKey: fk.metrics, enabled, staleTime: 60_000, queryFn: async () => data<EsgMetric[]>(await api.GET('/v1/esg/metrics')) });
export const useEsgPeriods = (enabled = true) => useQuery({ queryKey: fk.periods, enabled, queryFn: async () => data<EsgPeriod[]>(await api.GET('/v1/esg/periods')) });
export const useEsgValues = (f: { periodId: string; status?: string; metricCode?: string }) =>
  useQuery({ queryKey: [...fk.values, f], enabled: !!f.periodId, queryFn: async () => data<EsgValue[]>(await api.GET('/v1/esg/values', { params: query(f) })) });
export const useEsgValue = (id: string) =>
  useQuery({ queryKey: fk.value(id), enabled: !!id, queryFn: async () => data<EsgValueDetail>(await api.GET('/v1/esg/values/{id}', { params: { path: { id } } })) });
export const useMyEsgValues = () => useQuery({ queryKey: fk.myValues, queryFn: async () => data<EsgValue[]>(await api.GET('/v1/me/esg-values')) });
export const useEsgSummary = (f: { periodId: string; orgUnitId?: string }) =>
  useQuery({ queryKey: [...fk.summary, f], enabled: !!f.periodId, queryFn: async () => data<EsgSummary>(await api.GET('/v1/esg/reports/summary', { params: query(f) })) });
export const useBrsr = (periodId: string) =>
  useQuery({ queryKey: [...fk.brsr, periodId], enabled: !!periodId, queryFn: async () => data<BrsrCore>(await api.GET('/v1/esg/reports/brsr-core', { params: query({ periodId }) })) });
export const useClimate = () => useQuery({ queryKey: fk.climate, queryFn: async () => data<ClimateReport>(await api.GET('/v1/esg/reports/climate-risks')) });

export const useTenantKeys = () => useQuery({ queryKey: fk.keys, queryFn: async () => data<TenantKeys>(await api.GET('/v1/encryption/keys')) });
export const usePromotions = (status?: string) =>
  useQuery({ queryKey: [...fk.promotions, status ?? ''], queryFn: async () => data<Promotion[]>(await api.GET('/v1/config/promotions', { params: query(status ? { status } : {}) })) });
export const usePromotion = (id: string) =>
  useQuery({ queryKey: fk.promotion(id), enabled: !!id, queryFn: async () => data<Promotion>(await api.GET('/v1/config/promotions/{id}', { params: { path: { id } } })) });
