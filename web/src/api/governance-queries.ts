import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type {
  AccessGrant,
  AccessLog,
  AuditEntity,
  AuditEntityDetail,
  AuditFinding,
  AuditPlan,
  AuditPlanRow,
  AuditReport,
  AttestationCampaign,
  AttestationCampaignRow,
  CampaignResponse,
  Engagement,
  EngagementRow,
  FindingToAnswer,
  MyAttestation,
  PolicyCoverage,
  PolicyDetail,
  PolicyRow,
  PolicyVersion,
  Workpaper,
} from './models';

/** Query keys for the internal audit and policy screens (F7). */
export const gk = {
  universe: ['audit-universe'] as const,
  entity: (id: string) => ['audit-universe', id] as const,
  plans: ['audit-plans'] as const,
  plan: (id: string) => ['audit-plans', id] as const,
  engagements: ['audit-engagements'] as const,
  engagement: (id: string) => ['audit-engagements', id] as const,
  report: (id: string) => ['audit-engagements', id, 'report'] as const,
  workpaper: (id: string) => ['audit-workpapers', id] as const,
  finding: (id: string) => ['audit-findings', id] as const,
  myFindings: ['audit-findings', 'mine'] as const,
  grants: ['audit-access-grants'] as const,
  grantLog: (id: string) => ['audit-access-grants', id, 'log'] as const,
  policies: ['policies'] as const,
  policy: (id: string) => ['policies', id] as const,
  version: (id: string) => ['policy-versions', id] as const,
  coverage: (frameworkId: string, orgUnitId: string) => ['policies', 'coverage', frameworkId, orgUnitId] as const,
  campaigns: ['attestation-campaigns'] as const,
  campaign: (id: string) => ['attestation-campaigns', id] as const,
  responses: (id: string, status?: string) => ['attestation-campaigns', id, 'responses', status ?? 'all'] as const,
  myAttestations: ['me', 'attestations'] as const,
};

export const useUniverse = (enabled = true) => useQuery({ queryKey: gk.universe, enabled, queryFn: async () => data<AuditEntity[]>(await api.GET('/v1/audit-universe')) });
export const useAuditEntity = (id: string) =>
  useQuery({ queryKey: gk.entity(id), enabled: !!id, queryFn: async () => data<AuditEntityDetail>(await api.GET('/v1/audit-universe/{id}', { params: { path: { id } } })) });
export const useAuditPlans = (enabled = true) => useQuery({ queryKey: gk.plans, enabled, queryFn: async () => data<AuditPlanRow[]>(await api.GET('/v1/audit-plans')) });
export const useAuditPlan = (id: string) =>
  useQuery({ queryKey: gk.plan(id), enabled: !!id, queryFn: async () => data<AuditPlan>(await api.GET('/v1/audit-plans/{id}', { params: { path: { id } } })) });
export const useEngagements = (f: { status?: string; entityId?: string } = {}) =>
  useQuery({ queryKey: [...gk.engagements, 'list', f], queryFn: async () => data<EngagementRow[]>(await api.GET('/v1/audit-engagements', { params: query({ ...f }) })) });
export const useEngagement = (id: string) =>
  useQuery({ queryKey: gk.engagement(id), enabled: !!id, queryFn: async () => data<Engagement>(await api.GET('/v1/audit-engagements/{id}', { params: { path: { id } } })) });
export const useAuditReport = (id: string) =>
  useQuery({ queryKey: gk.report(id), enabled: !!id, queryFn: async () => data<AuditReport>(await api.GET('/v1/audit-engagements/{id}/report', { params: { path: { id } } })) });
export const useWorkpaper = (id: string) =>
  useQuery({ queryKey: gk.workpaper(id), enabled: !!id, queryFn: async () => data<Workpaper>(await api.GET('/v1/audit-workpapers/{id}', { params: { path: { id } } })) });
export const useAuditFinding = (id: string) =>
  useQuery({ queryKey: gk.finding(id), enabled: !!id, queryFn: async () => data<AuditFinding>(await api.GET('/v1/audit-findings/{id}', { params: { path: { id } } })) });
export const useFindingsToAnswer = () => useQuery({ queryKey: gk.myFindings, queryFn: async () => data<FindingToAnswer[]>(await api.GET('/v1/audit-findings/awaiting-my-response')) });
export const useGrants = (enabled = true) => useQuery({ queryKey: gk.grants, enabled, queryFn: async () => data<AccessGrant[]>(await api.GET('/v1/audit-access-grants')) });
export const useGrantLog = (id: string) =>
  useQuery({ queryKey: gk.grantLog(id), enabled: !!id, queryFn: async () => data<AccessLog>(await api.GET('/v1/audit-access-grants/{id}/log', { params: { path: { id } } })) });

export const usePolicies = (f: { category?: string; status?: string; search?: string } = {}) =>
  useQuery({ queryKey: [...gk.policies, 'list', f], queryFn: async () => data<PolicyRow[]>(await api.GET('/v1/policies', { params: query({ ...f }) })) });
export const usePolicy = (id: string) =>
  useQuery({ queryKey: gk.policy(id), enabled: !!id, queryFn: async () => data<PolicyDetail>(await api.GET('/v1/policies/{id}', { params: { path: { id } } })) });
export const usePolicyVersion = (id: string) =>
  useQuery({ queryKey: gk.version(id), enabled: !!id, queryFn: async () => data<PolicyVersion>(await api.GET('/v1/policy-versions/{id}', { params: { path: { id } } })) });
export const usePolicyCoverage = (frameworkId: string, orgUnitId: string) =>
  useQuery({
    queryKey: gk.coverage(frameworkId, orgUnitId),
    enabled: !!frameworkId && !!orgUnitId,
    queryFn: async () => data<PolicyCoverage>(await api.GET('/v1/policies/coverage', { params: query({ frameworkId, orgUnitId }) })),
  });
export const useCampaigns = (enabled = true) => useQuery({ queryKey: gk.campaigns, enabled, queryFn: async () => data<AttestationCampaignRow[]>(await api.GET('/v1/attestation-campaigns')) });
export const useCampaign = (id: string) =>
  useQuery({ queryKey: gk.campaign(id), enabled: !!id, queryFn: async () => data<AttestationCampaign>(await api.GET('/v1/attestation-campaigns/{id}', { params: { path: { id } } })) });
export const useCampaignResponses = (id: string, status?: string) =>
  useQuery({
    queryKey: gk.responses(id, status),
    enabled: !!id,
    queryFn: async () => data<CampaignResponse[]>(await api.GET('/v1/attestation-campaigns/{id}/responses', { params: { path: { id }, ...(query({ status }) as object) } as never })),
  });
export const useMyAttestations = () => useQuery({ queryKey: gk.myAttestations, queryFn: async () => data<MyAttestation[]>(await api.GET('/v1/me/attestations')) });
