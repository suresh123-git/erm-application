import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/AuthProvider';
import { useInbox, useMe, useRiskOwnerDashboard } from '../api/queries';
import { useNotifications } from '../api/admin-queries';
import { usePermissions } from '../perm/permissions';
import { useTheme, type ThemePreference } from '../theme/theme';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Menu } from '../ui/Misc';
import { Icon, Mark } from './icons';
import { ALL_NAV, grouped, navFor, type NavItem } from './nav';
import { SearchBox } from './SearchBox';
import { ServiceBanner } from './ServiceBanner';
import './shell.css';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

/** App shell (UFN-03): navigation rail, search, account menu, service banner and the page outlet. */
export function AppShell() {
  const { t } = useTranslation();
  const auth = useAuth();
  const me = useMe();
  const perms = usePermissions();
  const theme = useTheme();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  // R1: the rail can shrink to icons; the choice is kept per browser.
  const [narrow, setNarrow] = useState(() => {
    try {
      return localStorage.getItem('erm.rail') === 'narrow';
    } catch {
      return false;
    }
  });
  const toggleRail = () =>
    setNarrow((n) => {
      try {
        localStorage.setItem('erm.rail', n ? 'wide' : 'narrow');
      } catch {
        /* storage off: keep it for this visit only */
      }
      return !n;
    });
  const work = useRiskOwnerDashboard();
  const inbox = useInbox();
  const notes = useNotifications();
  const unread = notes.data?.items.filter((n) => !n.readAt).length ?? 0;
  const userId = me.data?.user.id ?? null;

  useEffect(() => theme.bindUser(userId), [userId, theme.bindUser]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setNavOpen(false), [location.pathname]);

  const visible = (items: NavItem[]) => items.filter((i) => i.anyOf.length === 0 || i.anyOf.some(([o, a]) => perms.can(o, a)));
  // Same sources as Home's "Needs you": open approval steps plus overdue actions.
  const waiting = (inbox.data?.approvals.length ?? 0) + (work.data?.actions.filter((a) => a.overdue).length ?? 0);
  const name = me.data?.user.name ?? '';

  const link = (i: NavItem) => (
    <NavLink key={i.key} to={i.to} end={i.to === '/'} className="rail__link" title={narrow ? t(`nav.${i.key}`) : undefined}>
      {i.icon && <Icon name={i.icon} />}
      <span className="rail__label">{t(`nav.${i.key}`)}</span>
      {i.key === 'myWork' && waiting > 0 && (
        <span className="rail__badge">
          {waiting}
          <span className="visually-hidden"> {t('app.waiting', { count: waiting })}</span>
        </span>
      )}
    </NavLink>
  );
  const here = navFor(location.pathname);

  const themes: ThemePreference[] = ['light', 'dark', 'system'];

  return (
    <div className="shell" data-nav={navOpen ? 'open' : 'closed'} data-rail={narrow ? 'narrow' : 'wide'}>
      <a className="skip-link" href="#content">
        {t('app.skip')}
      </a>
      <nav className="rail" aria-label={t('app.mainNav')} id="main-nav">
        <div className="rail__brand">
          <Mark />
          <span className="rail__label">Meridian</span>
          <button type="button" className="rail__toggle" onClick={toggleRail} aria-pressed={narrow} aria-label={narrow ? t('app.expandNav') : t('app.collapseNav')}>
            <Icon name={narrow ? 'expand' : 'collapse'} size={16} />
          </button>
        </div>
        <div className="rail__scroll">
          {grouped(visible(ALL_NAV)).map((g) => (
            <div key={g.group} className="rail__section" role="group" aria-labelledby={`nav-${g.group}`}>
              <div className="rail__group" id={`nav-${g.group}`}>
                {t(`app.group.${g.group}`)}
              </div>
              {g.items.map((i) => link(i))}
            </div>
          ))}
        </div>
        <div className="rail__foot">
          <Menu
            placement="up"
            button={
              <span className="who">
                <span className="visually-hidden">{t('user.menuLead')}</span>{' '}
                <span className="who__avatar" aria-hidden="true">
                  {initials(name) || '·'}
                </span>
                <span className="who__text">
                  <b>{name}</b> {me.data?.tenant.name}
                </span>
              </span>
            }
          >
            {(close) => (
              <>
                <div className="menu__group" id="theme-label">
                  {t('user.theme')}
                </div>
                <div className="seg" role="group" aria-labelledby="theme-label">
                  {themes.map((p) => (
                    <button key={p} type="button" aria-pressed={theme.preference === p} onClick={() => theme.setPreference(p)}>
                      {t(`user.theme${p[0]!.toUpperCase()}${p.slice(1)}`)}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="menu__item"
                  onClick={() => {
                    close();
                    void auth.signOut();
                  }}
                >
                  {t('user.signOut')}
                </button>
              </>
            )}
          </Menu>
        </div>
      </nav>
      <div className="main">
        <ServiceBanner />
        <header className="topbar">
          <Button className="topbar__menu" size="small" aria-expanded={navOpen} aria-controls="main-nav" onClick={() => setNavOpen((o) => !o)}>
            <Icon name="menu" />
            <span className="visually-hidden">{navOpen ? t('nav.closeMenu') : t('nav.openMenu')}</span>
          </Button>
          {here && here.to !== '/' && (
            <nav aria-label={t('app.breadcrumb')} className="crumbs">
              <span>{t(`app.group.${here.group}`)}</span>
              <span aria-hidden="true">/</span>
              <Link to={here.to} aria-current={location.pathname === here.to ? 'page' : undefined}>
                {t(`nav.${here.key}`)}
              </Link>
            </nav>
          )}
          <SearchBox />
          {me.data?.tenant.kind === 'sandbox' && (
            <Link to="/admin/promotions" className="sandbox-mark" title={t('ent.sandboxMarkHint')}>
              {t('ent.sandboxMark')}
            </Link>
          )}
          <Link to="/notifications" className="bell" aria-label={unread ? t('notif.bellUnread', { count: unread }) : t('notif.bell')}>
            <Icon name="bell" size={20} />
            {unread > 0 && (
              <span className="bell__dot" aria-hidden="true" data-count={unread > 9 ? '9+' : String(unread)} />
            )}
          </Link>
        </header>
        <main id="content" className="content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
      <Dialog
        open={auth.expired}
        title={t('signin.expiredTitle')}
        onClose={() => {}}
        footer={
          auth.mode === 'dev' ? (
            <Button variant="primary" onClick={() => void auth.signOut()}>
              {t('signin.again')}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void auth.signIn()}>
              {t('signin.again')}
            </Button>
          )
        }
      >
        <p>{t('signin.expiredBody')}</p>
      </Dialog>
    </div>
  );
}
