import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, createHashRouter, Navigate, Outlet, RouterProvider, useLocation } from 'react-router';
import { ApiProblem } from '../api/problem';
import { useMe } from '../api/queries';
import { AuthProvider, useAuth } from '../auth/AuthProvider';
import type { AppConfig } from '../auth/config';
import { HomePage } from '../pages/Home';
import { lazy, Suspense, useState, type ComponentType } from 'react';

/** Screens load on first visit, so signing in and Home stay quick as the app grows. */
function page<M extends Record<string, unknown>>(load: () => Promise<M>, name: keyof M, props: Record<string, unknown> = {}) {
  const C = lazy(async () => ({ default: (await load())[name] as ComponentType<Record<string, unknown>> }));
  return (
    <Suspense fallback={<Loading />}>
      <C {...props} />
    </Suspense>
  );
}
const work = () => import('../features/work/WorkPage');
const notifications = () => import('../features/work/NotificationsPage');
const layout = () => import('../features/admin/AdminLayout');
const people = () => import('../features/admin/People');
const person = () => import('../features/admin/PersonDetail');
const roles = () => import('../features/admin/Roles');
const org = () => import('../features/admin/Organisation');
const configuration = () => import('../features/admin/Configuration');
const signin = () => import('../features/admin/SignInSettings');
const integrations = () => import('../features/admin/Integrations');
const secdata = () => import('../features/admin/SecurityData');
const risksLayout = () => import('../features/risks/RisksLayout');
const register = () => import('../features/risks/Register');
const riskForm = () => import('../features/risks/RiskForm');
const riskDetail = () => import('../features/risks/RiskDetail');
const assess = () => import('../features/risks/Assessments');
const monitoring = () => import('../features/risks/Monitoring');
const controls = () => import('../features/controls/Controls');
const testing = () => import('../features/controls/Testing');
const compliance = () => import('../features/compliance/Compliance');
const events = () => import('../features/events/Events');
const reports = () => import('../features/reports/Reports');
const importer = () => import('../features/imports/ImportWizard');
const vendors = () => import('../features/vendors/Vendors');
const vassess = () => import('../features/vendors/Assessments');
const continuity = () => import('../features/continuity/Continuity');
const cyber = () => import('../features/cyber/Cyber');
const vportal = () => import('../features/vendor-portal/VendorPortal');
const operator = () => import('../features/operator/Operator');
const audit = () => import('../features/audit/Audit');
const policies = () => import('../features/policies/Policies');
const quant = () => import('../features/quant/Quant');
const graph = () => import('../features/graph/Graph');
const analytics = () => import('../features/analytics/Analytics');
const aiAdmin = () => import('../features/ai/AiAdmin');
const aiAssist = () => import('../features/ai/Assist');
const regulatory = () => import('../features/regulatory/Regulatory');
const emerging = () => import('../features/emerging/Emerging');
const aigov = () => import('../features/aigov/AiGovernance');
const projects = () => import('../features/projects/Projects');
const esg = () => import('../features/esg/Esg');
const enterprise = () => import('../features/admin/Enterprise');
import { ComingSoon, NotFound, RouteError } from '../pages/Placeholders';
import { ACCESS_CODES, AccessProblemPage, AuthCallbackPage, SignedOutPage, SignInPage, type AccessCode } from '../pages/SignIn';
import { PermissionProvider } from '../perm/permissions';
import { AppShell } from '../shell/AppShell';
import { ALL_NAV } from '../shell/nav';
import { ThemeProvider } from '../theme/theme';
import { ToastProvider } from '../ui/Misc';
import { Loading } from '../ui/States';

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        // The client already retries busy answers; don't retry refusals, missing records or validation errors.
        retry: (n, err) => n < 1 && !(err instanceof ApiProblem && err.status < 500),
      },
      mutations: { retry: false },
    },
  });
}

function RequireAuth({ config }: { config: AppConfig }) {
  const auth = useAuth();
  const loc = useLocation();
  if (auth.status === 'loading') return <Loading />;
  if (auth.status === 'signedOut') return <Navigate to={`/signin?returnTo=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <AccessGate config={config} />;
}

/** Signed in at the identity provider but refused by the workspace: show why, instead of an empty shell (ADR-136). */
function AccessGate({ config }: { config: AppConfig }) {
  const err = useMe().error;
  if (err instanceof ApiProblem && (ACCESS_CODES as readonly string[]).includes(err.code)) return <AccessProblemPage code={err.code as AccessCode} config={config} />;
  return (
    <PermissionProvider>
      <Outlet />
    </PermissionProvider>
  );
}

export function routes(config: AppConfig) {
  return [
    { path: '/signin', element: <SignInPage config={config} /> },
    { path: '/auth/callback', element: <AuthCallbackPage /> },
    { path: '/signed-out', element: <SignedOutPage /> },
    // The operator console (UPL): operators sign in as themselves with MFA, never with the staff sign-in (ADR-128).
    { path: '/operator/callback', element: page(operator, 'OperatorCallbackPage', { config }) },
    {
      path: '/operator',
      element: page(operator, 'OperatorRoot', { config }),
      errorElement: <RouteError />,
      children: [
        { index: true, element: page(operator, 'TenantsPage') },
        { path: 'tenants/:id', element: page(operator, 'TenantPage') },
        { path: 'databases', element: page(operator, 'DatabasesPage') },
        { path: 'dr', element: page(operator, 'DrPage') },
        { path: 'jobs', element: page(operator, 'JobsPage') },
        { path: 'operators', element: page(operator, 'OperatorsPage') },
        { path: 'audit', element: page(operator, 'AuditPage') },
      ],
    },
    // The vendor portal: its own short session from the API, never the staff sign-in.
    {
      path: '/vendor',
      element: page(vportal, 'VendorPortalRoot'),
      errorElement: <RouteError />,
      children: [
        { index: true, element: page(vportal, 'PortalListPage') },
        { path: 'assessments/:id', element: page(vportal, 'PortalAssessmentPage') },
      ],
    },
    {
      element: <RequireAuth config={config} />,
      errorElement: <RouteError />,
      children: [
        {
          element: <AppShell />,
          children: [
            { index: true, element: <HomePage /> },
            { path: '/work', element: page(work, 'WorkPage') },
            { path: '/notifications', element: page(notifications, 'NotificationsPage') },
            {
              path: '/admin',
              element: page(layout, 'AdminLayout'),
              children: [
                { index: true, element: page(layout, 'AdminHome') },
                { path: 'people', element: page(people, 'PeoplePage') },
                { path: 'people/:id', element: page(person, 'PersonDetailPage') },
                { path: 'roles', element: page(roles, 'RolesPage') },
                { path: 'roles/:id', element: page(roles, 'RoleDetailPage') },
                { path: 'organisation', element: page(org, 'OrganisationPage') },
                { path: 'objectives', element: page(org, 'ObjectivesPage') },
                { path: 'categories', element: page(org, 'CategoriesPage') },
                { path: 'scoring', element: page(configuration, 'ScoringPage') },
                { path: 'fields', element: page(configuration, 'FieldsPage') },
                { path: 'settings', element: page(configuration, 'SettingsPage') },
                { path: 'workflows', element: page(configuration, 'WorkflowsPage') },
                { path: 'sign-in', element: page(signin, 'SignInSettingsPage') },
                { path: 'integrations', element: page(integrations, 'IntegrationsPage') },
                { path: 'security', element: page(secdata, 'SecurityPage') },
                { path: 'data', element: page(secdata, 'DataPage') },
                { path: 'ai', element: page(aiAdmin, 'AiSettingsPage') },
                { path: 'ai/calls', element: page(aiAdmin, 'AiCallsPage') },
                { path: 'ai/calls/:id', element: page(aiAdmin, 'AiCallPage') },
                { path: 'keys', element: page(enterprise, 'KeysPage') },
                { path: 'promotions', element: page(enterprise, 'PromotionsPage') },
                { path: 'promotions/:id', element: page(enterprise, 'PromotionPage') },
                { path: '*', element: <NotFound /> },
              ],
            },
            {
              path: '/risks',
              element: page(risksLayout, 'RisksLayout'),
              children: [
                { index: true, element: page(register, 'RegisterPage') },
                { path: 'new', element: page(riskForm, 'NewRiskPage') },
                { path: 'assessments', element: page(assess, 'AssessmentsPage') },
                { path: 'assessments/:id', element: page(assess, 'AssessmentPage') },
                { path: 'campaigns/:id', element: page(assess, 'CampaignPage') },
                { path: 'appetite', element: page(monitoring, 'AppetitePage') },
                { path: 'actions', element: page(monitoring, 'ActionsPage') },
                { path: 'indicators', element: page(monitoring, 'IndicatorsPage') },
                { path: 'graph', element: page(graph, 'GraphPage') },
                { path: 'concentration', element: page(graph, 'ConcentrationPage') },
                { path: 'emerging', element: page(emerging, 'EmergingRisksPage') },
                { path: 'emerging/:id', element: page(emerging, 'EmergingRiskPage') },
                { path: 'signals', element: page(emerging, 'SignalsPage') },
                { path: ':id', element: page(riskDetail, 'RiskDetailPage') },
                { path: ':id/edit', element: page(riskDetail, 'EditRiskPage') },
              ],
            },
            {
              path: '/controls',
              element: page(controls, 'ControlsLayout'),
              children: [
                { index: true, element: page(controls, 'LibraryPage') },
                { path: 'matrix', element: page(controls, 'MatrixPage') },
                { path: 'tests', element: page(testing, 'TestsPage') },
                { path: 'tests/:id', element: page(testing, 'TestPage') },
                { path: ':id', element: page(controls, 'ControlPage') },
              ],
            },
            {
              path: '/compliance',
              element: page(compliance, 'ComplianceLayout'),
              children: [
                { index: true, element: page(compliance, 'FrameworksPage') },
                { path: 'frameworks/:id', element: page(compliance, 'FrameworkPage') },
                { path: 'evidence', element: page(compliance, 'EvidenceRequestsPage') },
              ],
            },
            {
              path: '/events',
              element: page(events, 'EventsLayout'),
              children: [
                { index: true, element: page(events, 'EventsHome') },
                { path: 'report', element: page(events, 'ReportPage') },
                { path: 'mine', element: page(events, 'MyReportsPage') },
                { path: 'incidents', element: page(events, 'IncidentsPage') },
                { path: 'incidents/:id', element: page(events, 'IncidentPage') },
                { path: 'issues', element: page(events, 'IssuesPage') },
                { path: 'issues/:id', element: page(events, 'IssuePage') },
                { path: 'losses', element: page(events, 'LossesPage') },
                { path: 'regulator-rules', element: page(events, 'RulesPage') },
              ],
            },
            {
              path: '/reports',
              element: page(reports, 'ReportsLayout'),
              children: [
                { index: true, element: page(reports, 'ReportsHome') },
                { path: 'dashboards', element: page(reports, 'DashboardsPage') },
                { path: 'heatmap', element: page(reports, 'HeatmapPage') },
                { path: 'board-packs', element: page(reports, 'PacksPage') },
                { path: 'board-packs/:id', element: page(reports, 'PackPage') },
                { path: 'exports', element: page(reports, 'ExportsPage') },
                { path: 'designer', element: page(analytics, 'DesignerPage') },
                { path: 'saved', element: page(analytics, 'SavedReportsPage') },
                { path: 'saved/:id', element: page(analytics, 'SavedReportPage') },
                { path: 'trends', element: page(analytics, 'TrendsPage') },
                { path: 'data', element: page(analytics, 'DataStatusPage') },
                { path: 'narratives', element: page(aiAssist, 'NarrativesPage') },
              ],
            },
            { path: '/import', element: page(importer, 'ImportWizard') },
            {
              path: '/vendors',
              element: page(vendors, 'VendorsLayout'),
              children: [
                { index: true, element: page(vendors, 'VendorsPage') },
                { path: 'assessments', element: page(vassess, 'AssessmentsPage') },
                { path: 'assessments/:id', element: page(vassess, 'VendorAssessmentPage') },
                { path: 'questionnaires', element: page(vassess, 'QuestionnairesPage') },
                { path: 'questionnaires/:id', element: page(vassess, 'QuestionnairePage') },
                { path: 'outsourcing-register', element: page(vendors, 'RegisterPage') },
                { path: 'contracts/:id', element: page(vendors, 'ContractPage') },
                { path: ':id', element: page(vendors, 'VendorPage') },
              ],
            },
            {
              path: '/continuity',
              element: page(continuity, 'ContinuityLayout'),
              children: [
                { index: true, element: page(continuity, 'ContinuityOverview') },
                { path: 'processes', element: page(continuity, 'ProcessesPage') },
                { path: 'processes/:id', element: page(continuity, 'ProcessPage') },
                { path: 'processes/:id/bia', element: page(continuity, 'NewBiaPage') },
                { path: 'bias/:id', element: page(continuity, 'BiaPage') },
                { path: 'plans', element: page(continuity, 'PlansPage') },
                { path: 'plans/new', element: page(continuity, 'PlanEditorPage') },
                { path: 'plans/:id', element: page(continuity, 'PlanPage') },
                { path: 'plans/:id/edit', element: page(continuity, 'PlanEditorPage') },
                { path: 'exercises', element: page(continuity, 'ExercisesPage') },
                { path: 'exercises/:id', element: page(continuity, 'ExercisePage') },
              ],
            },
            {
              path: '/cyber',
              element: page(cyber, 'CyberLayout'),
              children: [
                { index: true, element: page(cyber, 'CyberHome') },
                { path: 'findings', element: page(cyber, 'FindingsPage') },
                { path: 'findings/:id', element: page(cyber, 'FindingPage') },
                { path: 'assets', element: page(cyber, 'AssetsPage') },
                { path: 'assets/:id', element: page(cyber, 'AssetPage') },
                { path: 'exposure', element: page(cyber, 'ExposurePage') },
              ],
            },
            {
              path: '/regulatory',
              element: page(regulatory, 'RegLayout'),
              children: [
                { index: true, element: page(regulatory, 'RegChangesPage') },
                { path: 'feeds', element: page(regulatory, 'FeedsPage') },
                { path: ':id', element: page(regulatory, 'RegChangePage') },
              ],
            },
            { path: '/ai-governance', element: page(aigov, 'AiSystemsPage') },
            { path: '/ai-governance/assessments/:id', element: page(aigov, 'AiAssessmentPage') },
            { path: '/ai-governance/:id', element: page(aigov, 'AiSystemPage') },
            {
              path: '/projects',
              element: page(projects, 'ProjectsLayout'),
              children: [
                { index: true, element: page(projects, 'ProjectsPage') },
                { path: 'programs', element: page(projects, 'ProgramsPage') },
                { path: 'programs/:id', element: page(projects, 'ProgramPage') },
                { path: 'risks/:id', element: page(projects, 'ProjectRiskPage') },
                { path: 'escalations', element: page(projects, 'EscalationsPage') },
                { path: 'escalations/:id', element: page(projects, 'EscalationPage') },
                { path: ':id', element: page(projects, 'ProjectPage') },
              ],
            },
            {
              path: '/esg',
              element: page(esg, 'EsgLayout'),
              children: [
                { index: true, element: page(esg, 'EsgSummaryPage') },
                { path: 'brsr', element: page(esg, 'BrsrPage') },
                { path: 'collection', element: page(esg, 'CollectionPage') },
                { path: 'review', element: page(esg, 'ReviewPage') },
                { path: 'metrics', element: page(esg, 'MetricsPage') },
                { path: 'climate', element: page(esg, 'ClimatePage') },
                { path: 'values/:id', element: page(esg, 'EsgValuePage') },
              ],
            },
            {
              path: '/quantification',
              element: page(quant, 'QuantLayout'),
              children: [
                { index: true, element: page(quant, 'ScenariosPage') },
                { path: 'scenarios/:id', element: page(quant, 'ScenarioPage') },
                { path: 'portfolios', element: page(quant, 'PortfoliosPage') },
                { path: 'portfolios/:id', element: page(quant, 'PortfolioPage') },
                { path: 'model', element: page(quant, 'ModelPage') },
              ],
            },
            {
              path: '/audit',
              element: page(audit, 'AuditLayout'),
              children: [
                { index: true, element: page(audit, 'EngagementsPage') },
                { path: 'engagements/:id', element: page(audit, 'EngagementPage') },
                { path: 'engagements/:id/report', element: page(audit, 'AuditReportPage') },
                { path: 'workpapers/:id', element: page(audit, 'WorkpaperPage') },
                { path: 'findings/:id', element: page(audit, 'AuditFindingPage') },
                { path: 'universe', element: page(audit, 'UniversePage') },
                { path: 'universe/:id', element: page(audit, 'EntityPage') },
                { path: 'plans', element: page(audit, 'PlansPage') },
                { path: 'plans/:id', element: page(audit, 'PlanPage') },
                { path: 'access', element: page(audit, 'AccessPage') },
                { path: '*', element: <NotFound /> },
              ],
            },
            {
              path: '/policies',
              element: page(policies, 'PoliciesLayout'),
              children: [
                { index: true, element: page(policies, 'LibraryPage') },
                { path: 'confirm', element: page(policies, 'ConfirmPage') },
                { path: 'campaigns', element: page(policies, 'CampaignsPage') },
                { path: 'campaigns/:id', element: page(policies, 'CampaignPage') },
                { path: 'coverage', element: page(policies, 'CoveragePage') },
                { path: 'versions/:id', element: page(policies, 'PolicyVersionPage') },
                { path: ':id', element: page(policies, 'PolicyPage') },
              ],
            },
            ...ALL_NAV.filter((n) => !['/', '/work', '/admin', '/risks', '/controls', '/compliance', '/events', '/reports', '/vendors', '/continuity', '/cyber', '/audit', '/policies', '/projects', '/esg'].includes(n.to)).flatMap((n) => [
              { path: n.to, element: <ComingSoon /> },
              { path: `${n.to}/*`, element: <ComingSoon /> },
            ]),
            { path: '*', element: <NotFound /> },
          ],
        },
      ],
    },
  ];
}

export function App({ config }: { config: AppConfig }) {
  const [client] = useState(makeQueryClient);
  // The preview runs inside a page we don't control the server of, so it routes with the URL hash.
  const [router] = useState(() => (import.meta.env.MODE === 'demo' ? createHashRouter : createBrowserRouter)(routes(config)));
  return (
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <AuthProvider config={config}>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
