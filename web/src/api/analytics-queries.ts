import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type {
  AnalyticsStatus,
  Bowtie,
  Concentration,
  DatasetInfo,
  ModelCard,
  Portfolio,
  PortfolioRow,
  QuantRunRow,
  QuantScenario,
  RiskGraph,
  SavedReport,
  SavedReportRow,
  ScenarioRow,
} from './models';

/** Query keys for quantification, the risk graph and analytics (F8). */
export const ak = {
  scenarios: ['quant', 'scenarios'] as const,
  scenario: (id: string) => ['quant', 'scenarios', id] as const,
  runs: (id: string) => ['quant', 'scenarios', id, 'runs'] as const,
  portfolios: ['quant', 'portfolios'] as const,
  portfolio: (id: string) => ['quant', 'portfolios', id] as const,
  model: ['quant', 'model'] as const,
  graph: ['risk-graph'] as const,
  hood: (id: string) => ['risk-graph', 'risk', id] as const,
  bowtie: (id: string) => ['risk-graph', 'bowtie', id] as const,
  concentration: ['risk-graph', 'concentration'] as const,
  datasets: ['analytics', 'datasets'] as const,
  status: ['analytics', 'status'] as const,
  reports: ['analytics', 'reports'] as const,
  report: (id: string) => ['analytics', 'reports', id] as const,
};

export const useScenarios = (riskId?: string, enabled = true) =>
  useQuery({ queryKey: [...ak.scenarios, riskId ?? 'all'], enabled, queryFn: async () => data<ScenarioRow[]>(await api.GET('/v1/quant/scenarios', { params: query({ riskId }) })) });
export const useScenario = (id: string) =>
  useQuery({ queryKey: ak.scenario(id), enabled: !!id, queryFn: async () => data<QuantScenario>(await api.GET('/v1/quant/scenarios/{id}', { params: { path: { id } } })) });
export const useScenarioRuns = (id: string) =>
  useQuery({ queryKey: ak.runs(id), enabled: !!id, queryFn: async () => data<QuantRunRow[]>(await api.GET('/v1/quant/scenarios/{id}/runs', { params: { path: { id } } })) });
export const usePortfolios = () => useQuery({ queryKey: ak.portfolios, queryFn: async () => data<PortfolioRow[]>(await api.GET('/v1/quant/portfolios')) });
export const usePortfolio = (id: string) =>
  useQuery({ queryKey: ak.portfolio(id), enabled: !!id, queryFn: async () => data<Portfolio>(await api.GET('/v1/quant/portfolios/{id}', { params: { path: { id } } })) });
export const useModelCard = () => useQuery({ queryKey: ak.model, staleTime: Infinity, queryFn: async () => data<ModelCard>(await api.GET('/v1/quant/model')) });

export const useRiskGraph = () => useQuery({ queryKey: ak.graph, queryFn: async () => data<RiskGraph>(await api.GET('/v1/risk-graph')) });
export const useRiskNeighbourhood = (id: string, depth = 2) =>
  useQuery({ queryKey: [...ak.hood(id), depth], enabled: !!id, queryFn: async () => data<RiskGraph>(await api.GET('/v1/risks/{id}/graph', { params: { path: { id }, query: { depth } as never } })) });
export const useBowtie = (id: string) => useQuery({ queryKey: ak.bowtie(id), enabled: !!id, queryFn: async () => data<Bowtie>(await api.GET('/v1/risks/{id}/bowtie', { params: { path: { id } } })) });
export const useConcentration = () => useQuery({ queryKey: ak.concentration, queryFn: async () => data<Concentration>(await api.GET('/v1/risk-graph/concentration')) });

export const useDatasets = () => useQuery({ queryKey: ak.datasets, staleTime: 5 * 60_000, queryFn: async () => data<DatasetInfo[]>(await api.GET('/v1/analytics/datasets')) });
export const useAnalyticsStatus = () => useQuery({ queryKey: ak.status, queryFn: async () => data<AnalyticsStatus>(await api.GET('/v1/analytics/status')) });
export const useSavedReports = () => useQuery({ queryKey: ak.reports, queryFn: async () => data<SavedReportRow[]>(await api.GET('/v1/analytics/reports')) });
export const useSavedReport = (id: string) =>
  useQuery({ queryKey: ak.report(id), enabled: !!id, queryFn: async () => data<SavedReport>(await api.GET('/v1/analytics/reports/{id}', { params: { path: { id } } })) });
