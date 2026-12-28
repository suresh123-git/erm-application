import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type {
  AiAssessment,
  AiCall,
  AiEvaluation,
  AiMonitoring,
  AiSettings,
  AiSystem,
  AiSystemRow,
  AssessmentItem,
  DocumentFact,
  EmergingRisk,
  EmergingRiskRow,
  RegChange,
  RegChangeRow,
  RegFeed,
  Signal,
  Suggestion,
  SuggestionStatus,
} from './models';

/** Query keys for AI assistance, regulatory change, emerging risk and AI governance (F9). */
export const aik = {
  settings: ['ai', 'settings'] as const,
  suggestions: ['ai', 'suggestions'] as const,
  suggestion: (id: string) => ['ai', 'suggestions', id] as const,
  calls: ['ai', 'calls'] as const,
  call: (id: string) => ['ai', 'calls', id] as const,
  evaluations: ['ai', 'evaluations'] as const,
  monitoring: ['ai', 'monitoring'] as const,
  facts: (id: string) => ['ai', 'facts', id] as const,
  feeds: ['reg', 'feeds'] as const,
  changes: ['reg', 'changes'] as const,
  change: (id: string) => ['reg', 'changes', id] as const,
  emerging: ['emerging'] as const,
  emergingOne: (id: string) => ['emerging', id] as const,
  signals: ['emerging', 'signals'] as const,
  systems: ['ai-systems'] as const,
  system: (id: string) => ['ai-systems', id] as const,
  items: ['ai-systems', 'items'] as const,
  assessment: (id: string) => ['ai-assessments', id] as const,
};

export const useAiSettings = (enabled = true) => useQuery({ queryKey: aik.settings, enabled, staleTime: 60_000, queryFn: async () => data<AiSettings>(await api.GET('/v1/ai/settings')) });
export const useSuggestions = (f: { status?: SuggestionStatus; kind?: string; targetType?: string; targetId?: string } = {}, enabled = true) =>
  useQuery({ queryKey: [...aik.suggestions, f], enabled, queryFn: async () => data<Suggestion[]>(await api.GET('/v1/ai/suggestions', { params: query(f) })) });
export const useSuggestion = (id: string) =>
  useQuery({ queryKey: aik.suggestion(id), enabled: !!id, queryFn: async () => data<Suggestion>(await api.GET('/v1/ai/suggestions/{id}', { params: { path: { id } } })) });
export const useAiCalls = (f: { task?: string; status?: string; purposeId?: string } = {}) =>
  useQuery({ queryKey: [...aik.calls, f], queryFn: async () => data<AiCall[]>(await api.GET('/v1/ai/calls', { params: query(f) })) });
export const useAiCall = (id: string) => useQuery({ queryKey: aik.call(id), enabled: !!id, queryFn: async () => data<AiCall>(await api.GET('/v1/ai/calls/{id}', { params: { path: { id } } })) });
export const useAiEvaluations = () => useQuery({ queryKey: aik.evaluations, queryFn: async () => data<AiEvaluation[]>(await api.GET('/v1/ai/evaluations')) });
export const useAiMonitoring = () => useQuery({ queryKey: aik.monitoring, queryFn: async () => data<AiMonitoring>(await api.GET('/v1/ai/monitoring')) });
export const useDocumentFacts = (id: string) =>
  useQuery({ queryKey: aik.facts(id), enabled: !!id, queryFn: async () => data<DocumentFact[]>(await api.GET('/v1/ai/documents/{id}/facts', { params: { path: { id } } })) });

export const useRegFeeds = () => useQuery({ queryKey: aik.feeds, queryFn: async () => data<RegFeed[]>(await api.GET('/v1/reg-feeds')) });
export const useRegChanges = (f: { status?: string; regulator?: string } = {}) =>
  useQuery({ queryKey: [...aik.changes, f], queryFn: async () => data<RegChangeRow[]>(await api.GET('/v1/reg-changes', { params: query(f) })) });
export const useRegChange = (id: string) =>
  useQuery({ queryKey: aik.change(id), enabled: !!id, queryFn: async () => data<RegChange>(await api.GET('/v1/reg-changes/{id}', { params: { path: { id } } })) });

export const useEmergingRisks = (enabled = true) => useQuery({ queryKey: aik.emerging, enabled, queryFn: async () => data<EmergingRiskRow[]>(await api.GET('/v1/emerging-risks')) });
export const useEmergingRisk = (id: string) =>
  useQuery({ queryKey: aik.emergingOne(id), enabled: !!id, queryFn: async () => data<EmergingRisk>(await api.GET('/v1/emerging-risks/{id}', { params: { path: { id } } })) });
export const useSignals = () => useQuery({ queryKey: aik.signals, queryFn: async () => data<Signal[]>(await api.GET('/v1/signals')) });

export const useAiSystems = () => useQuery({ queryKey: aik.systems, queryFn: async () => data<AiSystemRow[]>(await api.GET('/v1/ai-systems')) });
export const useAiSystem = (id: string) =>
  useQuery({ queryKey: aik.system(id), enabled: !!id, queryFn: async () => data<AiSystem>(await api.GET('/v1/ai-systems/{id}', { params: { path: { id } } })) });
export const useAssessmentItems = () => useQuery({ queryKey: aik.items, staleTime: Infinity, queryFn: async () => data<AssessmentItem[]>(await api.GET('/v1/ai-systems/assessment-items')) });
export const useAiAssessment = (id: string) =>
  useQuery({ queryKey: aik.assessment(id), enabled: !!id, queryFn: async () => data<AiAssessment>(await api.GET('/v1/ai-assessments/{id}', { params: { path: { id } } })) });
