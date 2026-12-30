import { createRequire } from 'node:module';
import { appendFileSync, readFileSync } from 'node:fs';
import { apiAs, expect, sandbox, test, type OperatorPerson, type Person } from './fixtures';

/**
 * Accessibility audit in a real browser (ULV-02): every main screen, as the person who uses it,
 * in both themes, with axe-core's WCAG 2.2 AA rules including colour contrast (which jsdom can't check).
 */
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const SCREENS: [Person, string][] = [
  ['riskManager', '/'],
  ['riskManager', '/work'],
  ['riskManager', '/notifications'],
  ['riskManager', '/risks'],
  ['riskManager', '/risks/new'],
  ['riskManager', '/risks/assessments'],
  ['riskManager', '/risks/appetite'],
  ['riskManager', '/risks/actions'],
  ['riskManager', '/risks/indicators'],
  ['admin', '/controls'],
  ['admin', '/controls/matrix'],
  ['compliance', '/controls/tests'],
  ['compliance', '/compliance'],
  ['compliance', '/compliance/evidence'],
  ['employee', '/events/report'],
  ['riskManager', '/events/incidents'],
  ['riskManager', '/events/issues'],
  ['riskManager', '/events/losses'],
  ['riskManager', '/events/regulator-rules'],
  ['cro', '/reports/dashboards'],
  ['cro', '/reports/heatmap'],
  ['cro', '/reports/board-packs'],
  ['cro', '/reports/exports'],
  ['admin', '/import'],
  ['admin', '/admin/people'],
  ['admin', '/admin/roles'],
  ['admin', '/admin/organisation'],
  ['admin', '/admin/scoring'],
  ['admin', '/admin/security'],
  ['admin', '/admin/workflows'],
  ['employee', '/events/mine'],
  ['board', '/reports/board-packs'],
  ['tprm', '/vendors'],
  ['tprm', '/vendors/assessments'],
  ['tprm', '/vendors/questionnaires'],
  ['tprm', '/vendors/outsourcing-register'],
  ['bcm', '/continuity'],
  ['bcm', '/continuity/processes'],
  ['bcm', '/continuity/plans'],
  ['bcm', '/continuity/plans/new'],
  ['bcm', '/continuity/exercises'],
  ['security', '/cyber'],
  ['security', '/cyber/findings'],
  ['security', '/cyber/assets'],
  ['cro', '/cyber/exposure'],
  ['employee', '/vendor'],
  ['cae', '/audit'],
  ['cae', '/audit/universe'],
  ['cae', '/audit/plans'],
  ['cae', '/audit/access'],
  ['policyMgr', '/policies'],
  ['policyMgr', '/policies/campaigns'],
  ['compliance', '/policies/coverage'],
  ['employee', '/policies'],
  ['employee', '/policies/confirm'],
  ['finOwner', '/work?tab=governance'],
  ['riskManager', '/quantification'],
  ['riskManager', '/quantification/portfolios'],
  ['auditor', '/quantification/model'],
  ['riskManager', '/risks/graph'],
  ['riskManager', '/risks/concentration'],
  ['riskManager', '/reports/designer'],
  ['riskManager', '/reports/saved'],
  ['riskManager', '/reports/trends'],
  ['riskManager', '/reports/data'],
  ['compliance', '/regulatory'],
  ['compliance', '/regulatory/feeds'],
  ['riskManager', '/risks/emerging'],
  ['riskManager', '/risks/signals'],
  ['riskManager', '/ai-governance'],
  ['admin', '/admin/ai'],
  ['auditor', '/admin/ai/calls'],
  ['cro', '/reports/narratives'],
  ['riskManager', '/work?tab=ai'],
  ['projectMgr', '/projects'],
  ['projectMgr', '/projects/programs'],
  ['riskManager', '/projects/escalations'],
  ['esgMgr', '/esg'],
  ['esgMgr', '/esg/brsr'],
  ['esgMgr', '/esg/collection'],
  ['esgMgr', '/esg/review'],
  ['esgMgr', '/esg/metrics'],
  ['riskManager', '/esg/climate'],
  ['itOwner', '/work?tab=esg'],
  ['finOwner', '/work?tab=projects'],
  ['admin', '/admin/keys'],
  ['admin2', '/admin/promotions'],
  ['sbxAdmin', '/admin/promotions'],
];

interface Violation {
  id: string;
  impact: string | null;
  help: string;
  nodes: { target: string[]; failureSummary?: string }[];
}


async function audit(page: import('@playwright/test').Page, label: string, theme: string) {
  // Through the devtools channel, not a script tag, so the page's content security policy stays as it ships.
  await page.evaluate(axeSource);
  const violations = (await page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: unknown[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      resultTypes: ['violations'],
    });
    return r.violations;
  })) as Violation[];
  if (process.env.A11Y_LOG) for (const v of violations) for (const n of v.nodes) appendFileSync(process.env.A11Y_LOG, `${JSON.stringify({ theme, path: label, rule: v.id, target: n.target.join(' '), why: n.failureSummary?.split('\n').slice(1).join(' ') })}\n`);
  const report = violations.map((v) => `${v.impact} ${v.id}: ${v.help}\n${v.nodes.slice(0, 5).map((n) => `   ${n.target.join(' ')} — ${n.failureSummary?.split('\n').slice(1).join(' ')}`).join('\n')}`);
  expect(report, `accessibility problems on ${label} (${theme})`).toEqual([]);
}

async function open(as: (who: Person) => Promise<import('@playwright/test').Page>, who: Person, path: string, theme: string) {
  const page = await as(who);
  const userId = sandbox().users[who]?.id;
  await page.addInitScript(
    ([t, key]) => {
      try {
        localStorage.setItem('erm.theme', t);
        if (key) localStorage.setItem(key, t);
      } catch {
        /* storage blocked */
      }
    },
    [theme, userId ? `erm.theme.${userId}` : ''] as const,
  );
  await page.goto(path);
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  return page;
}

/** Record pages (first record of each kind in the sandbox), optionally with a dialog open. */
/** `via` + `pick` reach records with no list of their own: open each listed record and take an id from it. */
const DETAILS: { who: Person; list: string; to: (id: string) => string; dialog?: string; tab?: string; via?: (id: string) => string; pick?: (body: any) => string | undefined }[] = [
  { who: 'riskManager', list: '/v1/risks?limit=1', to: (id) => `/risks/${id}` },
  { who: 'riskManager', list: '/v1/risks?limit=1', to: (id) => `/risks/${id}/edit` },
  { who: 'admin', list: '/v1/controls?limit=1', to: (id) => `/controls/${id}`, dialog: 'Attest' },
  { who: 'compliance', list: '/v1/control-tests?limit=1', to: (id) => `/controls/tests/${id}` },
  { who: 'compliance', list: '/v1/frameworks', to: (id) => `/compliance/frameworks/${id}` },
  { who: 'riskManager', list: '/v1/incidents?limit=1', to: (id) => `/events/incidents/${id}` },
  { who: 'riskManager', list: '/v1/issues?limit=1', to: (id) => `/events/issues/${id}` },
  { who: 'cro', list: '/v1/board-packs', to: (id) => `/reports/board-packs/${id}` },
  { who: 'admin', list: '/v1/roles', to: (id) => `/admin/roles/${id}` },
  { who: 'tprm', list: '/v1/vendors', to: (id) => `/vendors/${id}`, dialog: 'Add service' },
  { who: 'tprm', list: '/v1/vendor-assessments?status=completed', to: (id) => `/vendors/assessments/${id}` },
  { who: 'tprm', list: '/v1/questionnaires', to: (id) => `/vendors/questionnaires/${id}` },
  { who: 'bcm', list: '/v1/processes', to: (id) => `/continuity/processes/${id}`, dialog: 'Add a dependency' },
  { who: 'bcm', list: '/v1/processes', to: (id) => `/continuity/processes/${id}/bia` },
  { who: 'bcm', list: '/v1/continuity-plans', to: (id) => `/continuity/plans/${id}` },
  { who: 'bcm', list: '/v1/bcm-exercises', to: (id) => `/continuity/exercises/${id}` },
  { who: 'security', list: '/v1/assets', to: (id) => `/cyber/assets/${id}` },
  { who: 'security', list: '/v1/security-findings', to: (id) => `/cyber/findings/${id}`, dialog: 'Decide' },
  { who: 'cae', list: '/v1/audit-universe', to: (id) => `/audit/universe/${id}`, dialog: 'Link a record' },
  { who: 'cae', list: '/v1/audit-plans', to: (id) => `/audit/plans/${id}` },
  { who: 'cae', list: '/v1/audit-engagements', to: (id) => `/audit/engagements/${id}` },
  { who: 'cae', list: '/v1/audit-engagements', to: (id) => `/audit/engagements/${id}/report` },
  { who: 'finOwner', list: '/v1/audit-findings/awaiting-my-response', to: (id) => `/audit/findings/${id}` },
  { who: 'cae', list: '/v1/audit-access-grants', to: () => '/audit/access', dialog: 'Give access' },
  { who: 'policyMgr', list: '/v1/policies', to: (id) => `/policies/${id}`, dialog: 'Record a review' },
  { who: 'policyMgr', list: '/v1/attestation-campaigns', to: (id) => `/policies/campaigns/${id}` },
  { who: 'intAuditor', list: '/v1/audit-engagements', via: (id) => `/v1/audit-engagements/${id}`, pick: (e) => e.workpapers?.[0]?.id, to: (id) => `/audit/workpapers/${id}` },
  { who: 'policyMgr', list: '/v1/policies', via: (id) => `/v1/policies/${id}`, pick: (p) => p.versions?.[0]?.id, to: (id) => `/policies/versions/${id}` },
  { who: 'riskManager', list: '/v1/quant/scenarios', to: (id) => `/quantification/scenarios/${id}`, dialog: 'Run simulation' },
  { who: 'cro', list: '/v1/quant/scenarios', to: (id) => `/quantification/scenarios/${id}` },
  { who: 'riskManager', list: '/v1/quant/portfolios', to: (id) => `/quantification/portfolios/${id}` },
  { who: 'riskManager', list: '/v1/analytics/reports', to: (id) => `/reports/saved/${id}` },
  { who: 'riskManager', list: '/v1/risks?q=fraud&limit=1', to: (id) => `/risks/${id}`, tab: 'Bow-tie' },
  { who: 'riskManager', list: '/v1/risks?q=ransomware&limit=1', to: (id) => `/risks/${id}`, tab: 'Related risks' },
  { who: 'riskManager', list: '/v1/risks?q=fraud&limit=1', to: (id) => `/risks/${id}`, tab: 'Loss estimates' },
  { who: 'compliance', list: '/v1/reg-changes?status=new', to: (id) => `/regulatory/${id}`, dialog: 'Assign a reviewer' },
  { who: 'riskManager', list: '/v1/emerging-risks', to: (id) => `/risks/emerging/${id}`, dialog: 'Promote to the register' },
  { who: 'riskManager', list: '/v1/ai-systems', to: (id) => `/ai-governance/${id}` },
  { who: 'cro', list: '/v1/ai-systems', via: (id) => `/v1/ai-systems/${id}`, pick: (s) => s.assessments?.[0]?.id, to: (id) => `/ai-governance/assessments/${id}` },
  { who: 'auditor', list: '/v1/ai/calls', to: (id) => `/admin/ai/calls/${id}` },
  { who: 'projectMgr', list: '/v1/projects', to: (id) => `/projects/${id}`, dialog: 'Add a risk' },
  { who: 'projectMgr', list: '/v1/programs', to: (id) => `/projects/programs/${id}` },
  { who: 'projectMgr', list: '/v1/project-risks?minScore=10', to: (id) => `/projects/risks/${id}` },
  { who: 'riskManager', list: '/v1/project-escalations?status=pending', to: (id) => `/projects/escalations/${id}`, dialog: 'Decide' },
  { who: 'finOwner', list: '/v1/me/esg-values', to: (id) => `/esg/values/${id}` },
  { who: 'admin2', list: '/v1/config/promotions', to: (id) => `/admin/promotions/${id}` },
];

// The operator console (F11): its own session, so each page is opened as an operator.
const OPERATOR_SCREENS: [OperatorPerson, string][] = [
  ['opAdmin', '/operator'],
  ['opViewer', '/operator/databases'],
  ['opViewer', '/operator/dr'],
  ['opViewer', '/operator/jobs'],
  ['opAdmin', '/operator/operators'],
  ['opAdmin', '/operator/audit'],
];

for (const theme of ['light', 'dark'] as const)
  test.describe(`${theme} theme`, () => {
    for (const [who, path] of OPERATOR_SCREENS)
      test(`${path} as ${who}`, async ({ asOperator }) => {
        const page = await open(asOperator as never, who as never, path, theme);
        await audit(page, path, theme);
      });
    test('/operator/tenants/:id with Suspend open as opOperator', async ({ asOperator }) => {
      const page = await open(asOperator as never, 'opOperator' as never, '/operator', theme);
      await page.getByRole('main').getByRole('table').getByRole('link').first().click();
      await page.getByRole('button', { name: 'Suspend', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
      await audit(page, '/operator/tenants/:id (Suspend)', theme);
    });
    // Signed-out screens (ADR-136): no session, so a fresh page in the chosen theme.
    for (const path of ['/signin', '/signin?reason=expired', '/signed-out'])
      test(`${path} signed out`, async ({ page }) => {
        await page.addInitScript((t) => {
          try {
            localStorage.setItem('erm.theme', t);
          } catch {
            /* storage blocked */
          }
        }, theme);
        await page.goto(path);
        await expect(page.locator('main h1').first()).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await audit(page, path, theme);
      });
    for (const [who, path] of SCREENS)
      test(`${path} as ${who}`, async ({ as }) => {
        const page = await open(as, who, path, theme);
        await audit(page, path, theme);
      });
    for (const d of DETAILS)
      test(`${d.to(':id')}${d.tab ? ` (${d.tab} tab)` : ''}${d.dialog ? ` with ${d.dialog} open` : ''} as ${d.who}`, async ({ as }) => {
        const res = await apiAs(d.who, 'GET', d.list);
        const items = (Array.isArray(res.body) ? res.body : res.body?.items ?? []) as { id: string }[];
        let id = items[0]?.id;
        if (d.via && d.pick) {
          id = undefined;
          for (const it of items) if ((id = d.pick((await apiAs(d.who, 'GET', d.via(it.id))).body))) break;
        }
        test.skip(!id, 'no record of this kind in the sandbox yet');
        const page = await open(as, d.who, d.to(id!), theme);
        if (d.tab) {
          await page.getByRole('tab', { name: d.tab, exact: true }).click();
          await page.waitForLoadState('networkidle');
        }
        if (d.dialog) {
          await page.getByRole('button', { name: d.dialog, exact: true }).first().click();
          await expect(page.getByRole('dialog')).toBeVisible();
          // Let the opening fade finish, or contrast is measured on half-faded text.
          await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
        }
        await audit(page, d.to(':id') + (d.tab ? ` [${d.tab}]` : '') + (d.dialog ? ` (${d.dialog})` : ''), theme);
      });
  });
