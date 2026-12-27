import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useOrgTree } from '../../api/admin-queries';
import { useControls } from '../../api/control-queries';
import type { AssetDetail, Finding, FindingSeverity, FindingStatus, Tier } from '../../api/models';
import { useAsset, useAssets, useCyberSummary, useExposure, useFinding, useFindings, vk } from '../../api/resilience-queries';
import { fetchRisks, rk } from '../../api/risk-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';
import { useHours } from '../continuity/Continuity';
import { TierChip, TIERS } from '../vendors/Vendors';

const SEVS: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];
const KINDS = ['application', 'server', 'database', 'cloud_resource', 'endpoint', 'network_device', 'saas', 'data_store', 'other'];
const DATA = ['public', 'internal', 'confidential', 'personal', 'sensitive_personal'];
const plusDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

export function FindingSeverityChip({ s }: { s: FindingSeverity }) {
  const { t } = useTranslation();
  return <SeverityChip band={s === 'info' ? null : s.toUpperCase()} label={t(`cy.sev.${s}`)} />;
}

export function CyberLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    ...(p.can('SECURITY_FINDING', 'DISPLAY')
      ? [
          { to: '/cyber', label: t('cy.nav.overview'), end: true },
          { to: '/cyber/findings', label: t('cy.nav.findings') },
        ]
      : []),
    ...(p.can('ASSET', 'DISPLAY') ? [{ to: '/cyber/assets', label: t('cy.nav.assets') }] : []),
    ...(p.can('RISK', 'DISPLAY') ? [{ to: '/cyber/exposure', label: t('cy.nav.exposure') }] : []),
  ];
  return (
    <div className="area">
      <SubNav label={t('cy.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

/** Security people start at the CISO view; others who can see risks start at exposure by risk. */
export function CyberHome() {
  const p = usePermissions();
  return p.can('SECURITY_FINDING', 'DISPLAY') ? <CyberOverview /> : p.can('ASSET', 'DISPLAY') ? <AssetsPage /> : <ExposurePage />;
}

/** UTP-06: the CISO view. What is open and overdue, how fast things get fixed, and inventory hygiene. */
export function CyberOverview() {
  const { t } = useTranslation();
  const f = useFormat();
  const hours = useHours();
  const perms = usePermissions();
  const s = useCyberSummary();
  const [editing, setEditing] = useState(false);
  if (s.isPending) return <Loading />;
  if (s.isError) return <ErrorState error={s.error} onRetry={() => void s.refetch()} />;
  const x = s.data;
  const open = x.bySeverity.reduce((a, b) => a + b.open, 0);
  const overdue = x.bySeverity.reduce((a, b) => a + b.overdue, 0);
  const kev = x.bySeverity.reduce((a, b) => a + b.knownExploited, 0);
  const crit = x.bySeverity.find((b) => b.severity === 'critical')!;
  return (
    <>
      <PageHeader title={t('cy.overviewTitle')} intro={t('cy.overviewIntro', { time: f.dateTime(x.asOf) })} />
      <div className="stats">
        <Stat value={open} label={t('cy.openFindings')} note={t('cy.criticalN', { count: crit.open })} tone={crit.open ? 'critical' : undefined} />
        <Stat value={overdue} label={t('cy.pastDeadline')} tone={overdue ? 'critical' : undefined} />
        <Stat value={kev} label={t('cy.knownExploited')} tone={kev ? 'high' : undefined} />
        <Stat value={x.exposure.internetFacingAssetsWithCriticalOrHigh} label={t('cy.internetFacing')} tone={x.exposure.internetFacingAssetsWithCriticalOrHigh ? 'critical' : undefined} />
      </div>
      <Section title={t('cy.bySeverity')}>
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('cy.bySeverity')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('cy.severity')}</th>
                <th scope="col" className="t__num">
                  {t('cy.open')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.overdue')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.kevShort')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.fixed90')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.medianDays')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.inTime')}
                </th>
                <th scope="col">{t('cy.deadline')}</th>
              </tr>
            </thead>
            <tbody>
              {x.bySeverity.map((b) => (
                <tr key={b.severity}>
                  <th scope="row">
                    <FindingSeverityChip s={b.severity} />
                  </th>
                  <td className="t__num">{b.open ? <Link to={`/cyber/findings?severity=${b.severity}`}>{b.open}</Link> : 0}</td>
                  <td className="t__num">
                    {b.overdue ? (
                      <Link className="tag-late" to={`/cyber/findings?severity=${b.severity}&overdue=true`}>
                        {b.overdue}
                      </Link>
                    ) : (
                      0
                    )}
                  </td>
                  <td className="t__num">{b.knownExploited}</td>
                  <td className="t__num">{b.fixed90d}</td>
                  <td className="t__num">{b.medianDaysToFix ?? '—'}</td>
                  <td className="t__num">{b.fixedWithinSlaPct === null ? '—' : `${b.fixedWithinSlaPct}%`}</td>
                  <td>{b.severity === 'info' ? '—' : hours(x.sla[b.severity as 'low'])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {perms.can('SECURITY_FINDING', 'CHANGE') && (
          <div className="form-actions">
            <Button size="small" onClick={() => setEditing(true)}>
              {t('cy.changeDeadlines')}
            </Button>
          </div>
        )}
      </Section>
      <div className="assess">
        <Section title={t('cy.exposure')}>
          <Facts
            items={[
              [t('cy.criticalAssetsOpen'), x.exposure.criticalAssetsWithOpenFindings],
              [t('cy.findingsNoAsset'), x.exposure.findingsWithoutAsset],
              [t('cy.siemAlerts'), x.exposure.openSiemAlerts],
              [t('cy.acceptedOpen'), x.riskAccepted.open],
              [t('cy.acceptedExpiring'), x.riskAccepted.expiringIn30Days],
            ]}
          />
        </Section>
        <Section title={t('cy.inventory')}>
          <Facts
            items={[
              [
                t('cy.assets'),
                <Link key="a" to="/cyber/assets">
                  {x.inventory.assets}
                </Link>,
              ],
              [t('cy.withoutOwner'), x.inventory.withoutOwner],
              [t('cy.notSeen'), x.inventory.notSeen30d],
              [t('cy.keyWithoutRisk'), x.inventory.keyAssetsWithoutRisk],
            ]}
          />
          {(x.inventory.withoutOwner > 0 || x.inventory.keyAssetsWithoutRisk > 0) && <p className="field__hint">{t('cy.hygieneHint')}</p>}
        </Section>
      </div>
      {editing && <SlaDialog sla={x.sla} onClose={() => setEditing(false)} />}
    </>
  );
}

function SlaDialog({ sla, onClose }: { sla: Record<'critical' | 'high' | 'medium' | 'low', number>; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({
    critical: String(sla.critical / 24),
    high: String(sla.high / 24),
    medium: String(sla.medium / 24),
    low: String(sla.low / 24),
  });
  const [problem, setProblem] = useState('');
  const hrs = (k: keyof typeof v) => Math.round(Number(v[k]) * 24);
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/security-findings/sla', {
          body: {
            critical: hrs('critical'),
            high: hrs('high'),
            medium: hrs('medium'),
            low: hrs('low'),
          },
        }),
      ),
    invalidate: [vk.cyber],
    success: t('cy.deadlinesSaved'),
    onDone: onClose,
  });
  const submit = () => {
    const ok = (['critical', 'high', 'medium', 'low'] as const).every((k) => hrs(k) >= 1);
    const p = !ok ? t('cy.deadlinePositive') : !(hrs('critical') <= hrs('high') && hrs('high') <= hrs('medium') && hrs('medium') <= hrs('low')) ? t('cy.deadlineOrder') : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={t('cy.changeDeadlines')}
      description={t('cy.deadlinesIntro')}
      submitLabel={t('action.save')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      {(['critical', 'high', 'medium', 'low'] as const).map((k) => (
        <TextField key={k} label={t('cy.daysFor', { sev: t(`cy.sev.${k}`) })} type="number" min={0.1} step={0.5} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
      ))}
    </FormDialog>
  );
}

const STATUSES: FindingStatus[] = ['open', 'risk_accepted', 'fixed', 'false_positive'];

export function FindingsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [params, setParams] = useSearchParams();
  const filter = {
    status: params.get('status') ?? 'open',
    severity: params.get('severity') ?? undefined,
    overdue: params.get('overdue') === 'true' ? ('true' as const) : undefined,
  };
  const list = useFindings(filter);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  return (
    <>
      <PageHeader title={t('cy.findingsTitle')} intro={t('cy.findingsIntro')} />
      <div className="panel filters">
        <div className="filters__row">
          <SelectField
            label={t('work.state')}
            filter
            options={STATUSES.map((s) => ({
              value: s,
              label: t(`cy.status.${s}`),
            }))}
            value={filter.status}
            onChange={(e) => set('status', e.target.value)}
          />
          <SelectField
            label={t('cy.severity')}
            filter
            placeholder={t('vd.any')}
            options={SEVS.map((s) => ({ value: s, label: t(`cy.sev.${s}`) }))}
            value={filter.severity ?? ''}
            onChange={(e) => set('severity', e.target.value)}
          />
          <CheckboxField label={t('cy.onlyOverdue')} checked={!!filter.overdue} onChange={(e) => set('overdue', e.target.checked ? 'true' : '')} />
        </div>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('cy.noFindings')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('cy.findingsTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '42%' }}>
                    {t('cy.finding')}
                  </th>
                  <th scope="col">{t('cy.severity')}</th>
                  <th scope="col">{t('cy.asset')}</th>
                  <th scope="col">{filter.status === 'risk_accepted' ? t('cy.acceptedUntil') : t('cy.fixBy')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <Link to={`/cyber/findings/${x.id}`} style={{ fontWeight: 600 }}>
                        {x.title}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{x.findingNo}</span> · {t(`cy.kind.${x.kind}`)}
                        {x.cve && ` · ${x.cve}`}
                        {x.knownExploited && ` · ${t('cy.kev')}`}
                      </span>
                    </td>
                    <td>
                      <FindingSeverityChip s={x.severity} />
                    </td>
                    <td>{x.assetId ? <Link to={`/cyber/assets/${x.assetId}`}>{x.assetName}</Link> : <span className="muted">{t('cy.noAsset')}</span>}</td>
                    <td>{filter.status === 'risk_accepted' ? x.acceptedUntil ? f.date(x.acceptedUntil) : '—' : <DueText f={x} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function DueText({ f: x }: { f: Pick<Finding, 'dueAt' | 'status'> }) {
  const { t } = useTranslation();
  const f = useFormat();
  if (!x.dueAt) return <span className="muted">—</span>;
  const late = x.status === 'open' && Date.parse(x.dueAt) < Date.now();
  return (
    <>
      {f.dateTime(x.dueAt)}
      {late && <span className="t__sub tag-late">{t('cy.late')}</span>}
    </>
  );
}

function DecideFinding({ x, onClose }: { x: Finding; onClose: () => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<FindingStatus>(x.status === 'open' ? 'fixed' : 'open');
  const [note, setNote] = useState('');
  const [until, setUntil] = useState(plusDays(90));
  const [q, setQ] = useState('');
  const [riskId, setRisk] = useState('');
  const needsRisk = status === 'risk_accepted' && (x.severity === 'critical' || x.severity === 'high');
  const risks = useQuery({
    queryKey: ['risks', 'pick', q],
    enabled: needsRisk && q.trim().length >= 2,
    queryFn: () => fetchRisks({ q: q.trim(), sort: 'riskNo', order: 'asc' }, undefined, 20),
  });
  const options = (risks.data?.items ?? []).map((r) => ({
    value: r.id,
    label: `${r.riskNo} ${r.title}`,
  }));
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/security-findings/{id}/decision', {
          params: { path: { id: x.id } },
          headers: ifMatch(x.version),
          body: {
            status,
            note: note.trim(),
            acceptedUntil: status === 'risk_accepted' ? until : undefined,
            riskId: needsRisk ? riskId : undefined,
          },
        }),
      ),
    invalidate: [vk.finding(x.id), vk.findings, vk.cyber, vk.exposure, ...(x.assetId ? [vk.asset(x.assetId)] : [])],
    success: t(`cy.decided.${status}`),
    onDone: onClose,
  });
  const submit = () => {
    const days = (Date.parse(until) - Date.now()) / 864e5;
    const p = note.trim().length < 10 ? t('cy.noteShort') : status === 'risk_accepted' && (!(days > 0) || days > 180) ? t('cy.untilRange') : needsRisk && !riskId ? t('cy.riskNeeded') : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  const choices = STATUSES.filter((s) => s !== x.status);
  return (
    <FormDialog
      open
      title={t('cy.decideTitle', { no: x.findingNo })}
      description={t('cy.decideIntro')}
      submitLabel={t(`cy.decideAs.${status}`)}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <fieldset className="checks">
        <legend>{t('cy.newStatus')}</legend>
        {choices.map((s) => (
          <label key={s} className="check">
            <input type="radio" name="status" checked={status === s} onChange={() => setStatus(s)} />
            <span>{t(`cy.decideAs.${s}`)}</span>
          </label>
        ))}
      </fieldset>
      {status === 'risk_accepted' && (
        <>
          <TextField label={t('cy.acceptedUntil')} type="date" required min={plusDays(1)} max={plusDays(180)} value={until} onChange={(e) => setUntil(e.target.value)} hint={t('cy.untilHint')} />
          {needsRisk && (
            <>
              <p className="field__hint">{t('cy.riskRule')}</p>
              <TextField label={t('ev.find')} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
              <SelectField
                label={t('cy.acceptedUnder')}
                required
                placeholder={q.trim().length < 2 ? t('ctl.typeToFind') : options.length ? t('field.choose') : t('ctl.noRiskFound')}
                options={options}
                value={riskId}
                onChange={(e) => setRisk(e.target.value)}
              />
            </>
          )}
        </>
      )}
      <TextAreaField label={t('cy.note')} required rows={3} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} hint={t(`cy.noteHint.${status}`)} />
    </FormDialog>
  );
}

export function FindingPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const d = useFinding(id);
  const names = usePeopleNames([d.data?.decidedBy]);
  const [deciding, setDeciding] = useState(false);
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const x = d.data;
  const canChange = x.assetOrgUnitId ? perms.canAt('SECURITY_FINDING', 'CHANGE', x.assetOrgUnitId) : perms.can('SECURITY_FINDING', 'CHANGE');
  return (
    <>
      <PageHeader
        back={<Link to="/cyber/findings">{t('cy.nav.findings')}</Link>}
        title={x.title}
        intro={
          <>
            <span className="num">{x.findingNo}</span> · {t(`cy.kind.${x.kind}`)} · {t('cy.fromSource', { source: x.source })} · {t(`cy.status.${x.status}`)}
          </>
        }
        actions={
          canChange && (
            <Button variant="primary" onClick={() => setDeciding(true)}>
              {x.status === 'open' ? t('cy.decide') : t('cy.changeStatus')}
            </Button>
          )
        }
      />
      {x.knownExploited && x.status === 'open' && <Banner tone="critical">{t('cy.kevBanner')}</Banner>}
      {x.status === 'risk_accepted' && (
        <Banner>
          {t('cy.acceptedBanner', {
            date: x.acceptedUntil ? f.date(x.acceptedUntil) : '—',
          })}
        </Banner>
      )}
      <div className="assess">
        <Facts
          items={[
            [t('cy.severity'), <FindingSeverityChip key="s" s={x.severity} />],
            [t('cy.cvss'), x.cvss ?? '—'],
            [
              t('cy.cve'),
              x.cve ? (
                <a key="c" href={`https://nvd.nist.gov/vuln/detail/${x.cve}`} target="_blank" rel="noreferrer noopener">
                  {x.cve}
                </a>
              ) : (
                '—'
              ),
            ],
            [
              t('cy.asset'),
              x.assetId ? (
                <Link key="a" to={`/cyber/assets/${x.assetId}`}>
                  {x.assetName}
                </Link>
              ) : (
                t('cy.noAsset')
              ),
            ],
            [t('cy.fixBy'), <DueText key="d" f={x} />],
            [t('cy.firstSeen'), f.dateTime(x.firstSeenAt)],
            [t('cy.lastSeen'), f.dateTime(x.lastSeenAt)],
          ]}
        />
        <div className="stack">
          {x.detail && (
            <Section title={t('cy.detail')}>
              <p className="prose">{x.detail}</p>
            </Section>
          )}
          {x.decisionNote && (
            <Section title={t('cy.decision')}>
              <p className="prose">{x.decisionNote}</p>
              <p className="field__hint">
                {x.decidedBy && t('cy.decidedBy', { name: names(x.decidedBy) })}
                {x.closedAt && ` · ${f.dateTime(x.closedAt)}`}
                {x.acceptedRiskId && (
                  <>
                    {' · '}
                    <Link to={`/risks/${x.acceptedRiskId}`}>{t('cy.underRisk')}</Link>
                  </>
                )}
              </p>
            </Section>
          )}
          {x.issueId && (
            <p>
              <Link to={`/events/issues/${x.issueId}`}>{t('cy.overdueIssue')}</Link>
            </p>
          )}
          <p className="field__hint">{t('cy.deadlineRule')}</p>
        </div>
      </div>
      {deciding && <DecideFinding x={x} onClose={() => setDeciding(false)} />}
    </>
  );
}

export function AssetsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const filter = {
    kind: params.get('kind') ?? undefined,
    criticality: params.get('criticality') ?? undefined,
    search: params.get('q') ?? undefined,
  };
  const list = useAssets(filter);
  const names = usePeopleNames((list.data ?? []).map((a) => a.ownerId));
  const [creating, setCreating] = useState(false);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  return (
    <>
      <PageHeader
        title={t('cy.assetsTitle')}
        intro={t('cy.assetsIntro')}
        actions={
          perms.can('ASSET', 'CHANGE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('cy.newAsset')}
            </Button>
          )
        }
      />
      <div className="panel filters">
        <div className="filters__row">
          <TextField label={t('vd.find')} filter type="search" value={filter.search ?? ''} onChange={(e) => set('q', e.target.value)} />
          <SelectField
            label={t('cy.kindLabel')}
            filter
            placeholder={t('vd.any')}
            options={KINDS.map((k) => ({
              value: k,
              label: t(`cy.assetKind.${k}`),
            }))}
            value={filter.kind ?? ''}
            onChange={(e) => set('kind', e.target.value)}
          />
          <SelectField
            label={t('bc.criticality')}
            filter
            placeholder={t('vd.any')}
            options={TIERS.map((k) => ({ value: k, label: t(`vd.tier.${k}`) }))}
            value={filter.criticality ?? ''}
            onChange={(e) => set('criticality', e.target.value)}
          />
        </div>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('cy.noAssets')} body={t('cy.noAssetsBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('cy.assetsTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '36%' }}>
                    {t('cy.asset')}
                  </th>
                  <th scope="col">{t('bc.criticality')}</th>
                  <th scope="col" className="t__num">
                    {t('cy.openFindingsShort')}
                  </th>
                  <th scope="col">{t('bc.owner')}</th>
                  <th scope="col">{t('cy.lastSeenLabel')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link to={`/cyber/assets/${a.id}`} style={{ fontWeight: 600 }}>
                        {a.name}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{a.assetNo}</span> · {t(`cy.assetKind.${a.kind}`)} · {t(`cy.env.${a.environment}`)}
                        {a.internetFacing && ` · ${t('cy.internetFacingShort')}`}
                      </span>
                    </td>
                    <td>
                      <TierChip tier={a.criticality} />
                    </td>
                    <td className="t__num">{a.openFindings ? <Link to={`/cyber/assets/${a.id}`}>{a.openFindings}</Link> : 0}</td>
                    <td>{a.ownerId ? names(a.ownerId) : <span className="tag-late">{t('cy.noOwner')}</span>}</td>
                    <td>{a.lastSeenAt ? f.date(a.lastSeenAt) : <span className="muted">{a.source === 'manual' ? t('cy.manual') : '—'}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && <AssetDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function AssetDialog({ asset, onClose }: { asset?: AssetDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const names = usePeopleNames([asset?.ownerId]);
  const [v, setV] = useState({
    name: asset?.name ?? '',
    kind: asset?.kind ?? 'application',
    environment: asset?.environment ?? 'production',
    criticality: (asset?.criticality ?? 'medium') as Tier,
    dataClass: asset?.dataClass ?? 'internal',
    internetFacing: asset?.internetFacing ?? false,
    orgUnitId: asset?.orgUnitId ?? '',
    retired: asset?.status === 'retired',
  });
  const [owner, setOwner] = useState<Person | null>(
    asset?.ownerId
      ? {
          id: asset.ownerId,
          name: names(asset.ownerId),
          email: '',
          status: 'active',
        }
      : null,
  );
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async () =>
      asset
        ? data<AssetDetail>(
            await api.PATCH('/v1/assets/{id}', {
              params: { path: { id: asset.id } },
              headers: ifMatch(asset.version),
              body: {
                name: v.name.trim(),
                criticality: v.criticality,
                dataClass: v.dataClass as 'internal',
                internetFacing: v.internetFacing,
                orgUnitId: v.orgUnitId,
                ownerId: owner?.id ?? null,
                status: v.retired ? 'retired' : 'active',
              },
            }),
          )
        : data<AssetDetail>(
            await api.POST('/v1/assets', {
              body: {
                name: v.name.trim(),
                kind: v.kind as 'application',
                environment: v.environment as 'production',
                criticality: v.criticality,
                dataClass: v.dataClass as 'internal',
                internetFacing: v.internetFacing,
                orgUnitId: v.orgUnitId,
                ownerId: owner?.id ?? null,
                attributes: {},
              },
            }),
          ),
    invalidate: [vk.assets, vk.cyber],
    success: asset ? t('cy.assetSaved') : t('cy.assetCreated'),
    onDone: (r) => {
      onClose();
      if (!asset) nav(`/cyber/assets/${r.id}`);
    },
  });
  const submit = () => {
    const p = v.name.trim().length < 2 ? t('field.required', { label: t('cy.assetName') }) : !v.orgUnitId ? t('field.required', { label: t('vd.unit') }) : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={asset ? t('cy.editAsset') : t('cy.newAsset')}
      description={asset?.source && asset.source !== 'manual' ? t('cy.syncedNote', { source: asset.source }) : t('cy.newAssetIntro')}
      submitLabel={asset ? t('risk.saveChanges') : t('cy.createAsset')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('cy.assetName')} required value={v.name} maxLength={300} onChange={(e) => setV({ ...v, name: e.target.value })} />
      {!asset && (
        <div className="form-row">
          <SelectField
            label={t('cy.kindLabel')}
            required
            options={KINDS.map((k) => ({
              value: k,
              label: t(`cy.assetKind.${k}`),
            }))}
            value={v.kind}
            onChange={(e) => setV({ ...v, kind: e.target.value })}
          />
          <SelectField
            label={t('cy.envLabel')}
            required
            options={['production', 'staging', 'development', 'dr'].map((k) => ({ value: k, label: t(`cy.env.${k}`) }))}
            value={v.environment}
            onChange={(e) => setV({ ...v, environment: e.target.value as 'production' })}
          />
        </div>
      )}
      <div className="form-row">
        <SelectField
          label={t('bc.criticality')}
          required
          options={TIERS.map((k) => ({ value: k, label: t(`vd.tier.${k}`) }))}
          value={v.criticality}
          onChange={(e) => setV({ ...v, criticality: e.target.value as Tier })}
        />
        <SelectField
          label={t('cy.dataClass')}
          required
          options={DATA.map((k) => ({ value: k, label: t(`cy.data.${k}`) }))}
          value={v.dataClass}
          onChange={(e) => setV({ ...v, dataClass: e.target.value as 'internal' })}
        />
      </div>
      <CheckboxField label={t('cy.internetFacingLabel')} checked={v.internetFacing} onChange={(e) => setV({ ...v, internetFacing: e.target.checked })} />
      <SelectField label={t('vd.unit')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} />
      <PersonPicker label={t('bc.owner')} value={owner} onChange={setOwner} hint={t('cy.ownerHint')} />
      {asset && <CheckboxField label={t('cy.retired')} checked={v.retired} onChange={(e) => setV({ ...v, retired: e.target.checked })} />}
    </FormDialog>
  );
}

function LinkAsset({ asset, onClose }: { asset: AssetDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const [type, setType] = useState<'RISK' | 'CONTROL'>('RISK');
  const [q, setQ] = useState('');
  const [objectId, setObject] = useState('');
  const risks = useQuery({
    queryKey: ['risks', 'pick', q],
    enabled: type === 'RISK' && q.trim().length >= 2,
    queryFn: () => fetchRisks({ q: q.trim(), sort: 'riskNo', order: 'asc' }, undefined, 20),
  });
  const controls = useControls({ q: q.trim() || undefined }, type === 'CONTROL' && q.trim().length >= 2);
  const options =
    type === 'RISK'
      ? (risks.data?.items ?? []).map((r) => ({
          value: r.id,
          label: `${r.riskNo} ${r.title}`,
        }))
      : (controls.data ?? []).map((c) => ({
          value: c.id,
          label: `${c.controlNo} ${c.title}`,
        }));
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/assets/{id}/links', {
          params: { path: { id: asset.id } },
          body: { objectType: type, objectId, linked: true },
        }),
      ),
    invalidate: [vk.asset(asset.id), vk.exposure, vk.cyber, rk.risks],
    success: t('cy.linked'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('cy.linkTitle')}
      description={t('cy.linkIntro')}
      submitLabel={t('ctl.link')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => objectId && m.mutate(undefined)}
    >
      <SelectField
        label={t('ev.linkType')}
        options={[
          { value: 'RISK', label: t('risk.risk') },
          { value: 'CONTROL', label: t('ctl.control') },
        ]}
        value={type}
        onChange={(e) => {
          setType(e.target.value as 'RISK');
          setObject('');
        }}
      />
      <TextField label={t('ev.find')} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      <SelectField
        label={type === 'RISK' ? t('risk.risk') : t('ctl.control')}
        required
        placeholder={q.trim().length < 2 ? t('ctl.typeToFind') : options.length ? t('field.choose') : t('ctl.noRiskFound')}
        options={options}
        value={objectId}
        onChange={(e) => setObject(e.target.value)}
      />
    </FormDialog>
  );
}

export function AssetPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const a = useAsset(id);
  const units = useOrgTree();
  const names = usePeopleNames([a.data?.ownerId]);
  const [dialog, setDialog] = useState<'edit' | 'link' | null>(null);
  const unlink = useApiMutation({
    fn: async (l: { objectType: 'RISK' | 'CONTROL'; objectId: string }) =>
      data(
        await api.PUT('/v1/assets/{id}/links', {
          params: { path: { id } },
          body: { ...l, linked: false },
        }),
      ),
    invalidate: [vk.asset(id), vk.exposure, vk.cyber],
    success: t('cy.unlinked'),
  });
  if (a.isPending) return <Loading />;
  if (a.isError) return <ErrorState error={a.error} onRetry={() => void a.refetch()} />;
  const x = a.data;
  const canChange = perms.canAt('ASSET', 'CHANGE', x.orgUnitId);
  return (
    <>
      <PageHeader
        back={<Link to="/cyber/assets">{t('cy.nav.assets')}</Link>}
        title={x.name}
        intro={
          <>
            <span className="num">{x.assetNo}</span> · {t(`cy.assetKind.${x.kind}`)} · {t(`cy.env.${x.environment}`)} · {byId(units.data).get(x.orgUnitId)?.name ?? ''}
            {x.status === 'retired' && ` · ${t('cy.retired')}`}
          </>
        }
        actions={
          canChange && (
            <>
              <Button onClick={() => setDialog('link')}>{t('cy.linkTitle')}</Button>
              <Button onClick={() => setDialog('edit')}>{t('cy.editAsset')}</Button>
            </>
          )
        }
      />
      <div className="assess">
        <Facts
          items={[
            [t('bc.criticality'), <TierChip key="c" tier={x.criticality} />],
            [t('cy.dataClass'), t(`cy.data.${x.dataClass}`)],
            [t('cy.internetFacingLabel'), x.internetFacing ? t('field.yes') : t('vd.no')],
            [t('bc.owner'), x.ownerId ? names(x.ownerId) : t('cy.noOwner')],
            [t('cy.sourceLabel'), x.source === 'manual' ? t('cy.manual') : `${x.source}${x.externalId ? ` · ${x.externalId}` : ''}`],
            [t('cy.lastSeenLabel'), x.lastSeenAt ? f.dateTime(x.lastSeenAt) : '—'],
          ]}
        />
        <Section title={t('cy.links')}>
          {unlink.formError && <Banner tone="critical">{unlink.formError}</Banner>}
          {x.links.length === 0 ? (
            <p className="muted">{t('cy.noLinks')}</p>
          ) : (
            <ul className="plain rows">
              {x.links.map((l) => (
                <li key={`${l.objectType}-${l.objectId}`}>
                  <span>
                    <span className="num muted">{l.ref}</span> <Link to={l.objectType === 'RISK' ? `/risks/${l.objectId}` : `/controls/${l.objectId}`}>{l.title}</Link>
                  </span>
                  {canChange && (
                    <Button
                      size="small"
                      variant="quiet"
                      aria-label={t('cy.unlinkNamed', { ref: l.ref })}
                      onClick={() =>
                        unlink.mutate({
                          objectType: l.objectType,
                          objectId: l.objectId,
                        })
                      }
                    >
                      {t('cy.unlink')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {x.links.every((l) => l.objectType !== 'RISK') && (x.criticality === 'critical' || x.criticality === 'high') && <p className="field__hint">{t('cy.keyNeedsRisk')}</p>}
        </Section>
      </div>
      <Section title={t('cy.openFindingsOn')}>
        {x.openFindings.length === 0 ? (
          <p className="muted">{t('cy.noOpenFindings')}</p>
        ) : (
          <ul className="plain rows">
            {x.openFindings.map((fd) => (
              <li key={fd.id}>
                <span>
                  <Link to={`/cyber/findings/${fd.id}`}>{fd.title}</Link>
                  <span className="t__sub">
                    <span className="num">{fd.findingNo}</span>
                    {fd.cve && ` · ${fd.cve}`}
                    {fd.knownExploited && ` · ${t('cy.kev')}`}
                  </span>
                </span>
                <FindingSeverityChip s={fd.severity} />
                <span>
                  <DueText f={fd} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('cy.processes')}>
        {x.processes.length === 0 ? (
          <p className="muted">{t('cy.noProcesses')}</p>
        ) : (
          <ul className="plain rows">
            {x.processes.map((p) => (
              <li key={p.id}>
                <span>
                  <span className="num muted">{p.processNo}</span> <Link to={`/continuity/processes/${p.id}`}>{p.name}</Link>
                </span>
                {p.criticality && <TierChip tier={p.criticality} />}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === 'edit' && <AssetDialog asset={x} onClose={() => setDialog(null)} />}
      {dialog === 'link' && <LinkAsset asset={x} onClose={() => setDialog(null)} />}
    </>
  );
}

/** Cyber exposure per risk in the register, through the assets linked to it. */
export function ExposurePage() {
  const { t } = useTranslation();
  const ex = useExposure();
  return (
    <>
      <PageHeader title={t('cy.exposureTitle')} intro={t('cy.exposureIntro')} />
      {ex.isPending ? (
        <Loading />
      ) : ex.isError ? (
        <ErrorState error={ex.error} onRetry={() => void ex.refetch()} />
      ) : ex.data.length === 0 ? (
        <Empty title={t('cy.noExposure')} body={t('cy.noExposureBody')} />
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('cy.exposureTitle')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '38%' }}>
                  {t('risk.risk')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.assets')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.open')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.sev.critical')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.sev.high')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.overdue')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.kevShort')}
                </th>
                <th scope="col" className="t__num">
                  {t('cy.acceptedShort')}
                </th>
              </tr>
            </thead>
            <tbody>
              {ex.data.map((r) => (
                <tr key={r.riskId}>
                  <td>
                    <Link to={`/risks/${r.riskId}`} style={{ fontWeight: 600 }}>
                      {r.title}
                    </Link>
                    <span className="t__sub num">{r.riskNo}</span>
                  </td>
                  <td className="t__num">{r.assets}</td>
                  <td className="t__num">{r.openFindings}</td>
                  <td className="t__num">{r.openCritical ? <b className="tag-late">{r.openCritical}</b> : 0}</td>
                  <td className="t__num">{r.openHigh}</td>
                  <td className="t__num">{r.overdue ? <b className="tag-late">{r.overdue}</b> : 0}</td>
                  <td className="t__num">{r.knownExploited}</td>
                  <td className="t__num">{r.accepted}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
