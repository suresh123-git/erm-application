import { useEffect, useState, type ReactNode } from 'react';
import { Link, Outlet, useNavigate, useParams } from 'react-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ApiProblem } from '../../api/problem';
import type { AppConfig } from '../../auth/config';
import { makeFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Mark } from '../../shell/icons';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import {
  ok,
  opPatch,
  opPost,
  opVerify,
  useAudit,
  useDatabases,
  useDr,
  useDrills,
  useHealth,
  useJobs,
  useMe,
  useMoves,
  useOperators,
  useTenants,
  type AuditEntry,
  type Me,
  type Operator,
  type OperatorRole,
  type TenantRow,
} from './queries';
import { OperatorSessionProvider, useOperatorSession } from './session';

const ROLES: OperatorRole[] = ['viewer', 'operator', 'admin'];
// Platform times are shown in India Standard Time: the console belongs to no tenant, so there is no tenant time zone.
const IST = makeFormat('Asia/Kolkata');
const useFormat = () => IST;
const atLeast = (me: Me | undefined, need: OperatorRole) => !!me && ROLES.indexOf(me.role) >= ROLES.indexOf(need);

function statusTone(s: string) {
  return s === 'active' ? 'low' : s === 'suspended' ? 'high' : s === 'closed' ? 'neutral' : 'medium';
}
function Chip({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={`chip chip--${tone}`}>
      <span className="chip__dot" aria-hidden="true" />
      {children}
    </span>
  );
}
const duration = (s: number | null | undefined) => (s == null ? '—' : s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.round((s / 3600) * 10) / 10} h`);

/** The operator console (UPL-01..04): its own session, its own shell, never the staff sign-in. */
export function OperatorRoot({ config }: { config: AppConfig }) {
  return (
    <OperatorSessionProvider config={config}>
      <Gate />
    </OperatorSessionProvider>
  );
}

export function OperatorCallbackPage({ config }: { config: AppConfig }) {
  return (
    <OperatorSessionProvider config={config}>
      <Callback />
    </OperatorSessionProvider>
  );
}

function Callback() {
  const s = useOperatorSession();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [error, setError] = useState(false);
  useEffect(() => {
    s.completeSignIn().then(
      (to) => navigate(to, { replace: true }),
      () => setError(true),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <main className="op-signin">{error ? <ErrorState error={new Error(t('op.signInFailed'))} /> : <Loading />}</main>;
}

function Gate() {
  const s = useOperatorSession();
  const { t } = useTranslation();
  const me = useMe(s.status === 'signedIn');
  if (s.status === 'loading') return <Loading />;
  if (s.status === 'signedOut') return <SignIn />;
  if (me.isPending) return <Loading />;
  if (me.isError) {
    const code = me.error instanceof ApiProblem ? me.error.body.code : '';
    const key = code === 'mfa_required' ? 'mfa' : code === 'not_an_operator' ? 'notOperator' : code === 'operator_disabled' ? 'disabled' : 'other';
    return (
      <main className="op-signin">
        <Brand />
        <h1>{t(`op.refused.${key}.title`)}</h1>
        <p>{t(`op.refused.${key}.body`)}</p>
        <Button onClick={() => void s.signOut()}>{t('op.signOut')}</Button>
      </main>
    );
  }
  return <Shell me={me.data} />;
}

function Brand() {
  const { t } = useTranslation();
  return (
    <div className="op-brand">
      <Mark />
      <span>{t('op.brand')}</span>
    </div>
  );
}

function SignIn() {
  const s = useOperatorSession();
  const { t } = useTranslation();
  const [token, setToken] = useState('');
  return (
    <main className="op-signin">
      <Brand />
      <h1>{t('op.signInTitle')}</h1>
      <p>{t('op.signInIntro')}</p>
      {s.mode === 'oidc' ? (
        <Button variant="primary" onClick={() => void s.signIn()}>
          {t('op.signIn')}
        </Button>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim()) s.useDevToken(token);
          }}
        >
          <TextAreaField label={t('op.devToken')} hint={t('op.devTokenHint')} rows={4} value={token} onChange={(e) => setToken(e.target.value)} />
          <Button type="submit" variant="primary">
            {t('op.signIn')}
          </Button>
        </form>
      )}
      <p className="small muted">{t('op.notStaff')}</p>
    </main>
  );
}

function Shell({ me }: { me: Me }) {
  const { t } = useTranslation();
  const s = useOperatorSession();
  const health = useHealth();
  return (
    <div className="op-shell">
      <header className="op-bar">
        <Brand />
        <span className="op-bar__who">
          {t('op.signedInAs', { name: me.name, role: t(`op.role.${me.role}`) })}
          <Button size="small" variant="quiet" onClick={() => void s.signOut()}>
            {t('op.signOut')}
          </Button>
        </span>
      </header>
      {s.expired && <Banner tone="critical">{t('op.expired')}</Banner>}
      {health.data && !health.data.ok && <Banner tone="critical">{t('op.unhealthy')}</Banner>}
      {health.data?.platformKeyEnabled && atLeast(me, 'admin') && <Banner>{t('op.keyOn')}</Banner>}
      <div className="area">
        <SubNav
          label={t('op.nav.label')}
          items={[
            { to: '/operator', label: t('op.nav.tenants'), end: true },
            { to: '/operator/databases', label: t('op.nav.databases') },
            { to: '/operator/dr', label: t('op.nav.dr') },
            { to: '/operator/jobs', label: t('op.nav.jobs') },
            ...(atLeast(me, 'admin') ? [{ to: '/operator/operators', label: t('op.nav.operators') }] : []),
            { to: '/operator/audit', label: t('op.nav.audit') },
          ]}
        />
        <main id="main" style={{ minWidth: 0 }}>
          <Outlet context={me} />
        </main>
      </div>
    </div>
  );
}

const useMeNow = () => useMe().data;

/** UPL-01: every tenant, its status, kind, database and size limits. */
export function TenantsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMeNow();
  const q = useTenants();
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [find, setFind] = useState('');
  const [open, setOpen] = useState(false);
  const rows = (q.data ?? []).filter((r) => (!status || r.status === status) && (!kind || r.kind === kind) && (!find || `${r.code} ${r.name}`.toLowerCase().includes(find.toLowerCase())));
  const byId = new Map((q.data ?? []).map((r) => [r.id, r]));
  return (
    <>
      <PageHeader
        title={t('op.tenantsTitle')}
        intro={t('op.tenantsIntro')}
        actions={
          atLeast(me, 'admin') && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              {t('op.newTenant')}
            </Button>
          )
        }
      />
      {q.data && (
        <div className="stats">
          <Stat value={q.data.filter((r) => r.status === 'active' && r.kind === 'production').length} label={t('op.activeProduction')} />
          <Stat value={q.data.filter((r) => r.kind === 'sandbox').length} label={t('op.sandboxes')} />
          <Stat value={q.data.filter((r) => r.status === 'suspended').length} label={t('op.suspended')} tone={q.data.some((r) => r.status === 'suspended') ? 'high' : undefined} />
          <Stat value={q.data.filter((r) => r.moveState).length} label={t('op.moving')} />
        </div>
      )}
      <div className="panel filters">
        <div className="filters__row">
          <TextField filter label={t('op.find')} type="search" value={find} onChange={(e) => setFind(e.target.value)} />
          <SelectField
            filter
            label={t('op.status')}
            placeholder={t('op.any')}
            options={['active', 'suspended', 'closed'].map((s) => ({ value: s, label: t(`op.statusOf.${s}`) }))}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          />
          <SelectField
            filter
            label={t('op.kind')}
            placeholder={t('op.any')}
            options={['production', 'sandbox'].map((s) => ({ value: s, label: t(`op.kindOf.${s}`) }))}
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          />
        </div>
      </div>
      <div className="panel">
        {q.isPending ? (
          <Loading />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : rows.length === 0 ? (
          <Empty title={t('op.noTenants')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('op.tenantsTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '36%' }}>
                    {t('op.tenant')}
                  </th>
                  <th scope="col">{t('op.kind')}</th>
                  <th scope="col">{t('op.status')}</th>
                  <th scope="col">{t('op.database')}</th>
                  <th scope="col">{t('op.created')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/operator/tenants/${r.id}`} style={{ fontWeight: 600 }}>
                        {r.name}
                      </Link>
                      <span className="t__sub num">{r.code}</span>
                    </td>
                    <td>
                      {t(`op.kindOf.${r.kind}`)}
                      {r.parentTenantId && <span className="t__sub">{t('op.copyOf', { code: byId.get(r.parentTenantId)?.code ?? '—' })}</span>}
                    </td>
                    <td>
                      <Chip tone={statusTone(r.status)}>{t(`op.statusOf.${r.status}`, { defaultValue: r.status })}</Chip>
                    </td>
                    <td>
                      <span className="num">{r.dbCluster}</span>
                      {r.moveState && <span className="t__sub">{t('op.moveState', { state: r.moveState })}</span>}
                    </td>
                    <td>{f.shortDate(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {open && <NewTenantDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function NewTenantDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [email, setEmail] = useState('');
  const [admin, setAdmin] = useState('');
  const [shown, setShown] = useState(false);
  const errs = {
    code: /^[a-z0-9][a-z0-9-]{1,39}$/.test(code) ? undefined : t('op.err.code'),
    name: name.trim() ? undefined : t('op.err.required'),
    subject: subject.trim() ? undefined : t('op.err.required'),
    email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) ? undefined : t('op.err.email'),
    admin: admin.trim() ? undefined : t('op.err.required'),
  };
  const m = useApiMutation({
    fn: () => opPost<{ tenant: { id: string } }>('/v1/platform/tenants', { code, name: name.trim(), region: 'in', admin: { idpSubject: subject.trim(), email: email.trim(), name: admin.trim() } }),
    invalidate: [ok.tenants],
    success: t('op.tenantCreated'),
    onDone: (r) => navigate(`/operator/tenants/${r.tenant.id}`),
  });
  return (
    <FormDialog
      open
      title={t('op.newTenant')}
      description={t('op.newTenantIntro')}
      submitLabel={t('op.createTenant')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField label={t('op.code')} required hint={t('op.codeHint')} value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} error={shown ? errs.code : m.fieldErrors.code} />
      <TextField label={t('op.tenantName')} required value={name} onChange={(e) => setName(e.target.value)} error={shown ? errs.name : undefined} />
      <p className="small muted">{t('op.regionNote')}</p>
      <fieldset className="checks">
        <legend className="field__label">{t('op.firstAdmin')}</legend>
        <TextField label={t('op.adminName')} required value={admin} onChange={(e) => setAdmin(e.target.value)} error={shown ? errs.admin : undefined} />
        <TextField label={t('op.adminEmail')} required type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={shown ? errs.email : undefined} />
        <TextField label={t('op.adminSubject')} required hint={t('op.adminSubjectHint')} value={subject} onChange={(e) => setSubject(e.target.value)} error={shown ? errs.subject : undefined} />
      </fieldset>
    </FormDialog>
  );
}

/** UPL-01, UPL-02: one tenant, what may be done to it at this operator's role, its sandboxes, moves and trail. */
export function TenantPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMeNow();
  const q = useTenants();
  const moves = useMoves(id);
  const audit = useAudit({ targetId: id, limit: 50 });
  const [dialog, setDialog] = useState<'' | 'suspend' | 'reactivate' | 'close' | 'limits' | 'sandbox' | 'purge' | 'reseed'>('');
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const x = q.data.find((r) => r.id === id);
  if (!x) return <Empty title={t('op.noSuchTenant')} />;
  const parent = x.parentTenantId ? q.data.find((r) => r.id === x.parentTenantId) : undefined;
  const sandboxes = q.data.filter((r) => r.parentTenantId === x.id);
  const operator = atLeast(me, 'operator');
  const admin = atLeast(me, 'admin');
  return (
    <>
      <PageHeader
        back={<Link to="/operator">{t('op.nav.tenants')}</Link>}
        title={x.name}
        intro={
          <>
            <span className="num">{x.code}</span> · {t(`op.kindOf.${x.kind}`)} · {t(`op.statusOf.${x.status}`, { defaultValue: x.status })}
          </>
        }
        actions={
          <>
            {operator && x.status === 'active' && (
              <Button variant="primary" onClick={() => setDialog('suspend')}>
                {t('op.suspend')}
              </Button>
            )}
            {operator && x.status === 'suspended' && (
              <Button variant="primary" onClick={() => setDialog('reactivate')}>
                {t('op.reactivate')}
              </Button>
            )}
            {operator && x.status !== 'closed' && <Button onClick={() => setDialog('limits')}>{t('op.limits')}</Button>}
            {operator && x.status !== 'closed' && <Button onClick={() => setDialog('reseed')}>{t('op.reseed')}</Button>}
            {admin && x.status !== 'closed' && <Button onClick={() => setDialog('close')}>{t('op.close')}</Button>}
            {admin && x.status === 'closed' && <Button onClick={() => setDialog('purge')}>{t('op.purge')}</Button>}
          </>
        }
      />
      {x.statusReason && x.status !== 'active' && <Banner tone={x.status === 'suspended' ? 'critical' : undefined}>{t('op.reasonBanner', { reason: x.statusReason })}</Banner>}
      {!operator && <p className="small muted">{t('op.viewerNote')}</p>}
      <Facts
        items={[
          [
            t('op.code'),
            <span key="c" className="num">
              {x.code}
            </span>,
          ],
          [t('op.kind'), parent ? <Link to={`/operator/tenants/${parent.id}`}>{t('op.copyOf', { code: parent.code })}</Link> : t(`op.kindOf.${x.kind}`)],
          [t('op.region'), t('op.regionIn')],
          [t('op.database'), <span key="d" className="num">{`${x.dbCluster} (${x.tier})`}</span>],
          [t('op.timeZone'), x.timeZone],
          [t('op.fiscalYear'), t('op.fiscalStarts', { month: new Intl.DateTimeFormat('en-IN', { month: 'long' }).format(new Date(2026, x.fiscalYearStartMonth - 1, 1)) })],
          [t('op.limitsLabel'), limitsText(x, t, f)],
          [t('op.created'), f.dateTime(x.createdAt)],
        ]}
      />
      {x.kind === 'production' && (
        <Section
          title={t('op.sandboxesTitle')}
          actions={
            operator &&
            x.status === 'active' && (
              <Button size="small" onClick={() => setDialog('sandbox')}>
                {t('op.newSandbox')}
              </Button>
            )
          }
        >
          {sandboxes.length === 0 ? (
            <p className="muted">{t('op.noSandboxes')}</p>
          ) : (
            <ul className="plain rows">
              {sandboxes.map((s) => (
                <li key={s.id}>
                  <Link to={`/operator/tenants/${s.id}`}>
                    <span className="num">{s.code}</span>
                  </Link>
                  <span>{t(`op.statusOf.${s.status}`, { defaultValue: s.status })}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      <Section title={t('op.movesTitle')}>
        {moves.isPending ? (
          <Loading lines={2} />
        ) : moves.isError ? (
          <ErrorState error={moves.error} onRetry={() => void moves.refetch()} />
        ) : moves.data.moves.length === 0 ? (
          <p className="muted">{t('op.noMoves', { db: moves.data.dbCluster })}</p>
        ) : (
          <ul className="plain rows">
            {moves.data.moves.map((m) => (
              <li key={m.id}>
                <span>
                  {t('op.moveLine', { from: m.fromCluster, to: m.toCluster })}
                  <span className="t__sub">
                    {t(`op.moveStatus.${m.status}`, { defaultValue: m.status })} · {m.performedBy} · {f.dateTime(m.startedAt)}
                    {m.rowsCopied != null && ` · ${t('op.rowsCopied', { count: m.rowsCopied })}`}
                  </span>
                  {m.error && <span className="t__sub">{m.error}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('op.trailTitle')}>
        {audit.isPending ? (
          <Loading lines={2} />
        ) : audit.isError ? (
          <ErrorState error={audit.error} />
        ) : audit.data.length === 0 ? (
          <p className="muted">{t('op.noTrail')}</p>
        ) : (
          <AuditList rows={audit.data} />
        )}
      </Section>
      {(dialog === 'suspend' || dialog === 'reactivate' || dialog === 'close') && (
        <StatusDialog x={x} to={dialog === 'suspend' ? 'suspended' : dialog === 'close' ? 'closed' : 'active'} onClose={() => setDialog('')} />
      )}
      {dialog === 'limits' && <LimitsDialog x={x} onClose={() => setDialog('')} />}
      {dialog === 'sandbox' && <SandboxDialog x={x} onClose={() => setDialog('')} />}
      {dialog === 'purge' && <PurgeDialog x={x} onClose={() => setDialog('')} />}
      {dialog === 'reseed' && <ReseedDialog x={x} onClose={() => setDialog('')} />}
    </>
  );
}

function limitsText(x: TenantRow, t: TFunction, f: typeof IST) {
  const l = x.limits ?? {};
  const parts = [
    l.requestsPerMinute ? t('op.limitRpm', { n: f.number(l.requestsPerMinute) }) : null,
    l.userRequestsPerMinute ? t('op.limitUserRpm', { n: f.number(l.userRequestsPerMinute) }) : null,
    l.storageBytes ? t('op.limitStorage', { gb: f.number(Math.round((l.storageBytes / 1024 ** 3) * 10) / 10) }) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : t('op.defaultLimits');
}

function StatusDialog({ x, to, onClose }: { x: TenantRow; to: 'active' | 'suspended' | 'closed'; onClose: () => void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState(false);
  const err = reason.trim().length < 5 ? t('op.err.reason') : undefined;
  const m = useApiMutation({
    fn: () => opPost(`/v1/platform/tenants/${x.id}/status`, { status: to, reason: reason.trim() }),
    invalidate: [ok.tenants, ok.audit],
    success: t(`op.statusDone.${to}`, { code: x.code }),
    onDone: onClose,
  });
  const key = to === 'suspended' ? 'suspend' : to === 'closed' ? 'close' : 'reactivate';
  return (
    <FormDialog
      open
      danger={to !== 'active'}
      title={t(`op.${key}Title`, { code: x.code })}
      description={t(`op.${key}Intro`)}
      submitLabel={t(`op.${key}`)}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <TextAreaField label={t('op.reason')} required rows={3} hint={t('op.reasonHint')} value={reason} onChange={(e) => setReason(e.target.value)} error={shown ? err : undefined} />
    </FormDialog>
  );
}

function LimitsDialog({ x, onClose }: { x: TenantRow; onClose: () => void }) {
  const { t } = useTranslation();
  const l = x.limits ?? {};
  const [rpm, setRpm] = useState(l.requestsPerMinute ? String(l.requestsPerMinute) : '');
  const [urpm, setUrpm] = useState(l.userRequestsPerMinute ? String(l.userRequestsPerMinute) : '');
  const [gb, setGb] = useState(l.storageBytes ? String(Math.round((l.storageBytes / 1024 ** 3) * 10) / 10) : '');
  const [shown, setShown] = useState(false);
  const whole = (v: string) => !v || (Number.isInteger(Number(v)) && Number(v) > 0);
  const errs = { rpm: whole(rpm) ? undefined : t('op.err.whole'), urpm: whole(urpm) ? undefined : t('op.err.whole'), gb: !gb || Number(gb) > 0 ? undefined : t('op.err.positive') };
  const body = { ...(rpm ? { requestsPerMinute: Number(rpm) } : {}), ...(urpm ? { userRequestsPerMinute: Number(urpm) } : {}), ...(gb ? { storageBytes: Math.round(Number(gb) * 1024 ** 3) } : {}) };
  const m = useApiMutation({
    fn: () => opPatch(`/v1/platform/tenants/${x.id}/limits`, body),
    invalidate: [ok.tenants, ok.audit],
    success: t('op.limitsSaved'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('op.limitsTitle', { code: x.code })}
      description={t('op.limitsIntro')}
      submitLabel={t('op.saveLimits')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField label={t('op.rpm')} inputMode="numeric" hint={t('op.leaveDefault')} value={rpm} onChange={(e) => setRpm(e.target.value)} error={shown ? errs.rpm : undefined} />
      <TextField label={t('op.userRpm')} inputMode="numeric" hint={t('op.leaveDefault')} value={urpm} onChange={(e) => setUrpm(e.target.value)} error={shown ? errs.urpm : undefined} />
      <TextField label={t('op.storageGb')} inputMode="decimal" hint={t('op.leaveDefault')} value={gb} onChange={(e) => setGb(e.target.value)} error={shown ? errs.gb : undefined} />
    </FormDialog>
  );
}

function SandboxDialog({ x, onClose }: { x: TenantRow; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [code, setCode] = useState(`${x.code}-sbx`.slice(0, 40));
  const [shown, setShown] = useState(false);
  const err = /^[a-z0-9][a-z0-9-]{1,39}$/.test(code) ? undefined : t('op.err.code');
  const m = useApiMutation({
    fn: () => opPost<{ sandbox: { id: string } }>(`/v1/platform/tenants/${x.id}/sandboxes`, { code }),
    invalidate: [ok.tenants, ok.audit],
    success: t('op.sandboxCreated'),
    onDone: (r) => navigate(`/operator/tenants/${r.sandbox.id}`),
  });
  return (
    <FormDialog
      open
      title={t('op.newSandboxTitle', { code: x.code })}
      description={t('op.newSandboxIntro')}
      submitLabel={t('op.createSandbox')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <TextField label={t('op.sandboxCode')} required hint={t('op.codeHint')} value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} error={shown ? err : undefined} />
    </FormDialog>
  );
}

function ReseedDialog({ x, onClose }: { x: TenantRow; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useApiMutation({
    fn: () => opPost(`/v1/platform/tenants/${x.id}/seed`),
    invalidate: [ok.audit],
    success: t('op.reseeded'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('op.reseedTitle', { code: x.code })} submitLabel={t('op.reseed')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <p>{t('op.reseedIntro')}</p>
    </FormDialog>
  );
}

function PurgeDialog({ x, onClose }: { x: TenantRow; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState('');
  const [shown, setShown] = useState(false);
  const err = confirm !== x.code ? t('op.err.confirmCode', { code: x.code }) : undefined;
  const m = useApiMutation({
    fn: () => opPost(`/v1/platform/tenants/${x.id}/purge`, { confirmCode: confirm }),
    invalidate: [ok.tenants, ok.audit],
    success: t('op.purged', { code: x.code }),
    onDone: () => navigate('/operator'),
  });
  return (
    <FormDialog
      open
      danger
      title={t('op.purgeTitle', { code: x.code })}
      description={t('op.purgeIntro')}
      submitLabel={t('op.purgeForever')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <TextField
        label={t('op.typeCode', { code: x.code })}
        required
        spellCheck={false}
        autoComplete="off"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={shown ? err : undefined}
      />
    </FormDialog>
  );
}

/** UPL-02: databases, their health, which tenants live where, and how a move is made. */
export function DatabasesPage() {
  const { t } = useTranslation();
  const q = useDatabases();
  const tenants = useTenants();
  const [copied, setCopied] = useState(false);
  const cmd = 'npm run tenant:move -- move <tenant-id> <database> --by "<your name>"';
  return (
    <>
      <PageHeader title={t('op.databasesTitle')} intro={t('op.databasesIntro')} />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('op.databasesTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '30%' }}>
                    {t('op.database')}
                  </th>
                  <th scope="col">{t('op.health')}</th>
                  <th scope="col">{t('op.tenantsCount')}</th>
                  <th scope="col">{t('op.movingHere')}</th>
                </tr>
              </thead>
              <tbody>
                {q.data.map((d) => (
                  <tr key={d.name}>
                    <td>
                      <span className="num">{d.name}</span>
                      <span className="t__sub">{d.name === 'shared' ? t('op.sharedDb') : t('op.dedicatedDb')}</span>
                    </td>
                    <td>
                      {d.ok === false ? <Chip tone="critical">{t('op.down')}</Chip> : <Chip tone="low">{t('op.up')}</Chip>}
                      {d.error && <span className="t__sub">{d.error}</span>}
                    </td>
                    <td className="num">{d.tenants}</td>
                    <td>
                      {(tenants.data ?? [])
                        .filter((x) => x.moveState && x.dbCluster === d.name)
                        .map((x) => x.code)
                        .join(', ') || <span className="muted">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <Section
        title={t('op.howToMove')}
        actions={
          <Button size="small" onClick={() => void navigator.clipboard?.writeText(cmd).then(() => setCopied(true))}>
            {copied ? t('op.copied') : t('op.copyCommand')}
          </Button>
        }
      >
        <p>{t('op.moveIntro')}</p>
        <pre className="ai-pre" tabIndex={0} aria-label={t('op.howToMove')}>
          {cmd}
        </pre>
        <p className="small muted">{t('op.moveAfter')}</p>
      </Section>
    </>
  );
}

/** UPL-03: recovery targets, the replica and file copies, and every drill. */
export function DrPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const s = useDr();
  const d = useDrills();
  return (
    <>
      <PageHeader title={t('op.drTitle')} intro={t('op.drIntro')} />
      {s.isPending ? (
        <Loading />
      ) : s.isError ? (
        <ErrorState error={s.error} onRetry={() => void s.refetch()} />
      ) : (
        <>
          <div className="stats">
            <Stat value={duration(s.data.targets.rpoSeconds)} label={t('op.rpoTarget')} />
            <Stat value={duration(s.data.targets.rtoSeconds)} label={t('op.rtoTarget')} />
            <Stat
              value={s.data.replica.configured ? duration(s.data.replica.measuredRpoSeconds ?? s.data.replica.lagSeconds ?? null) : '—'}
              label={t('op.measuredRpo')}
              tone={s.data.replica.ok === false ? 'critical' : undefined}
            />
            <Stat value={s.data.drills.filter((x) => x.due).length} label={t('op.drillsDue')} tone={s.data.drills.some((x) => x.due) ? 'high' : undefined} />
          </div>
          <Facts
            items={[
              [t('op.replica'), s.data.replica.configured ? t('op.replicaIn', { region: s.data.replica.region ?? 'ap-south-2' }) : t('op.replicaNone')],
              [
                t('op.files'),
                s.data.files.checked
                  ? s.data.files.ok
                    ? t('op.filesOk', { region: s.data.files.replicationRegion ?? 'ap-south-2' })
                    : t('op.filesBad')
                  : t('op.filesUnchecked', { reason: s.data.files.reason ?? '' }),
              ],
            ]}
          />
          <Section title={t('op.drillKinds')}>
            <ul className="plain rows">
              {s.data.drills.map((x) => (
                <li key={x.kind}>
                  <span>
                    {t(`op.drill.${x.kind}`, { defaultValue: x.kind })}
                    <span className="t__sub">
                      {x.lastRun ? t('op.lastRun', { date: f.date(x.lastRun) }) : t('op.neverRun')}
                      {x.lastPassed && ` · ${t('op.lastPassed', { date: f.date(x.lastPassed) })}`}
                    </span>
                  </span>
                  {x.due ? <Chip tone="high">{t('op.due')}</Chip> : <Chip tone="low">{t('op.upToDate')}</Chip>}
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}
      <Section title={t('op.drillHistory')}>
        <p className="small muted">{t('op.drillHow')}</p>
        {d.isPending ? (
          <Loading lines={2} />
        ) : d.isError ? (
          <ErrorState error={d.error} onRetry={() => void d.refetch()} />
        ) : d.data.length === 0 ? (
          <p className="muted">{t('op.noDrills')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('op.drillHistory')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '30%' }}>
                    {t('op.drillCol')}
                  </th>
                  <th scope="col">{t('op.result')}</th>
                  <th scope="col">{t('op.rpo')}</th>
                  <th scope="col">{t('op.rto')}</th>
                  <th scope="col">{t('op.by')}</th>
                </tr>
              </thead>
              <tbody>
                {d.data.map((x) => (
                  <tr key={x.id}>
                    <td>
                      {t(`op.drill.${x.kind}`, { defaultValue: x.kind })}
                      <span className="t__sub">
                        {t('op.regions', { from: x.sourceRegion, to: x.targetRegion })} · {x.environment} · {f.date(x.startedAt)}
                      </span>
                      <details className="brsr-details">
                        <summary>{t('op.checksN', { count: x.checks.length })}</summary>
                        <ul className="plain rows">
                          {x.checks.map((c) => (
                            <li key={c.name}>
                              <span>
                                {c.name}
                                {c.detail && <span className="t__sub">{c.detail}</span>}
                              </span>
                              <span>{c.ok ? t('op.passed') : t('op.failed')}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                    <td>{x.passed ? <Chip tone="low">{t('op.passed')}</Chip> : <Chip tone="critical">{t('op.failed')}</Chip>}</td>
                    <td>{t('op.against', { actual: duration(x.rpoSeconds), target: duration(x.rpoTargetSeconds) })}</td>
                    <td>{t('op.against', { actual: duration(x.rtoSeconds), target: duration(x.rtoTargetSeconds) })}</td>
                    <td>{x.performedBy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

/** UPL-04: service health and the scheduled jobs, with failures first. */
export function JobsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const h = useHealth();
  const [name, setName] = useState('');
  const [failedOnly, setFailedOnly] = useState(false);
  const [shown, setShown] = useState(25);
  const all = useJobs();
  const list = useJobs(name || undefined);
  const names = [...new Set((all.data ?? []).map((j) => j.name))].sort();
  const latest = names.map((n) => (all.data ?? []).find((j) => j.name === n)!);
  const matching = (list.data ?? []).filter((j) => !failedOnly || j.status === 'failed');
  const rows = matching.slice(0, shown);
  return (
    <>
      <PageHeader title={t('op.jobsTitle')} intro={t('op.jobsIntro')} />
      <Section title={t('op.health')}>
        {h.isPending ? (
          <Loading lines={2} />
        ) : h.isError ? (
          <ErrorState error={h.error} onRetry={() => void h.refetch()} />
        ) : (
          <>
            <div className="stats">
              <Stat value={h.data.ok ? t('op.allUp') : t('op.problem')} label={t('op.databasesLabel')} tone={h.data.ok ? undefined : 'critical'} />
              <Stat value={duration(h.data.server.uptimeSeconds)} label={t('op.uptime')} note={t('op.version', { v: h.data.server.version, node: h.data.server.node })} />
              <Stat value={latest.filter((j) => j?.status === 'failed').length} label={t('op.jobsFailing')} tone={latest.some((j) => j?.status === 'failed') ? 'critical' : undefined} />
            </div>
            <ul className="plain rows">
              {h.data.clusters.map((c) => (
                <li key={c.cluster}>
                  <span className="num">{c.cluster}</span>
                  {c.ok ? <Chip tone="low">{t('op.up')}</Chip> : <Chip tone="critical">{t('op.down')}</Chip>}
                </li>
              ))}
            </ul>
            <p className="small muted">{t('op.checkedAt', { time: f.dateTime(h.data.checkedAt) })}</p>
          </>
        )}
      </Section>
      <Section title={t('op.jobsLatest')}>
        {all.isPending ? (
          <Loading lines={2} />
        ) : latest.length === 0 ? (
          <p className="muted">{t('op.noJobs')}</p>
        ) : (
          <ul className="plain rows">
            {latest.map((j) => (
              <li key={j.name}>
                <span>
                  <span className="num">{j.name}</span>
                  <span className="t__sub">{t('op.lastRanAt', { time: f.dateTime(j.startedAt) })}</span>
                </span>
                <Chip tone={j.status === 'failed' ? 'critical' : j.status === 'running' ? 'medium' : 'low'}>{t(`op.jobStatus.${j.status}`, { defaultValue: j.status })}</Chip>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('op.jobHistory')}>
        <div className="filters__row">
          <SelectField
            filter
            label={t('op.job')}
            placeholder={t('op.allJobs')}
            options={names.map((n) => ({ value: n, label: n }))}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setShown(25);
            }}
          />
          <CheckboxField label={t('op.failedOnly')} checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} />
        </div>
        {list.isPending ? (
          <Loading lines={3} />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : rows.length === 0 ? (
          <p className="muted">{failedOnly ? t('op.noFailures') : t('op.noJobs')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('op.jobHistory')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('op.job')}</th>
                  <th scope="col">{t('op.started')}</th>
                  <th scope="col">{t('op.took')}</th>
                  <th scope="col">{t('op.result')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((j) => (
                  <tr key={`${j.name}:${j.slot}:${j.startedAt}`}>
                    <td>
                      <span className="num">{j.name}</span>
                      <span className="t__sub num">{j.instance}</span>
                    </td>
                    <td>{f.dateTime(j.startedAt)}</td>
                    <td>{j.finishedAt ? duration(Math.max(0, Math.round((Date.parse(j.finishedAt) - Date.parse(j.startedAt)) / 1000))) : '—'}</td>
                    <td>
                      <Chip tone={j.status === 'failed' ? 'critical' : j.status === 'running' ? 'medium' : 'low'}>{t(`op.jobStatus.${j.status}`, { defaultValue: j.status })}</Chip>
                      {j.error && <span className="t__sub">{j.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {matching.length > rows.length && (
              <p>
                <Button size="small" onClick={() => setShown(shown + 25)}>
                  {t('op.showMore', { shown: rows.length, count: matching.length })}
                </Button>
              </p>
            )}
          </div>
        )}
      </Section>
    </>
  );
}

/** Operator accounts: admins add people and change roles; nobody changes their own account. */
export function OperatorsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMeNow();
  const admin = atLeast(me, 'admin');
  const q = useOperators(admin);
  const [dialog, setDialog] = useState<'' | 'new' | Operator>('');
  if (!admin) return <Empty title={t('op.adminsOnly')} />;
  return (
    <>
      <PageHeader
        title={t('op.operatorsTitle')}
        intro={t('op.operatorsIntro')}
        actions={
          <Button variant="primary" onClick={() => setDialog('new')}>
            {t('op.addOperator')}
          </Button>
        }
      />
      <div className="panel">
        {q.isPending ? (
          <Loading />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('op.operatorsTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '34%' }}>
                    {t('op.person')}
                  </th>
                  <th scope="col">{t('op.roleCol')}</th>
                  <th scope="col">{t('op.status')}</th>
                  <th scope="col">{t('op.lastSeen')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('op.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {q.data.map((o) => (
                  <tr key={o.id}>
                    <td>
                      {o.name}
                      <span className="t__sub">
                        {o.email}
                        {o.id === me?.id && ` · ${t('op.you')}`}
                      </span>
                    </td>
                    <td>{t(`op.role.${o.role}`)}</td>
                    <td>{o.status === 'active' ? <Chip tone="low">{t('op.enabled')}</Chip> : <Chip tone="neutral">{t('op.disabledStatus')}</Chip>}</td>
                    <td>{o.lastSeenAt ? f.dateTime(o.lastSeenAt) : t('op.never')}</td>
                    <td>
                      {o.id !== me?.id && (
                        <Button size="small" variant="quiet" onClick={() => setDialog(o)}>
                          {t('op.change', { name: o.name })}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {dialog === 'new' && <AddOperatorDialog onClose={() => setDialog('')} />}
      {typeof dialog === 'object' && <ChangeOperatorDialog o={dialog} onClose={() => setDialog('')} />}
    </>
  );
}

function RoleChoice({ value, onChange }: { value: OperatorRole; onChange: (r: OperatorRole) => void }) {
  const { t } = useTranslation();
  return (
    <fieldset className="checks">
      <legend className="field__label">{t('op.roleCol')}</legend>
      {ROLES.map((r) => (
        <label key={r} className="check">
          <input type="radio" name="role" value={r} checked={value === r} onChange={() => onChange(r)} />
          <span>
            {t(`op.role.${r}`)}
            <span className="field__hint">{t(`op.roleHint.${r}`)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function AddOperatorDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [role, setRole] = useState<OperatorRole>('viewer');
  const [shown, setShown] = useState(false);
  const errs = {
    name: name.trim() ? undefined : t('op.err.required'),
    email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) ? undefined : t('op.err.email'),
    subject: subject.trim() ? undefined : t('op.err.required'),
  };
  const m = useApiMutation({
    fn: () => opPost('/v1/platform/operators', { name: name.trim(), email: email.trim(), subject: subject.trim(), role }),
    invalidate: [ok.operators, ok.audit],
    success: t('op.operatorAdded', { name: name.trim() }),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('op.addOperator')}
      description={t('op.addOperatorIntro')}
      submitLabel={t('op.addOperator')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField label={t('op.personName')} required value={name} onChange={(e) => setName(e.target.value)} error={shown ? errs.name : undefined} />
      <TextField label={t('op.email')} required type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={shown ? errs.email : undefined} />
      <TextField label={t('op.subject')} required hint={t('op.subjectHint')} spellCheck={false} value={subject} onChange={(e) => setSubject(e.target.value)} error={shown ? errs.subject : undefined} />
      <RoleChoice value={role} onChange={setRole} />
    </FormDialog>
  );
}

function ChangeOperatorDialog({ o, onClose }: { o: Operator; onClose: () => void }) {
  const { t } = useTranslation();
  const [role, setRole] = useState<OperatorRole>(o.role);
  const [enabled, setEnabled] = useState(o.status === 'active');
  const m = useApiMutation({
    fn: () => opPatch(`/v1/platform/operators/${o.id}`, { role, status: enabled ? 'active' : 'disabled' }, { 'If-Match': `"${o.version}"` }),
    invalidate: [ok.operators, ok.audit],
    success: t('op.operatorSaved', { name: o.name }),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('op.changeTitle', { name: o.name })}
      description={t('op.changeIntro')}
      submitLabel={t('op.save')}
      busy={m.isPending}
      error={m.formError}
      danger={!enabled}
      onClose={onClose}
      onSubmit={() => m.mutate(undefined)}
    >
      <RoleChoice value={role} onChange={setRole} />
      <CheckboxField label={t('op.canSignIn')} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
    </FormDialog>
  );
}

function AuditList({ rows }: { rows: AuditEntry[] }) {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <ol className="plain rows">
      {rows.map((a) => (
        <li key={a.id}>
          <span style={{ minWidth: 0 }}>
            {actionText(a, t)}
            <span className="t__sub">
              {a.actorName}
              {a.actorKind === 'platform_key' && ` · ${t('op.automation')}`} · {f.dateTime(a.at)} · <span className="num">#{a.seq}</span>
            </span>
          </span>
          {a.outcome === 'refused' ? <Chip tone="high">{t('op.refusedChip')}</Chip> : <Chip tone="low">{t('op.doneChip')}</Chip>}
        </li>
      ))}
    </ol>
  );
}

/** Plain words for the platform actions; anything new falls back to its method and path. */
function actionText(a: AuditEntry, t: TFunction) {
  const body = (a.detail.body ?? {}) as Record<string, unknown>;
  const p = a.action.replace(/^\w+ \/v1\/platform\//, '');
  const names: Record<string, string> = {
    'POST tenants': 'createTenant',
    'POST tenants/:id/status': `status.${String(body.status ?? (a.detail.status as string | undefined) ?? '') || 'other'}`,
    'PATCH tenants/:id/limits': 'limits',
    'POST tenants/:id/seed': 'reseed',
    'POST tenants/:id/purge': 'purge',
    'POST tenants/:id/sandboxes': 'sandbox',
    'POST dr/drills': 'drill',
    'POST operators': 'addOperator',
    'PATCH operators/:id': 'changeOperator',
  };
  const k = names[`${a.action.split(' ')[0] ?? ''} ${p}`] ?? '';
  const vars = { code: String(body.code ?? ''), name: String(body.name ?? ''), role: body.role ? t(`op.role.${String(body.role)}`) : '', status: String(body.status ?? '') };
  const need = a.detail.need ? t(`op.role.${String(a.detail.need)}`) : '';
  if (a.outcome === 'refused') return k ? t(`op.tried.${k}`, { defaultValue: t('op.triedOther', { action: a.action, need }), ...vars, need }) : t('op.triedOther', { action: a.action, need });
  return k ? t(`op.act.${k}`, { defaultValue: a.action, ...vars }) : a.action;
}

/** The operator audit trail, newest first, with a check that the hash chain is unbroken. */
export function AuditPage() {
  const { t } = useTranslation();
  const [refusedOnly, setRefusedOnly] = useState(false);
  const q = useAudit({ limit: 300 });
  const v = useApiMutation({ fn: () => opVerify(), success: (r) => (r.ok ? t('op.chainOk') : t('op.chainBroken')) });
  const rows = (q.data ?? []).filter((a) => !refusedOnly || a.outcome === 'refused');
  return (
    <>
      <PageHeader
        title={t('op.auditTitle')}
        intro={t('op.auditIntro')}
        actions={
          <Button busy={v.isPending} onClick={() => v.mutate(undefined)}>
            {t('op.verifyChain')}
          </Button>
        }
      />
      {v.data && (v.data.ok ? <Banner>{t('op.chainOkDetail', { count: v.data.entries })}</Banner> : <Banner tone="critical">{t('op.chainBrokenDetail', { seq: v.data.brokenAt })}</Banner>)}
      <div className="panel filters">
        <div className="filters__row">
          <CheckboxField label={t('op.refusedOnly')} checked={refusedOnly} onChange={(e) => setRefusedOnly(e.target.checked)} />
        </div>
      </div>
      <div className="panel" style={{ padding: '4px 16px' }}>
        {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : rows.length === 0 ? <Empty title={t('op.noTrail')} /> : <AuditList rows={rows} />}
      </div>
    </>
  );
}
