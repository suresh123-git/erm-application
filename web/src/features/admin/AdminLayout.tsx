import { useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { usePermissions } from '../../perm/permissions';
import { useAdminSummary, useConfigChanges, type AdminSummary } from '../../api/admin-queries';
import { useFormat } from '../../lib/format';
import { Icon, type IconName } from '../../shell/icons';
import { PageHeader, SubNav } from '../../ui/Page';

/** Administration sections, each shown only to people who can open it. */
export const ADMIN_SECTIONS: { key: string; to: string; anyOf: [string, string][] }[] = [
  { key: 'people', to: '/admin/people', anyOf: [['IAM_USER', 'DISPLAY']] },
  { key: 'roles', to: '/admin/roles', anyOf: [['IAM_ROLE', 'DISPLAY']] },
  { key: 'org', to: '/admin/organisation', anyOf: [['ORG_UNIT', 'CREATE'], ['ORG_UNIT', 'CHANGE']] },
  { key: 'objectives', to: '/admin/objectives', anyOf: [['OBJECTIVE', 'CHANGE']] },
  { key: 'categories', to: '/admin/categories', anyOf: [['CONFIG', 'DISPLAY']] },
  { key: 'scoring', to: '/admin/scoring', anyOf: [['CONFIG', 'DISPLAY']] },
  { key: 'fields', to: '/admin/fields', anyOf: [['CONFIG', 'DISPLAY']] },
  { key: 'settings', to: '/admin/settings', anyOf: [['TENANT', 'CHANGE'], ['CONFIG', 'DISPLAY']] },
  { key: 'workflows', to: '/admin/workflows', anyOf: [['WORKFLOW', 'DISPLAY']] },
  { key: 'signin', to: '/admin/sign-in', anyOf: [['TENANT', 'SECURITY'], ['IAM_USER', 'PROVISION']] },
  { key: 'integrations', to: '/admin/integrations', anyOf: [['INTEGRATION', 'DISPLAY']] },
  { key: 'security', to: '/admin/security', anyOf: [['SECURITY_EVENT', 'DISPLAY'], ['AUDIT_LOG', 'DISPLAY']] },
  { key: 'data', to: '/admin/data', anyOf: [['TENANT', 'EXPORT'], ['CONFIG', 'TRANSPORT'], ['EVIDENCE', 'LEGAL_HOLD']] },
  { key: 'ai', to: '/admin/ai', anyOf: [['AI', 'CONFIGURE'], ['AI', 'LOGS']] },
  { key: 'keys', to: '/admin/keys', anyOf: [['TENANT_KEY', 'DISPLAY']] },
  { key: 'promotions', to: '/admin/promotions', anyOf: [['CONFIG', 'TRANSPORT']] },
];

export function useAdminSections() {
  const p = usePermissions();
  return ADMIN_SECTIONS.filter((s) => s.anyOf.some(([o, a]) => p.can(o, a)));
}

export function AdminLayout() {
  const { t } = useTranslation();
  const sections = useAdminSections();
  const onOverview = useLocation().pathname.replace(/\/$/, '') === '/admin';
  // The overview is its own map of the sections, so the list beside it would only repeat it.
  if (onOverview) return <Outlet />;
  return (
    <div className="area area--list">
      <SubNav label={t('admin.sections')} items={[{ to: '/admin', label: t('admin.overview'), end: true }, ...sections.map((s) => ({ to: s.to, label: t(`admin.s.${s.key}`) }))]} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

/** R1: sections grouped by purpose, each with an icon and, where the summary has it, one real fact. */
const GROUPS: { key: string; sections: string[] }[] = [
  { key: 'access', sections: ['people', 'roles', 'signin'] },
  { key: 'setup', sections: ['org', 'objectives', 'categories', 'scoring', 'fields', 'workflows'] },
  { key: 'platform', sections: ['settings', 'integrations', 'ai'] },
  { key: 'securityData', sections: ['security', 'data', 'keys', 'promotions'] },
];
const ICON: Record<string, IconName> = {
  people: 'people', roles: 'roles', signin: 'signin', org: 'org', objectives: 'objectives', categories: 'categories', scoring: 'scoring',
  fields: 'fields', settings: 'admin', workflows: 'workflows', integrations: 'integrations', ai: 'ai', security: 'security', data: 'data',
  keys: 'keys', promotions: 'promote',
};

function factFor(key: string, s: AdminSummary | undefined, t: TFunction): string | null {
  if (!s) return null;
  switch (key) {
    case 'people':
      return s.members ? t('admin.fact.people', { count: s.members.active }) : null;
    case 'roles':
      return s.roles != null ? t('admin.fact.roles', { count: s.roles }) : null;
    case 'org':
      return s.orgUnits != null ? t('admin.fact.org', { count: s.orgUnits }) : null;
    case 'objectives':
      return s.objectives == null ? null : s.objectives === 0 ? t('admin.fact.noneYet') : t('admin.fact.objectives', { count: s.objectives });
    case 'categories':
      return s.riskCategories ? t('admin.fact.categories', { count: s.riskCategories.total }) : null;
    case 'scoring':
      return s.visible.includes('scoring') ? (s.scoring ? t('admin.fact.scoring', { version: s.scoring.version }) : t('admin.fact.noScoring')) : null;
    case 'workflows':
      return s.workflows != null ? t('admin.fact.workflows', { count: s.workflows }) : null;
    default:
      return null;
  }
}

/** Field names as plain words: aiMonthlyTokenLimit → "AI monthly token limit". Ids and versions aren't worth naming. */
function words(fields: string[]): string[] {
  return fields
    .filter((x) => !/^(id|version|tenantId|updatedAt|createdAt|updatedBy|createdBy)$/.test(x))
    .map((x) => x.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^ai\b/, 'AI').replace(/\barn\b/, 'ARN').replace(/\bsaml\b/, 'SAML'));
}

export function AdminHome() {
  const { t } = useTranslation();
  const f = useFormat();
  const sections = useAdminSections();
  const p = usePermissions();
  const summary = useAdminSummary();
  const s = summary.data;
  const canAudit = p.can('AUDIT_LOG', 'DISPLAY');
  const changes = useConfigChanges(canAudit);
  const [find, setFind] = useState('');
  const open = new Set(sections.map((x) => x.key));
  const needle = find.trim().toLowerCase();
  const matches = (key: string) => !needle || `${t(`admin.s.${key}`)} ${t(`admin.d.${key}`)}`.toLowerCase().includes(needle);
  const groups = GROUPS.map((g) => ({ ...g, sections: g.sections.filter((k) => open.has(k) && matches(k)) })).filter((g) => g.sections.length > 0);
  const to = (key: string) => ADMIN_SECTIONS.find((x) => x.key === key)!.to;
  const facts: { key: string; label: string; value: string; note: string }[] = [];
  if (s?.members) facts.push({ key: 'people', label: t('admin.glance.members'), value: String(s.members.active), note: t('admin.glance.membersNote', { count: s.members.total }) });
  if (s?.roles != null) facts.push({ key: 'roles', label: t('admin.glance.roles'), value: String(s.roles), note: t('admin.glance.rolesNote') });
  if (s?.riskCategories) facts.push({ key: 'categories', label: t('admin.glance.categories'), value: String(s.riskCategories.total), note: t('admin.glance.categoriesNote', { count: s.riskCategories.topLevel }) });
  if (s?.visible.includes('scoring'))
    facts.push({
      key: 'scoring',
      label: t('admin.glance.scoring'),
      value: s.scoring ? t('admin.glance.version', { version: s.scoring.version }) : t('admin.glance.none'),
      note: s.scoring ? (s.scoring.effectiveFrom ? t('admin.glance.since', { date: f.shortDate(s.scoring.effectiveFrom) }) : s.scoring.name) : t('admin.glance.noScoringNote'),
    });
  if (s?.workflows != null) facts.push({ key: 'workflows', label: t('admin.glance.workflows'), value: String(s.workflows), note: t('admin.glance.workflowsNote') });
  return (
    <div className="admin-home">
      <PageHeader
        title={t('nav.admin')}
        intro={t('admin.intro')}
        actions={
          <>
            <label className="admin-find">
              <Icon name="filter" size={15} />
              <span className="visually-hidden">{t('admin.find')}</span>
              <input type="search" placeholder={t('admin.find')} value={find} onChange={(e) => setFind(e.target.value)} />
            </label>
            {open.has('security') && (
              <Link to="/admin/security" className="btn">
                <Icon name="security" size={16} />
                {t('admin.s.security')}
              </Link>
            )}
          </>
        }
      />
      {facts.length > 0 && (
        <section className="glance" aria-labelledby="glance-h">
          <h2 id="glance-h" className="glance__title">
            {t('admin.glance.title')}
          </h2>
          <dl className="glance__facts">
            {facts.map((x) => (
              <div key={x.key}>
                <dt>{x.label}</dt>
                <dd className="glance__value">
                  <Link to={to(x.key)} aria-label={t('admin.glance.open', { value: x.value, label: x.label, section: t(`admin.s.${x.key}`) })}>
                    {x.value}
                  </Link>
                </dd>
                <dd className="glance__note">{x.note}</dd>
              </div>
            ))}
          </dl>
          {s?.objectives === 0 && open.has('objectives') && (
            <p className="glance__notice">
              <Icon name="info" size={16} />
              <b>{t('admin.glance.notSetUp')}</b> {t('admin.glance.noObjectives')}{' '}
              <Link to="/admin/objectives">{t('admin.glance.addObjectives')}</Link>
            </p>
          )}
        </section>
      )}
      {canAudit && (changes.data?.length ?? 0) > 0 && (
        <section className="recent" aria-labelledby="recent-h">
          <div className="recent__head">
            <h2 id="recent-h">{t('admin.recent.title')}</h2>
            <span>{t('admin.recent.from')}</span>
            {open.has('security') && <Link to="/admin/security">{t('admin.recent.open')}</Link>}
          </div>
          <ol className="recent__list">
            {changes.data!.map((c) => (
              <li key={c.id}>
                <time dateTime={c.occurredAt}>{f.dateTime(c.occurredAt)}</time>
                <span>
                  <b>{t('admin.recent.what', { thing: t(`admin.ct.${c.objectType}`, { defaultValue: c.objectType }), action: t(`admin.ca.${c.action}`) })}</b>{' '}
                  {c.action !== 'create' && words(c.fields).length > 0 && (
                    <span className="recent__fields">{t('admin.recent.fields', { list: words(c.fields).slice(0, 4).join(', '), count: words(c.fields).length })}</span>
                  )}
                </span>
                <span className="recent__who">{c.actorName ?? t('admin.recent.system')}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {groups.length === 0 && <p className="admin-none">{t('admin.findNone', { q: find })}</p>}
      {groups.map((g) => (
        <section key={g.key} className="admin-group" aria-labelledby={`ag-${g.key}`}>
          <div className="admin-group__head">
            <h2 id={`ag-${g.key}`}>{t(`admin.g.${g.key}`)}</h2>
            <span>{t(`admin.gd.${g.key}`)}</span>
          </div>
          <div className="navcards">
            {g.sections.map((k) => {
              const fact = factFor(k, s, t);
              return (
                <Link key={k} to={to(k)} className="navcard">
                  <span className="navcard__icon" aria-hidden="true">
                    <Icon name={ICON[k] ?? 'admin'} size={17} />
                  </span>
                  <span className="navcard__body">
                    <b>{t(`admin.s.${k}`)}</b>
                    <span>{t(`admin.d.${k}`)}</span>
                    {fact && <small>{fact}</small>}
                  </span>
                  <span className="navcard__go" aria-hidden="true">
                    <Icon name="chevron" size={16} />
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
