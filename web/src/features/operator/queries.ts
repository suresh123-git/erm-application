import { useQuery } from '@tanstack/react-query';
import { data, query } from '../../api/client';
import { opApi } from './session';

/** Shapes the console relies on (the contract doesn't describe platform responses yet). */
export type OperatorRole = 'viewer' | 'operator' | 'admin';
export interface Me {
  kind: 'operator' | 'platform_key';
  id?: string;
  name: string;
  email?: string;
  role: OperatorRole;
}
export interface TenantRow {
  id: string;
  code: string;
  name: string;
  region: string;
  tier: string;
  dbCluster: string;
  moveState: string | null;
  kind: 'production' | 'sandbox';
  parentTenantId: string | null;
  status: 'active' | 'suspended' | 'closed' | string;
  statusReason: string | null;
  timeZone: string;
  fiscalYearStartMonth: number;
  limits: { requestsPerMinute?: number; userRequestsPerMinute?: number; storageBytes?: number };
  createdAt: string;
}
export interface Move {
  id: string;
  fromCluster: string;
  toCluster: string;
  status: string;
  tables: number | null;
  rowsCopied: number | null;
  error: string | null;
  startedAt: string;
  switchedAt: string | null;
  cleanedAt: string | null;
  performedBy: string;
}
export interface Moves {
  dbCluster: string;
  tier: string;
  moveState: string | null;
  moves: Move[];
}
export interface Database {
  name: string;
  tenants: number;
  ok?: boolean;
  version?: string | null;
  error?: string;
  cluster?: string;
}
export interface DrStatus {
  targets: { rpoSeconds: number; rtoSeconds: number };
  replica: { configured: boolean; region?: string; lagSeconds?: number | null; lastCanaryAt?: string | null; measuredRpoSeconds?: number | null; ok?: boolean };
  files: { checked: boolean; reason?: string; ok?: boolean; replicationRegion?: string };
  drills: { kind: string; lastRun: string | null; lastPassed: string | null; due: boolean }[];
}
export interface Drill {
  id: string;
  kind: string;
  environment: string;
  sourceRegion: string;
  targetRegion: string;
  startedAt: string;
  finishedAt: string;
  rpoSeconds: number | null;
  rtoSeconds: number;
  rpoTargetSeconds: number;
  rtoTargetSeconds: number;
  passed: boolean;
  checks: { name: string; ok: boolean; detail?: string }[];
  notes: string | null;
  performedBy: string;
}
export interface JobRun {
  name: string;
  slot: string;
  instance: string;
  status: 'running' | 'succeeded' | 'failed' | string;
  startedAt: string;
  heartbeatAt: string | null;
  finishedAt: string | null;
  result: unknown;
  error: string | null;
}
export interface Health {
  ok: boolean;
  clusters: { cluster: string; ok: boolean; version: string | null; error?: string }[];
  server: { version: string; uptimeSeconds: number; node: string; region: string | null };
  platformKeyEnabled: boolean;
  checkedAt: string;
}
export interface Operator {
  id: string;
  subject: string;
  email: string;
  name: string;
  role: OperatorRole;
  status: 'active' | 'disabled';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  disabledAt: string | null;
  lastSeenAt: string | null;
  version: number;
}
export interface AuditEntry {
  seq: number;
  id: string;
  at: string;
  actorKind: 'operator' | 'platform_key';
  actorId: string | null;
  actorName: string;
  action: string;
  outcome: 'done' | 'refused';
  targetId: string | null;
  detail: Record<string, unknown>;
  requestId: string | null;
}

export const ok = {
  me: ['op', 'me'] as const,
  tenants: ['op', 'tenants'] as const,
  moves: (id: string) => ['op', 'moves', id] as const,
  databases: ['op', 'databases'] as const,
  dr: ['op', 'dr'] as const,
  drills: ['op', 'drills'] as const,
  jobs: ['op', 'jobs'] as const,
  health: ['op', 'health'] as const,
  operators: ['op', 'operators'] as const,
  audit: ['op', 'audit'] as const,
};
// The platform paths aren't all typed with responses; one cast here keeps the screens typed.
const get = async <T>(path: string, q?: Record<string, string | number | undefined>) =>
  data<T>(await (opApi.GET as (p: string, o?: unknown) => Promise<{ data?: unknown; error?: unknown }>)(path, q ? { params: query(q) } : undefined));
export const opPost = async <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
  data<T>(await (opApi.POST as (p: string, o?: unknown) => Promise<{ data?: unknown; error?: unknown }>)(path, { body, headers }));
export const opPatch = async <T>(path: string, body: unknown, headers?: Record<string, string>) =>
  data<T>(await (opApi.PATCH as (p: string, o?: unknown) => Promise<{ data?: unknown; error?: unknown }>)(path, { body, headers }));

export const useMe = (enabled = true) => useQuery({ queryKey: ok.me, enabled, retry: false, queryFn: () => get<Me>('/v1/platform/me') });
export const useTenants = () => useQuery({ queryKey: ok.tenants, queryFn: () => get<TenantRow[]>('/v1/platform/tenants') });
export const useMoves = (id: string) => useQuery({ queryKey: ok.moves(id), enabled: !!id, queryFn: () => get<Moves>(`/v1/platform/tenants/${id}/moves`) });
export const useDatabases = () => useQuery({ queryKey: ok.databases, queryFn: () => get<Database[]>('/v1/platform/databases') });
export const useDr = () => useQuery({ queryKey: ok.dr, queryFn: () => get<DrStatus>('/v1/platform/dr/status') });
export const useDrills = () => useQuery({ queryKey: ok.drills, queryFn: () => get<Drill[]>('/v1/platform/dr/drills') });
export const useJobs = (name?: string) => useQuery({ queryKey: [...ok.jobs, name ?? ''], queryFn: () => get<JobRun[]>('/v1/platform/jobs', { limit: 200, name }) });
export const useHealth = () => useQuery({ queryKey: ok.health, refetchInterval: 30_000, queryFn: () => get<Health>('/v1/platform/health') });
export const useOperators = (enabled = true) => useQuery({ queryKey: ok.operators, enabled, queryFn: () => get<Operator[]>('/v1/platform/operators') });
export const useAudit = (f: { targetId?: string; actorId?: string; limit?: number } = {}) =>
  useQuery({ queryKey: [...ok.audit, f], queryFn: () => get<AuditEntry[]>('/v1/platform/audit', { limit: f.limit ?? 200, targetId: f.targetId, actorId: f.actorId }) });
export const opVerify = () => get<{ ok: boolean; entries: number; brokenAt?: number; lastHash?: string | null }>('/v1/platform/audit/verify');
