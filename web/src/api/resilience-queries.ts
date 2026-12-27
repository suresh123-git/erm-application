import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type {
  Asset,
  AssetDetail,
  BcmMetrics,
  Bia,
  Contract,
  CyberSummary,
  Exercise,
  ExerciseRow,
  ExposureRow,
  Finding,
  OutsourcingRow,
  Plan,
  PlanRow,
  PortalUser,
  Process,
  ProcessDetail,
  Questionnaire,
  QuestionnaireRow,
  ResilienceRow,
  VendorAssessment,
  VendorAssessmentRow,
  Vendor,
  VendorDetail,
  VendorSignal,
} from './models';

/** Query keys for the third-party, continuity and cyber screens (F6). */
export const vk = {
  vendors: ['vendors'] as const,
  vendor: (id: string) => ['vendors', id] as const,
  signals: (id: string) => ['vendors', id, 'signals'] as const,
  portalUsers: (id: string) => ['vendors', id, 'portal-users'] as const,
  contract: (id: string) => ['contracts', id] as const,
  assessments: ['vendor-assessments'] as const,
  assessment: (id: string) => ['vendor-assessments', id] as const,
  questionnaires: ['questionnaires'] as const,
  questionnaire: (id: string) => ['questionnaires', id] as const,
  register: ['outsourcing-register'] as const,
  processes: ['processes'] as const,
  process: (id: string) => ['processes', id] as const,
  bias: (processId: string) => ['processes', processId, 'bias'] as const,
  bia: (id: string) => ['bias', id] as const,
  plans: ['continuity-plans'] as const,
  plan: (id: string) => ['continuity-plans', id] as const,
  exercises: ['bcm-exercises'] as const,
  exercise: (id: string) => ['bcm-exercises', id] as const,
  bcmMetrics: ['bcm', 'metrics'] as const,
  resilience: ['bcm', 'resilience'] as const,
  assets: ['assets'] as const,
  asset: (id: string) => ['assets', id] as const,
  findings: ['security-findings'] as const,
  finding: (id: string) => ['security-findings', id] as const,
  cyber: ['cyber'] as const,
  exposure: ['cyber', 'exposure'] as const,
};

export const useVendors = (f: { tier?: string; status?: string; search?: string } = {}) =>
  useQuery({
    queryKey: [...vk.vendors, 'list', f],
    queryFn: async () => data<Vendor[]>(await api.GET('/v1/vendors', { params: query({ ...f }) })),
  });
export const useVendor = (id: string) =>
  useQuery({
    queryKey: vk.vendor(id),
    enabled: !!id,
    queryFn: async () => data<VendorDetail>(await api.GET('/v1/vendors/{id}', { params: { path: { id } } })),
  });
export const useSignals = (id: string) =>
  useQuery({
    queryKey: vk.signals(id),
    queryFn: async () => data<VendorSignal[]>(await api.GET('/v1/vendors/{id}/signals', { params: { path: { id } } })),
  });
export const usePortalUsers = (id: string, enabled = true) =>
  useQuery({
    queryKey: vk.portalUsers(id),
    enabled,
    queryFn: async () =>
      data<PortalUser[]>(
        await api.GET('/v1/vendors/{id}/portal-users', {
          params: { path: { id } },
        }),
      ),
  });
export const useContract = (id: string) =>
  useQuery({
    queryKey: vk.contract(id),
    enabled: !!id,
    queryFn: async () => data<Contract>(await api.GET('/v1/contracts/{id}', { params: { path: { id } } })),
  });
export const useVendorAssessments = (f: { status?: string; overdue?: 'true' } = {}) =>
  useQuery({
    queryKey: [...vk.assessments, 'list', f],
    queryFn: async () => data<VendorAssessmentRow[]>(await api.GET('/v1/vendor-assessments', { params: query({ ...f }) })),
  });
export const useVendorAssessment = (id: string) =>
  useQuery({
    queryKey: vk.assessment(id),
    enabled: !!id,
    queryFn: async () =>
      data<VendorAssessment>(
        await api.GET('/v1/vendor-assessments/{id}', {
          params: { path: { id } },
        }),
      ),
  });
export const useQuestionnaires = () =>
  useQuery({
    queryKey: vk.questionnaires,
    queryFn: async () => data<QuestionnaireRow[]>(await api.GET('/v1/questionnaires')),
  });
export const useQuestionnaire = (id: string | undefined) =>
  useQuery({
    queryKey: vk.questionnaire(id ?? ''),
    enabled: !!id,
    queryFn: async () =>
      data<Questionnaire>(
        await api.GET('/v1/questionnaires/{id}', {
          params: { path: { id: id! } },
        }),
      ),
  });
export const useOutsourcingRegister = () =>
  useQuery({
    queryKey: vk.register,
    queryFn: async () => data<OutsourcingRow[]>(await api.GET('/v1/vendors/outsourcing-register')),
  });

export const useProcesses = (f: { criticality?: string; status?: string } = {}) =>
  useQuery({
    queryKey: [...vk.processes, 'list', f],
    queryFn: async () => data<Process[]>(await api.GET('/v1/processes', { params: query({ ...f }) })),
  });
export const useProcess = (id: string) =>
  useQuery({
    queryKey: vk.process(id),
    enabled: !!id,
    queryFn: async () => data<ProcessDetail>(await api.GET('/v1/processes/{id}', { params: { path: { id } } })),
  });
export const useBias = (processId: string) =>
  useQuery({
    queryKey: vk.bias(processId),
    queryFn: async () =>
      data<Omit<Bia, 'impacts' | 'rationale' | 'processId'>[]>(
        await api.GET('/v1/processes/{id}/bias', {
          params: { path: { id: processId } },
        }),
      ),
  });
export const useBia = (id: string | undefined) =>
  useQuery({
    queryKey: vk.bia(id ?? ''),
    enabled: !!id,
    queryFn: async () => data<Bia>(await api.GET('/v1/bias/{id}', { params: { path: { id: id! } } })),
  });
export const usePlans = () =>
  useQuery({
    queryKey: vk.plans,
    queryFn: async () => data<PlanRow[]>(await api.GET('/v1/continuity-plans')),
  });
export const usePlan = (id: string) =>
  useQuery({
    queryKey: vk.plan(id),
    enabled: !!id,
    queryFn: async () =>
      data<Plan>(
        await api.GET('/v1/continuity-plans/{id}', {
          params: { path: { id } },
        }),
      ),
  });
export const useExercises = () =>
  useQuery({
    queryKey: vk.exercises,
    queryFn: async () => data<ExerciseRow[]>(await api.GET('/v1/bcm-exercises')),
  });
export const useExercise = (id: string) =>
  useQuery({
    queryKey: vk.exercise(id),
    enabled: !!id,
    queryFn: async () => data<Exercise>(await api.GET('/v1/bcm-exercises/{id}', { params: { path: { id } } })),
  });
export const useBcmMetrics = () =>
  useQuery({
    queryKey: vk.bcmMetrics,
    queryFn: async () => data<BcmMetrics>(await api.GET('/v1/bcm/metrics')),
  });
export const useResilience = () =>
  useQuery({
    queryKey: vk.resilience,
    queryFn: async () => data<ResilienceRow[]>(await api.GET('/v1/processes/resilience-summary')),
  });

export const useAssets = (
  f: {
    kind?: string;
    criticality?: string;
    search?: string;
    status?: string;
  } = {},
  enabled = true,
) =>
  useQuery({
    queryKey: [...vk.assets, 'list', f],
    enabled,
    queryFn: async () => data<Asset[]>(await api.GET('/v1/assets', { params: query({ ...f }) })),
  });
export const useAsset = (id: string) =>
  useQuery({
    queryKey: vk.asset(id),
    enabled: !!id,
    queryFn: async () => data<AssetDetail>(await api.GET('/v1/assets/{id}', { params: { path: { id } } })),
  });
export const useFindings = (
  f: {
    status?: string;
    severity?: string;
    overdue?: 'true';
    assetId?: string;
  } = {},
) =>
  useQuery({
    queryKey: [...vk.findings, 'list', f],
    queryFn: async () => data<Finding[]>(await api.GET('/v1/security-findings', { params: query({ ...f }) })),
  });
export const useFinding = (id: string) =>
  useQuery({
    queryKey: vk.finding(id),
    enabled: !!id,
    queryFn: async () =>
      data<Finding & { assetOrgUnitId: string | null }>(
        await api.GET('/v1/security-findings/{id}', {
          params: { path: { id } },
        }),
      ),
  });
export const useCyberSummary = () =>
  useQuery({
    queryKey: vk.cyber,
    queryFn: async () => data<CyberSummary>(await api.GET('/v1/cyber/summary')),
  });
export const useExposure = (enabled = true) =>
  useQuery({
    queryKey: vk.exposure,
    enabled,
    queryFn: async () => data<ExposureRow[]>(await api.GET('/v1/cyber/exposure-by-risk')),
  });
