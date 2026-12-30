import { useQuery } from '@tanstack/react-query';
import { api, data, query } from './client';
import type {
  ChatChannel,
  Connector,
  Delegation,
  HistoryEntry,
  NotificationItem,
  NotificationPreference,
  NotificationTemplate,
  NumberRange,
  Objective,
  OrgUnitRow,
  PermissionDef,
  RiskCategory,
  Role,
  RoleAssignment,
  SamlSettings,
  ScimToken,
  ScoringProfile,
  ScoringProfileSummary,
  SecurityEvent,
  TenantExport,
  TenantSecurity,
  TransportEntry,
  User,
  UserWork,
  Webhook,
  WebhookDelivery,
  WorkflowDefinition,
  WorkflowInstance,
} from './models';
import type { CustomFieldDef } from './models';

/** Query keys in one place so mutations can refresh exactly what they change. */
export const keys = {
  users: ['users'] as const,
  user: (id: string) => ['users', id] as const,
  userWork: (id: string) => ['users', id, 'work'] as const,
  roles: ['roles'] as const,
  catalog: ['roles', 'catalog'] as const,
  assignments: ['role-assignments'] as const,
  orgUnits: ['org-units'] as const,
  objectives: ['objectives'] as const,
  categories: ['risk-categories'] as const,
  scoring: ['scoring-profiles'] as const,
  fields: ['config', 'custom-fields'] as const,
  ranges: ['config', 'number-ranges'] as const,
  settings: ['tenant', 'settings'] as const,
  saml: ['tenant', 'saml'] as const,
  security: ['tenant', 'security'] as const,
  scim: ['scim-tokens'] as const,
  connectors: ['connectors'] as const,
  webhooks: ['webhooks'] as const,
  deliveries: (id: string) => ['webhooks', id, 'deliveries'] as const,
  channels: ['chat-channels'] as const,
  securityEvents: ['security-events'] as const,
  exports: ['tenant', 'exports'] as const,
  transport: ['config', 'transport'] as const,
  inbox: ['inbox'] as const,
  notifications: ['notifications'] as const,
  prefs: ['me', 'notification-preferences'] as const,
  delegations: ['delegations'] as const,
  workflows: ['workflow-definitions'] as const,
  orphaned: ['admin', 'orphaned-work'] as const,
};

/** All users, following the cursor (tenants have hundreds, not millions; the API pages by 200). */
export const useUsers = () =>
  useQuery({
    queryKey: keys.users,
    staleTime: 60_000,
    queryFn: async () => {
      const all: User[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 50; i++) {
        const page = data<{ items: User[]; nextCursor: string | null }>(await api.GET('/v1/users', { params: query({ limit: 200, cursor }) }));
        all.push(...page.items);
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      return all;
    },
  });

export const useUser = (id: string) => useQuery({ queryKey: keys.user(id), queryFn: async () => data<User>(await api.GET('/v1/users/{id}', { params: { path: { id } } })) });
export const useUserWork = (id: string) => useQuery({ queryKey: keys.userWork(id), queryFn: async () => data<UserWork>(await api.GET('/v1/users/{id}/work', { params: { path: { id } } })) });
export const useRoles = (enabled = true) => useQuery({ queryKey: keys.roles, enabled, staleTime: 60_000, queryFn: async () => data<Role[]>(await api.GET('/v1/roles')) });
export const useCatalog = () => useQuery({ queryKey: keys.catalog, staleTime: Infinity, queryFn: async () => data<PermissionDef[]>(await api.GET('/v1/roles/catalog')) });
export const useAssignments = () => useQuery({ queryKey: keys.assignments, queryFn: async () => data<RoleAssignment[]>(await api.GET('/v1/role-assignments')) });
export const useOrgTree = () => useQuery({ queryKey: keys.orgUnits, staleTime: 60_000, queryFn: async () => data<OrgUnitRow[]>(await api.GET('/v1/org-units')) });
export const useObjectives = () => useQuery({ queryKey: keys.objectives, queryFn: async () => data<Objective[]>(await api.GET('/v1/objectives')) });
export const useCategories = () => useQuery({ queryKey: keys.categories, queryFn: async () => data<RiskCategory[]>(await api.GET('/v1/risk-categories')) });
export const useScoringProfiles = () => useQuery({ queryKey: keys.scoring, queryFn: async () => data<ScoringProfileSummary[]>(await api.GET('/v1/scoring-profiles')) });
export const useScoringProfile = (id: string | null) =>
  useQuery({ queryKey: [...keys.scoring, id], enabled: !!id, queryFn: async () => data<ScoringProfile>(await api.GET('/v1/scoring-profiles/{id}', { params: { path: { id: id! } } })) });
export const useActiveScoring = () => useQuery({ queryKey: [...keys.scoring, 'active'], queryFn: async () => data<ScoringProfile>(await api.GET('/v1/scoring-profiles/active')) });
export const useAllCustomFields = () => useQuery({ queryKey: keys.fields, queryFn: async () => data<CustomFieldDef[]>(await api.GET('/v1/config/custom-fields')) });
export const useNumberRanges = () => useQuery({ queryKey: keys.ranges, queryFn: async () => data<NumberRange[]>(await api.GET('/v1/config/number-ranges')) });

/** SAML answers 200 with an empty body when it isn't set up. */
export const useSaml = () =>
  useQuery({
    queryKey: keys.saml,
    queryFn: async () => {
      const r = await api.GET('/v1/tenant/saml', { parseAs: 'text' });
      const text = data<string>(r);
      return text ? (JSON.parse(text) as SamlSettings) : null;
    },
  });
export const useTenantSecurity = () => useQuery({ queryKey: keys.security, queryFn: async () => data<TenantSecurity>(await api.GET('/v1/tenant/security')) });
export const useScimTokens = () => useQuery({ queryKey: keys.scim, queryFn: async () => data<ScimToken[]>(await api.GET('/v1/scim-tokens')) });
export const useConnectors = () => useQuery({ queryKey: keys.connectors, queryFn: async () => data<Connector[]>(await api.GET('/v1/connectors')) });
export const useWebhooks = () => useQuery({ queryKey: keys.webhooks, queryFn: async () => data<Webhook[]>(await api.GET('/v1/webhooks')) });
export const useDeliveries = (id: string | null) =>
  useQuery({ queryKey: keys.deliveries(id ?? ''), enabled: !!id, queryFn: async () => data<WebhookDelivery[]>(await api.GET('/v1/webhooks/{id}/deliveries', { params: { path: { id: id! } } })) });
export const useChannels = () => useQuery({ queryKey: keys.channels, queryFn: async () => data<ChatChannel[]>(await api.GET('/v1/chat-channels')) });
export const useSecurityEvents = () =>
  useQuery({ queryKey: keys.securityEvents, queryFn: async () => data<{ items: SecurityEvent[]; nextCursor: string | null }>(await api.GET('/v1/security-events', { params: query({ limit: 200 }) })) });
export const useExports = () =>
  useQuery({
    queryKey: keys.exports,
    queryFn: async () => data<TenantExport[]>(await api.GET('/v1/tenant/exports')),
    // While an export is being built, look again every few seconds.
    refetchInterval: (q) => ((q.state.data ?? []).some((e) => e.status !== 'ready' && e.status !== 'failed') ? 4000 : false),
  });
export const useTransportHistory = () => useQuery({ queryKey: keys.transport, queryFn: async () => data<TransportEntry[]>(await api.GET('/v1/config/transport/history')) });
export const useHistory = (objectType: string, id: string, enabled = true) =>
  useQuery({
    queryKey: ['audit', 'history', objectType, id],
    enabled: enabled && !!objectType && !!id,
    queryFn: async () => data<HistoryEntry[]>(await api.GET('/v1/audit/history/{objectType}/{id}', { params: { path: { objectType, id } } })),
  });
export const useWorkflowDefinitions = () => useQuery({ queryKey: keys.workflows, staleTime: Infinity, queryFn: async () => data<WorkflowDefinition[]>(await api.GET('/v1/workflow-definitions')) });
export const useWorkflowInstance = (id: string | null) =>
  useQuery({ queryKey: ['workflow-instances', id], enabled: !!id, queryFn: async () => data<WorkflowInstance>(await api.GET('/v1/workflow-instances/{id}', { params: { path: { id: id! } } })) });
export const useNotifications = () =>
  useQuery({
    queryKey: keys.notifications,
    refetchInterval: 60_000,
    queryFn: async () => data<{ items: NotificationItem[]; nextCursor: string | null }>(await api.GET('/v1/notifications', { params: { query: { limit: 100 } as never } })),
  });
export const useTemplates = () => useQuery({ queryKey: ['notification-templates'], staleTime: Infinity, queryFn: async () => data<NotificationTemplate[]>(await api.GET('/v1/notification-templates')) });
export const usePreferences = () => useQuery({ queryKey: keys.prefs, queryFn: async () => data<NotificationPreference[]>(await api.GET('/v1/me/notification-preferences')) });
export const useDelegations = () => useQuery({ queryKey: keys.delegations, queryFn: async () => data<Delegation[]>(await api.GET('/v1/delegations')) });
export const useOrphanedWork = () =>
  useQuery({ queryKey: keys.orphaned, queryFn: async () => data<{ user: { id: string; name: string; email: string }; total: number; counts: Record<string, number> }[]>(await api.GET('/v1/admin/orphaned-work')) });

/** id → name lookups for tables. */
export function byId<T extends { id: string }>(rows: T[] | undefined) {
  return new Map((rows ?? []).map((r) => [r.id, r]));
}

/** R1: counts for the Administration overview; each fact is null when the person can't open that section. */
export interface AdminSummary {
  visible: string[];
  members: { active: number; total: number } | null;
  roles: number | null;
  riskCategories: { total: number; topLevel: number } | null;
  scoring: { name: string; version: number; effectiveFrom: string | null } | null;
  workflows: number | null;
  orgUnits: number | null;
  objectives: number | null;
}
export const useAdminSummary = () =>
  useQuery({ queryKey: ['admin', 'summary'], queryFn: async () => data<AdminSummary>(await api.GET('/v1/admin/summary')), retry: false });

export interface ConfigChange {
  id: string;
  objectType: string;
  objectId: string;
  action: 'create' | 'update' | 'delete' | 'transition';
  occurredAt: string;
  actorId: string | null;
  actorName: string | null;
  fields: string[];
}
/** The latest changes to workspace configuration, from the audit trail (field names only, never values). */
export const useConfigChanges = (enabled: boolean, limit = 5) =>
  useQuery({
    queryKey: ['admin', 'config-changes', limit],
    enabled,
    retry: false,
    queryFn: async () => data<ConfigChange[]>(await api.GET('/v1/audit/config-changes', { params: { query: { limit } } })),
  });
