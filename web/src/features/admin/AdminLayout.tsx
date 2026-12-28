import { Link, Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { usePermissions } from '../../perm/permissions';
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
  return (
    <div className="area">
      <SubNav label={t('admin.sections')} items={[{ to: '/admin', label: t('admin.overview'), end: true }, ...sections.map((s) => ({ to: s.to, label: t(`admin.s.${s.key}`) }))]} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

export function AdminHome() {
  const { t } = useTranslation();
  const sections = useAdminSections();
  return (
    <>
      <PageHeader title={t('nav.admin')} intro={t('admin.intro')} />
      <div className="cards">
        {sections.map((s) => (
          <Link key={s.key} to={s.to} className="card-link">
            <b>{t(`admin.s.${s.key}`)}</b>
            <span>{t(`admin.d.${s.key}`)}</span>
          </Link>
        ))}
      </div>
    </>
  );
}
