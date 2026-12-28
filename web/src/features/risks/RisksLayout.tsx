import { Outlet } from 'react-router';
import { useTranslation } from 'react-i18next';
import { usePermissions } from '../../perm/permissions';
import { SubNav } from '../../ui/Page';

/** The risk area: register, assessments, appetite, actions and indicators, each shown to those who can open it. */
export function RisksLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/risks', label: t('risk.nav.register'), end: true, show: p.can('RISK', 'DISPLAY') },
    { to: '/risks/assessments', label: t('risk.nav.assessments'), show: p.can('RISK_ASSESSMENT', 'DISPLAY') || p.can('RISK_ASSESSMENT', 'CREATE') },
    { to: '/risks/appetite', label: t('risk.nav.appetite'), show: p.can('APPETITE', 'DISPLAY') },
    { to: '/risks/actions', label: t('risk.nav.actions'), show: p.can('ACTION_PLAN', 'DISPLAY') },
    { to: '/risks/indicators', label: t('risk.nav.indicators'), show: p.can('INDICATOR', 'DISPLAY') || p.can('INDICATOR', 'CAPTURE') },
    { to: '/risks/graph', label: t('risk.nav.graph'), show: p.can('RISK', 'DISPLAY') },
    { to: '/risks/concentration', label: t('risk.nav.concentration'), show: p.can('RISK', 'DISPLAY') },
    { to: '/risks/emerging', label: t('risk.nav.emerging'), show: p.can('EMERGING_RISK', 'DISPLAY') },
    { to: '/risks/signals', label: t('risk.nav.signals'), show: p.can('EMERGING_RISK', 'DISPLAY') },
  ].filter((i) => i.show);
  return (
    <div className="area">
      <SubNav label={t('risk.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}
