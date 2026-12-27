import { Link, useLocation, useRouteError } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ALL_NAV } from '../shell/nav';
import { Empty } from '../ui/States';

/** Routes for screens built in later milestones: say so plainly instead of a dead link. */
export function ComingSoon() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const item = ALL_NAV.filter((n) => n.to !== '/').find((n) => pathname === n.to || pathname.startsWith(`${n.to}/`));
  const area = item ? t(`nav.${item.key}`) : pathname;
  return (
    <>
      <h1 style={{ marginBottom: 8 }}>{area}</h1>
      <Empty title={t('soon.title', { area })} body={t('soon.body', { milestone: item?.milestone ?? 'F2' })} action={<Link to="/">{t('error.goHome')}</Link>} />
    </>
  );
}

export function NotFound() {
  const { t } = useTranslation();
  return <Empty title={t('error.notFoundTitle')} body={t('error.notFoundBody')} action={<Link to="/">{t('error.goHome')}</Link>} />;
}

/** Shown instead of a blank page if a screen fails while drawing; the details go to the console, not the page. */
export function RouteError() {
  const { t } = useTranslation();
  const err = useRouteError();
  console.error(err);
  return (
    <main id="main" style={{ maxWidth: 640, margin: '10vh auto', padding: 24 }}>
      <Empty title={t('error.crashTitle')} body={t('error.crashBody')} action={<a href="/">{t('error.goHome')}</a>} />
    </main>
  );
}
