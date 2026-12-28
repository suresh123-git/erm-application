import { useState } from 'react';
import { Link, Outlet, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useOrgTree } from '../../api/admin-queries';
import { api, data, ifMatch } from '../../api/client';
import { useDocuments } from '../../api/control-queries';
import { downloadFile } from '../../api/event-queries';
import { fk, useBrsr, useClimate, useEsgMetrics, useEsgPeriods, useEsgSummary, useEsgValue, useEsgValues, useMyEsgValues } from '../../api/f10-queries';
import type { ClimateType, EsgMetric, EsgPeriod, EsgPillar, EsgSummaryMetric, EsgValue, EsgValueStatus } from '../../api/models';
import { useMe } from '../../api/queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { RiskSearch, type PickedRisk } from '../../forms/RiskSearch';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';
import { EvidencePanel, UploadButton } from '../evidence/EvidencePanel';

const PILLARS: EsgPillar[] = ['E', 'S', 'G'];
const STATUSES: EsgValueStatus[] = ['requested', 'submitted', 'approved', 'rejected'];
const CLIMATE_TYPES: ClimateType[] = ['physical_acute', 'physical_chronic', 'transition_policy', 'transition_technology', 'transition_market', 'transition_reputation'];
const HORIZONS = ['short', 'medium', 'long'] as const;

export function EsgLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  return (
    <div className="area">
      <SubNav
        label={t('esg.nav.label')}
        items={[
          ...(p.can('ESG', 'DISPLAY')
            ? [
                { to: '/esg', label: t('esg.nav.summary'), end: true },
                { to: '/esg/brsr', label: t('esg.nav.brsr') },
              ]
            : []),
          ...(p.can('ESG', 'CONFIGURE') || p.can('ESG', 'COLLECT') ? [{ to: '/esg/collection', label: t('esg.nav.collection') }] : []),
          ...(p.can('ESG', 'APPROVE') ? [{ to: '/esg/review', label: t('esg.nav.review') }] : []),
          ...(p.can('ESG', 'DISPLAY') ? [{ to: '/esg/metrics', label: t('esg.nav.metrics') }] : []),
          ...(p.can('ESG', 'DISPLAY') && p.can('RISK', 'DISPLAY') ? [{ to: '/esg/climate', label: t('esg.nav.climate') }] : []),
        ]}
      />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

/** The reporting year chosen in the address (?period=), else the open year that ends last. */
function usePeriod() {
  const periods = useEsgPeriods();
  const [params, setParams] = useSearchParams();
  const list = [...(periods.data ?? [])].sort((a, b) => b.endsOn.localeCompare(a.endsOn));
  const chosen = list.find((p) => p.id === params.get('period')) ?? list.find((p) => p.status === 'open') ?? list[0];
  const set = (id: string) => {
    const n = new URLSearchParams(params);
    n.set('period', id);
    setParams(n, { replace: true });
  };
  return { periods, list, period: chosen, set };
}

function PeriodSelect({ list, value, onChange }: { list: EsgPeriod[]; value?: string; onChange: (id: string) => void }) {
  const { t } = useTranslation();
  return (
    <SelectField
      filter
      label={t('esg.period')}
      options={list.map((p) => ({ value: p.id, label: p.status === 'locked' ? t('esg.periodLocked', { code: p.code }) : p.code }))}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Numbers with the metric's own precision, and nothing at all for a missing figure. */
function useValue() {
  const f = useFormat();
  return (n: number | string | null | undefined, unit?: string) => {
    if (n === null || n === undefined || n === '') return '—';
    const v = Number(n);
    const text = Math.abs(v) >= 100 ? f.number(Math.round(v * 10) / 10) : f.number(Math.round(v * 10_000) / 10_000);
    return unit ? `${text} ${unit}` : text;
  };
}

function Change({ m }: { m: EsgSummaryMetric }) {
  const { t } = useTranslation();
  if (m.changePct === null) return <span className="muted">—</span>;
  const dir = m.changePct > 0 ? 'up' : m.changePct < 0 ? 'down' : 'flat';
  return <span>{t(`esg.change.${dir}`, { pct: Math.abs(Math.round(m.changePct * 10) / 10) })}</span>;
}

function OnTrack({ m }: { m: EsgSummaryMetric }) {
  const { t } = useTranslation();
  const v = useValue();
  if (m.target === null) return <span className="muted">{t('esg.noTarget')}</span>;
  return (
    <span>
      {v(m.target)}
      {m.onTrack !== null && (
        <span className="t__sub">
          <span className={`chip chip--${m.onTrack ? 'low' : 'high'}`}>
            <span className="chip__dot" aria-hidden="true" />
            {m.onTrack ? t('esg.onTrack') : t('esg.offTrack')}
          </span>
        </span>
      )}
    </span>
  );
}

function Coverage({ m }: { m: EsgSummaryMetric }) {
  const { t } = useTranslation();
  if (!m.coverage) return <span className="muted">{t('esg.derived')}</span>;
  if (m.coverage.requested === 0) return <span className="muted">{t('esg.notRequested')}</span>;
  return <span>{t('esg.coverage', { approved: m.coverage.approved, requested: m.coverage.requested })}</span>;
}

function MetricRows({ rows, caption }: { rows: EsgSummaryMetric[]; caption: string }) {
  const { t } = useTranslation();
  const v = useValue();
  return (
    <div className="table-wrap">
      <table className="t">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ width: '34%' }}>
              {t('esg.metric')}
            </th>
            <th scope="col" style={{ width: '15%' }}>
              {t('esg.value')}
            </th>
            <th scope="col" style={{ width: '12%' }}>
              {t('esg.previous')}
            </th>
            <th scope="col" style={{ width: '12%' }}>
              {t('esg.changeCol')}
            </th>
            <th scope="col" style={{ width: '14%' }}>
              {t('esg.target')}
            </th>
            <th scope="col" style={{ width: '13%' }}>
              {t('esg.approvedCol')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.code}>
              <td>
                {m.name}
                <span className="t__sub">
                  <span className="num">{m.code}</span>
                  {m.brsrRef && ` · ${t('esg.brsrRef', { ref: m.brsrRef })}`}
                </span>
              </td>
              <td className="num">{v(m.value, m.unit)}</td>
              <td className="num">{v(m.previous)}</td>
              <td>
                <Change m={m} />
              </td>
              <td>
                <OnTrack m={m} />
              </td>
              <td>
                <Coverage m={m} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** UES-04: totals, intensities and shares for a year, against last year and the targets. */
export function EsgSummaryPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const { periods, list, period, set } = usePeriod();
  const units = useOrgTree();
  const [unit, setUnit] = useState('');
  const [all, setAll] = useState(false);
  const sum = useEsgSummary({ periodId: period?.id ?? '', ...(unit ? { orgUnitId: unit } : {}) });
  const [busy, setBusy] = useState(false);
  if (periods.isPending) return <Loading />;
  if (periods.isError) return <ErrorState error={periods.error} onRetry={() => void periods.refetch()} />;
  if (!period) return <Empty title={t('esg.noPeriods')} body={t('esg.noPeriodsBody')} />;
  const metrics = (sum.data?.metrics ?? []).filter((m) => all || m.value !== null || (m.coverage?.requested ?? 0) > 0 || m.target !== null);
  const reported = (sum.data?.metrics ?? []).filter((m) => m.value !== null).length;
  const csv = async () => {
    setBusy(true);
    try {
      await downloadFile(`/v1/esg/reports/summary?periodId=${period.id}${unit ? `&orgUnitId=${unit}` : ''}&format=csv`, `esg-summary-${period.code}.csv`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title={t('esg.title')}
        intro={t('esg.intro')}
        actions={
          <Button busy={busy} onClick={() => void csv()}>
            {t('esg.downloadCsv')}
          </Button>
        }
      />
      <div className="panel filters">
        <div className="filters__row">
          <PeriodSelect list={list} value={period.id} onChange={set} />
          <SelectField filter label={t('esg.unit')} placeholder={t('esg.wholeOrg')} options={orgOptions(units.data)} value={unit} onChange={(e) => setUnit(e.target.value)} />
          <CheckboxField label={t('esg.showAll')} checked={all} onChange={(e) => setAll(e.target.checked)} />
        </div>
      </div>
      {sum.isPending ? (
        <Loading />
      ) : sum.isError ? (
        <ErrorState error={sum.error} onRetry={() => void sum.refetch()} />
      ) : (
        <>
          <div className="stats">
            <Stat value={reported} label={t('esg.reported')} note={t('esg.reportedNote', { count: sum.data.metrics.length })} />
            <Stat value={sum.data.metrics.filter((m) => m.onTrack === false).length} label={t('esg.offTrackCount')} tone={sum.data.metrics.some((m) => m.onTrack === false) ? 'high' : undefined} />
            <Stat value={sum.data.priorPeriod ?? '—'} label={t('esg.comparedWith')} />
          </div>
          {period.status === 'open' && <p className="small muted">{t('esg.openNote', { date: f.date(period.dueOn) })}</p>}
          {metrics.length === 0 ? (
            <Empty title={t('esg.nothingYet')} body={t('esg.nothingYetBody')} />
          ) : (
            PILLARS.map((p) => {
              const rows = metrics.filter((m) => m.pillar === p);
              return rows.length ? (
                <Section key={p} title={t(`esg.pillar.${p}`)}>
                  <MetricRows rows={rows} caption={t(`esg.pillar.${p}`)} />
                </Section>
              ) : null;
            })
          )}
        </>
      )}
    </>
  );
}

/** UES-04: the nine BRSR Core attributes, and what each still needs before assurance. */
export function BrsrPage() {
  const { t } = useTranslation();
  const { periods, list, period, set } = usePeriod();
  const b = useBrsr(period?.id ?? '');
  const v = useValue();
  if (periods.isPending) return <Loading />;
  if (!period) return <Empty title={t('esg.noPeriods')} body={t('esg.noPeriodsBody')} />;
  const ready = (b.data?.attributes ?? []).filter((a) => a.readyForAssurance).length;
  return (
    <>
      <PageHeader title={t('esg.brsrTitle')} intro={t('esg.brsrIntro')} />
      <div className="panel filters">
        <div className="filters__row">
          <PeriodSelect list={list} value={period.id} onChange={set} />
        </div>
      </div>
      {b.isPending ? (
        <Loading />
      ) : b.isError ? (
        <ErrorState error={b.error} onRetry={() => void b.refetch()} />
      ) : (
        <>
          <div className="stats">
            <Stat value={t('esg.readyOf', { ready, count: b.data.attributes.length })} label={t('esg.readyLabel')} />
            <Stat
              value={b.data.attributes.reduce((n, a) => n + a.withoutEvidence.length, 0)}
              label={t('esg.withoutEvidenceCount')}
              tone={b.data.attributes.some((a) => a.withoutEvidence.length) ? 'high' : undefined}
            />
          </div>
          <p className="small muted">{b.data.note}</p>
          <div className="panel">
            <div className="table-wrap">
              <table className="t">
                <caption className="visually-hidden">{t('esg.brsrTitle')}</caption>
                <thead>
                  <tr>
                    <th scope="col" style={{ width: '30%' }}>
                      {t('esg.attributeCol')}
                    </th>
                    <th scope="col" style={{ width: '18%' }}>
                      {t('esg.status')}
                    </th>
                    <th scope="col">{t('esg.stillNeeded')}</th>
                  </tr>
                </thead>
                <tbody>
                  {b.data.attributes.map((a) => (
                    <tr key={a.attribute}>
                      <td>
                        <span className="num">{a.attribute}</span> {a.name}
                        <details className="brsr-details">
                          <summary>{t('esg.showFigures', { count: a.metrics.length })}</summary>
                          <ul className="plain rows">
                            {a.metrics.map((m) => (
                              <li key={m.code}>
                                <span>
                                  {m.name}
                                  <span className="t__sub">
                                    <span className="num">{m.code}</span>
                                    {m.brsrRef && ` · ${t('esg.brsrRef', { ref: m.brsrRef })}`} · <Coverage m={m} />
                                  </span>
                                </span>
                                <span className="num">{v(m.value, m.unit)}</span>
                              </li>
                            ))}
                          </ul>
                        </details>
                      </td>
                      <td>
                        <span className={`chip chip--${a.readyForAssurance ? 'low' : 'medium'}`}>
                          <span className="chip__dot" aria-hidden="true" />
                          {a.readyForAssurance ? t('esg.ready') : t('esg.notReady')}
                        </span>
                      </td>
                      <td>
                        {a.missing.length === 0 && a.withoutEvidence.length === 0 && <span className="muted">{t('esg.nothingNeeded')}</span>}
                        {a.missing.length > 0 && <span className="t__sub">{t('esg.missing', { list: a.missing.join(', ') })}</span>}
                        {a.withoutEvidence.length > 0 && <span className="t__sub">{t('esg.withoutEvidence', { list: a.withoutEvidence.join(', ') })}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function statusChip(s: EsgValueStatus, t: (k: string) => string) {
  const tone = s === 'approved' ? 'low' : s === 'rejected' ? 'high' : s === 'submitted' ? 'medium' : 'neutral';
  return (
    <span className={`chip chip--${tone}`}>
      <span className="chip__dot" aria-hidden="true" />
      {t(`esg.statusOf.${s}`)}
    </span>
  );
}

function ValueTable({ rows, caption, action }: { rows: EsgValue[]; caption: string; action?: (v: EsgValue) => React.ReactNode }) {
  const { t } = useTranslation();
  const v = useValue();
  const names = usePeopleNames(rows.map((r) => r.ownerId));
  return (
    <div className="table-wrap">
      <table className="t">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ width: '36%' }}>
              {t('esg.metric')}
            </th>
            <th scope="col">{t('esg.unit')}</th>
            <th scope="col">{t('esg.owner')}</th>
            <th scope="col">{t('esg.value')}</th>
            <th scope="col">{t('esg.status')}</th>
            {action && (
              <th scope="col">
                <span className="visually-hidden">{t('esg.actions')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <Link to={`/esg/values/${r.id}`}>{r.metricName ?? r.metricCode}</Link>
                <span className="t__sub">
                  <span className="num">{r.metricCode}</span>
                  {r.period && ` · ${r.period}`}
                  {r.restatements > 0 && ` · ${t('esg.restatedN', { count: r.restatements })}`}
                </span>
              </td>
              <td>{r.orgUnit}</td>
              <td>{names(r.ownerId)}</td>
              <td className="num">{v(r.value, r.unit)}</td>
              <td>{statusChip(r.status, t)}</td>
              {action && <td>{action(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** UES-01, UES-02: reporting years, data requests to named people, targets, and collection progress. */
export function CollectionPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const { periods, list, period, set } = usePeriod();
  const values = useEsgValues({ periodId: period?.id ?? '' });
  const [dialog, setDialog] = useState<'' | 'period' | 'request' | 'target' | 'lock'>('');
  const configure = p.can('ESG', 'CONFIGURE');
  const collect = p.can('ESG', 'COLLECT');
  if (periods.isPending) return <Loading />;
  if (periods.isError) return <ErrorState error={periods.error} onRetry={() => void periods.refetch()} />;
  const count = (s: EsgValueStatus) => (values.data ?? []).filter((v) => v.status === s).length;
  const outstanding = (values.data ?? []).filter((v) => v.status === 'requested' || v.status === 'rejected');
  return (
    <>
      <PageHeader
        title={t('esg.collectionTitle')}
        intro={t('esg.collectionIntro')}
        actions={
          <>
            {collect && period?.status === 'open' && (
              <Button variant="primary" onClick={() => setDialog('request')}>
                {t('esg.requestData')}
              </Button>
            )}
            {configure && <Button onClick={() => setDialog('period')}>{t('esg.newPeriod')}</Button>}
            {configure && period && <Button onClick={() => setDialog('target')}>{t('esg.setTarget')}</Button>}
          </>
        }
      />
      <Section title={t('esg.periods')}>
        {list.length === 0 ? (
          <Empty title={t('esg.noPeriods')} body={configure ? t('esg.noPeriodsBody') : undefined} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('esg.periods')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('esg.period')}</th>
                  <th scope="col">{t('esg.covers')}</th>
                  <th scope="col">{t('esg.due')}</th>
                  <th scope="col">{t('esg.status')}</th>
                </tr>
              </thead>
              <tbody>
                {list.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <button type="button" className="link-button" aria-pressed={x.id === period?.id} onClick={() => set(x.id)}>
                        {x.code}
                      </button>
                    </td>
                    <td>{t('esg.range', { from: f.date(x.startsOn), to: f.date(x.endsOn) })}</td>
                    <td>{f.date(x.dueOn)}</td>
                    <td>{x.status === 'locked' ? t('esg.locked') : t('esg.open')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {period && (
        <Section
          title={t('esg.progress', { code: period.code })}
          actions={
            configure &&
            period.status === 'open' && (
              <Button size="small" onClick={() => setDialog('lock')}>
                {t('esg.lockPeriod')}
              </Button>
            )
          }
        >
          {values.isPending ? (
            <Loading lines={2} />
          ) : values.isError ? (
            <ErrorState error={values.error} onRetry={() => void values.refetch()} />
          ) : values.data.length === 0 ? (
            <p className="muted">{t('esg.noRequests')}</p>
          ) : (
            <>
              <div className="stats">
                {STATUSES.map((s) => (
                  <Stat key={s} value={count(s)} label={t(`esg.statusOf.${s}`)} tone={s === 'rejected' && count(s) ? 'high' : undefined} />
                ))}
              </div>
              <p className="small">{t('esg.approvedMeter', { approved: count('approved'), count: values.data.length })}</p>
              <h3 className="sub-head">{t('esg.outstanding')}</h3>
              {outstanding.length === 0 ? <p className="muted">{t('esg.nothingOutstanding')}</p> : <ValueTable rows={outstanding} caption={t('esg.outstanding')} />}
            </>
          )}
        </Section>
      )}
      {dialog === 'period' && <PeriodDialog onClose={() => setDialog('')} onCreated={set} />}
      {dialog === 'request' && period && <RequestDialog period={period} onClose={() => setDialog('')} />}
      {dialog === 'target' && period && <TargetDialog period={period} onClose={() => setDialog('')} />}
      {dialog === 'lock' && period && <LockDialog period={period} pending={count('submitted') + count('requested') + count('rejected')} onClose={() => setDialog('')} />}
    </>
  );
}

function PeriodDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [startsOn, setStart] = useState('');
  const [endsOn, setEnd] = useState('');
  const [dueOn, setDue] = useState('');
  const [shown, setShown] = useState(false);
  const errs = {
    code: !/^[A-Z0-9][A-Z0-9_-]{1,19}$/.test(code) ? t('esg.err.code') : undefined,
    startsOn: !startsOn ? t('esg.err.date') : undefined,
    endsOn: !endsOn ? t('esg.err.date') : endsOn <= startsOn ? t('esg.err.endAfter') : undefined,
    dueOn: !dueOn ? t('esg.err.date') : dueOn < endsOn ? t('esg.err.dueAfter') : undefined,
  };
  const m = useApiMutation({
    fn: async () => data<EsgPeriod>(await api.POST('/v1/esg/periods', { body: { code, startsOn, endsOn, dueOn } as never })),
    invalidate: [fk.periods],
    success: t('esg.periodCreated'),
    onDone: (r) => {
      onCreated(r.id);
      onClose();
    },
  });
  return (
    <FormDialog
      open
      title={t('esg.newPeriod')}
      description={t('esg.periodIntro')}
      submitLabel={t('esg.createPeriod')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField label={t('esg.periodCode')} required hint={t('esg.periodCodeHint')} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} error={shown ? errs.code : undefined} />
      <div className="form-row">
        <TextField label={t('esg.startsOn')} required type="date" value={startsOn} onChange={(e) => setStart(e.target.value)} error={shown ? errs.startsOn : undefined} />
        <TextField label={t('esg.endsOn')} required type="date" value={endsOn} onChange={(e) => setEnd(e.target.value)} error={shown ? errs.endsOn : undefined} />
      </div>
      <TextField label={t('esg.dueOn')} required type="date" hint={t('esg.dueHint')} value={dueOn} onChange={(e) => setDue(e.target.value)} error={shown ? errs.dueOn : undefined} />
    </FormDialog>
  );
}

function RequestDialog({ period, onClose }: { period: EsgPeriod; onClose: () => void }) {
  const { t } = useTranslation();
  const metrics = useEsgMetrics();
  const units = useOrgTree();
  const [codes, setCodes] = useState<string[]>([]);
  const [unitIds, setUnitIds] = useState<string[]>([]);
  const [owner, setOwner] = useState<Person | null>(null);
  const [shown, setShown] = useState(false);
  const inputs = (metrics.data ?? []).filter((m) => m.kind === 'input' && m.active);
  const errs = { codes: codes.length ? undefined : t('esg.err.metrics'), units: unitIds.length ? undefined : t('esg.err.units'), owner: owner ? undefined : t('esg.err.owner') };
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/esg/requests', { body: { periodId: period.id, metricCodes: codes, orgUnitIds: unitIds, ownerId: owner!.id } as never })),
    invalidate: [fk.values],
    success: t('esg.requested', { count: codes.length * unitIds.length, name: owner?.name ?? '' }),
    onDone: onClose,
  });
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <FormDialog
      open
      title={t('esg.requestTitle', { code: period.code })}
      description={t('esg.requestIntro')}
      submitLabel={t('esg.sendRequest')}
      busy={m.isPending}
      error={m.formError ?? (shown ? errs.codes || errs.units : undefined)}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <PersonPicker label={t('esg.owner')} required value={owner} onChange={setOwner} hint={t('esg.ownerHint')} error={shown ? errs.owner : undefined} />
      <fieldset className="checks">
        <legend className="field__label">{t('esg.units')}</legend>
        {orgOptions(units.data).map((o) => (
          <CheckboxField key={o.value} label={o.label.trim()} checked={unitIds.includes(o.value)} onChange={() => toggle(unitIds, setUnitIds, o.value)} />
        ))}
      </fieldset>
      <fieldset className="checks">
        <legend className="field__label">{t('esg.metricsToCollect')}</legend>
        {PILLARS.map((p) =>
          inputs
            .filter((x) => x.pillar === p)
            .map((x) => <CheckboxField key={x.code} label={t('esg.metricOption', { name: x.name, unit: x.unit })} checked={codes.includes(x.code)} onChange={() => toggle(codes, setCodes, x.code)} />),
        )}
      </fieldset>
    </FormDialog>
  );
}

function TargetDialog({ period, onClose }: { period: EsgPeriod; onClose: () => void }) {
  const { t } = useTranslation();
  const metrics = useEsgMetrics();
  const [code, setCode] = useState('');
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [shown, setShown] = useState(false);
  const metric = (metrics.data ?? []).find((m) => m.code === code);
  const errs = { code: code ? undefined : t('esg.err.metric'), value: value !== '' && Number.isFinite(Number(value)) ? undefined : t('esg.err.number') };
  const m = useApiMutation({
    fn: async () => data(await api.PUT('/v1/esg/targets', { body: { metricCode: code, periodId: period.id, value: Number(value), ...(note.trim() ? { note: note.trim() } : {}) } as never })),
    invalidate: [fk.summary, fk.brsr],
    success: t('esg.targetSaved'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('esg.targetTitle', { code: period.code })}
      description={t('esg.targetIntro')}
      submitLabel={t('esg.saveTarget')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <SelectField
        label={t('esg.metric')}
        required
        placeholder={t('esg.choose')}
        options={(metrics.data ?? []).filter((x) => x.active).map((x) => ({ value: x.code, label: `${x.name} (${x.unit})` }))}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        error={shown ? errs.code : undefined}
      />
      <TextField
        label={t('esg.target')}
        required
        inputMode="decimal"
        hint={metric ? (metric.higherIsBetter === false ? t('esg.lowerBetter', { unit: metric.unit }) : metric.higherIsBetter ? t('esg.higherBetter', { unit: metric.unit }) : metric.unit) : undefined}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        error={shown ? errs.value : undefined}
      />
      <TextAreaField label={t('esg.targetNote')} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
    </FormDialog>
  );
}

function LockDialog({ period, pending, onClose }: { period: EsgPeriod; pending: number; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/esg/periods/{id}/lock', { params: { path: { id: period.id } } })),
    invalidate: [fk.periods, fk.values, fk.summary],
    success: t('esg.periodLockedDone', { code: period.code }),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      danger
      title={t('esg.lockTitle', { code: period.code })}
      description={t('esg.lockIntro')}
      submitLabel={t('esg.lockPeriod')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => m.mutate(undefined)}
    >
      {pending > 0 ? <Banner>{t('esg.lockPending', { count: pending })}</Banner> : <p>{t('esg.lockAllDone')}</p>}
    </FormDialog>
  );
}

/** UES-03: figures waiting for review, approved by someone other than the person who sent them. */
export function ReviewPage() {
  const { t } = useTranslation();
  const { periods, list, period, set } = usePeriod();
  const [status, setStatus] = useState<EsgValueStatus | ''>('submitted');
  const values = useEsgValues({ periodId: period?.id ?? '', ...(status ? { status } : {}) });
  if (periods.isPending) return <Loading />;
  if (!period) return <Empty title={t('esg.noPeriods')} body={t('esg.noPeriodsBody')} />;
  return (
    <>
      <PageHeader title={t('esg.reviewTitle')} intro={t('esg.reviewIntro')} />
      <div className="panel filters">
        <div className="filters__row">
          <PeriodSelect list={list} value={period.id} onChange={set} />
          <div className="pills" role="group" aria-label={t('esg.status')}>
            {(['submitted', 'approved', 'rejected', 'requested', ''] as const).map((s) => (
              <button key={s || 'all'} type="button" className="pill" aria-pressed={status === s} onClick={() => setStatus(s)}>
                {s ? t(`esg.statusOf.${s}`) : t('esg.all')}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="panel">
        {values.isPending ? (
          <Loading />
        ) : values.isError ? (
          <ErrorState error={values.error} onRetry={() => void values.refetch()} />
        ) : values.data.length === 0 ? (
          <Empty title={status === 'submitted' ? t('esg.nothingToReview') : t('esg.noValues')} />
        ) : (
          <ValueTable rows={values.data} caption={t('esg.reviewTitle')} />
        )}
      </div>
    </>
  );
}

/** One figure: its history, evidence, and the submit or review step that is open to this person. */
export function EsgValuePage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const me = useMe();
  const q = useEsgValue(id);
  const v = useValue();
  const names = usePeopleNames(q.data ? [q.data.ownerId, q.data.submittedBy ?? '', q.data.reviewedBy ?? '', ...q.data.history.map((h) => h.actorId)].filter(Boolean) : []);
  const [dialog, setDialog] = useState<'' | 'submit' | 'review'>('');
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const x = q.data;
  const mine = x.ownerId === me.data?.user.id;
  const locked = x.periodStatus === 'locked';
  const canReview = x.status === 'submitted' && p.can('ESG', 'APPROVE') && x.submittedBy !== me.data?.user.id;
  return (
    <>
      <PageHeader
        back={mine ? <Link to="/work?tab=esg">{t('esg.myData')}</Link> : <Link to="/esg/review">{t('esg.nav.review')}</Link>}
        title={x.metricName ?? x.metricCode ?? t('esg.value')}
        intro={
          <>
            {x.orgUnit} · {x.period} · {t(`esg.statusOf.${x.status}`)}
          </>
        }
        actions={
          <>
            {canReview && (
              <Button variant="primary" onClick={() => setDialog('review')}>
                {t('esg.review')}
              </Button>
            )}
            {mine && !locked && x.status !== 'submitted' && (
              <Button variant={canReview ? undefined : 'primary'} onClick={() => setDialog('submit')}>
                {x.status === 'approved' ? t('esg.restate') : x.status === 'rejected' ? t('esg.resubmit') : t('esg.enterValue')}
              </Button>
            )}
          </>
        }
      />
      {locked && <Banner>{t('esg.lockedBanner')}</Banner>}
      {x.status === 'rejected' && x.reviewComment && <Banner tone="critical">{t('esg.sentBack', { comment: x.reviewComment })}</Banner>}
      {x.status === 'submitted' && x.submittedBy === me.data?.user.id && p.can('ESG', 'APPROVE') && <p className="small muted">{t('esg.notOwnReview')}</p>}
      <Facts
        items={[
          [t('esg.value'), v(x.value, x.unit)],
          [t('esg.owner'), names(x.ownerId)],
          [t('esg.due'), x.dueOn ? f.date(x.dueOn) : '—'],
          [t('esg.method'), x.method ?? '—'],
          [t('esg.restatements'), String(x.restatements)],
          ...(x.reviewedAt ? ([[t('esg.reviewed'), t('esg.reviewedText', { who: names(x.reviewedBy), when: f.date(x.reviewedAt) })]] as [string, string][]) : []),
        ]}
      />
      {x.comment && (
        <Section title={t('esg.comment')}>
          <p className="prose">{x.comment}</p>
        </Section>
      )}
      <Section title={t('esg.evidence')}>
        <p className="small muted">{x.evidenceIds.length ? t('esg.evidenceAttached', { count: x.evidenceIds.length }) : t('esg.noEvidenceAttached')}</p>
        <EvidencePanel objectType="ESG_VALUE" objectId={x.id} canUpload={mine && !locked} />
      </Section>
      <Section title={t('esg.history')}>
        {x.history.length === 0 ? (
          <p className="muted">{t('esg.noHistory')}</p>
        ) : (
          <ol className="plain rows">
            {x.history.map((h, i) => (
              <li key={i}>
                <span>
                  {t(`esg.event.${h.event}`, { defaultValue: h.event })}
                  {h.value !== null && ` · ${v(h.value, x.unit)}`}
                  <span className="t__sub">
                    {names(h.actorId)} · {f.dateTime(h.at)}
                    {h.comment && ` · ${h.comment}`}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>
      {dialog === 'submit' && <SubmitDialog value={x} onClose={() => setDialog('')} />}
      {dialog === 'review' && <ReviewDialog value={x} onClose={() => setDialog('')} />}
    </>
  );
}

function SubmitDialog({ value, onClose }: { value: EsgValue; onClose: () => void }) {
  const { t } = useTranslation();
  const docs = useDocuments('ESG_VALUE', value.id);
  const [amount, setAmount] = useState(value.value ?? '');
  const [method, setMethod] = useState(value.method ?? '');
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState<string[]>(value.evidenceIds);
  const [shown, setShown] = useState(false);
  const restating = value.status === 'approved';
  const errs = {
    amount: amount !== '' && Number.isFinite(Number(amount)) ? undefined : t('esg.err.number'),
    reason: restating && reason.trim().length < 10 ? t('esg.err.reason') : undefined,
  };
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/esg/values/{id}/submit', {
          params: { path: { id: value.id } },
          headers: ifMatch(value.version),
          body: {
            value: Number(amount),
            evidenceIds: evidence,
            ...(method.trim() ? { method: method.trim() } : {}),
            ...(comment.trim() ? { comment: comment.trim() } : {}),
            ...(restating ? { restatementReason: reason.trim() } : {}),
          } as never,
        }),
      ),
    invalidate: [fk.value(value.id), fk.myValues, fk.values],
    success: restating ? t('esg.restated') : t('esg.submitted'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={restating ? t('esg.restateTitle', { metric: value.metricName ?? value.metricCode }) : t('esg.submitTitle', { metric: value.metricName ?? value.metricCode })}
      description={restating ? t('esg.restateIntro') : t('esg.submitIntro', { unit: value.orgUnit ?? '' })}
      submitLabel={restating ? t('esg.sendRestatement') : t('esg.sendForReview')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField
        label={t('esg.valueIn', { unit: value.unit ?? '' })}
        required
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        error={shown ? errs.amount : m.fieldErrors.value}
      />
      {restating && (
        <TextAreaField
          label={t('esg.restatementReason')}
          required
          rows={2}
          hint={t('esg.restatementHint')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={shown ? errs.reason : undefined}
        />
      )}
      <TextAreaField label={t('esg.method')} rows={2} hint={t('esg.methodHint')} value={method} onChange={(e) => setMethod(e.target.value)} />
      <fieldset className="checks">
        <legend className="field__label">{t('esg.evidence')}</legend>
        {(docs.data ?? []).length === 0 && <p className="field__hint">{t('esg.noDocsYet')}</p>}
        {(docs.data ?? []).map((d) => (
          <CheckboxField key={d.id} label={d.title} checked={evidence.includes(d.id)} onChange={(e) => setEvidence(e.target.checked ? [...evidence, d.id] : evidence.filter((x) => x !== d.id))} />
        ))}
        <UploadButton target={{ objectType: 'ESG_VALUE', objectId: value.id }} label={t('esg.uploadEvidence')} onDone={(d) => setEvidence((e) => [...e, d.id])} />
      </fieldset>
      <TextAreaField label={t('esg.comment')} rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
    </FormDialog>
  );
}

function ReviewDialog({ value, onClose }: { value: EsgValue; onClose: () => void }) {
  const { t } = useTranslation();
  const v = useValue();
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [comment, setComment] = useState('');
  const [shown, setShown] = useState(false);
  const err = decision === 'reject' && comment.trim().length < 5 ? t('esg.err.sendBack') : undefined;
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/esg/values/{id}/review', {
          params: { path: { id: value.id } },
          headers: ifMatch(value.version),
          body: { decision, ...(comment.trim() ? { comment: comment.trim() } : {}) } as never,
        }),
      ),
    invalidate: [fk.value(value.id), fk.values, fk.summary, fk.brsr],
    success: decision === 'approve' ? t('esg.approved') : t('esg.sentBackDone'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('esg.reviewValueTitle', { metric: value.metricName ?? value.metricCode })}
      description={t('esg.reviewValueIntro', { value: v(value.value, value.unit), unit: value.orgUnit ?? '' })}
      submitLabel={decision === 'approve' ? t('esg.approve') : t('esg.sendBack')}
      danger={decision === 'reject'}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <fieldset className="checks">
        <legend className="field__label">{t('esg.decision')}</legend>
        {(['approve', 'reject'] as const).map((d) => (
          <label key={d} className="check">
            <input type="radio" name="decision" value={d} checked={decision === d} onChange={() => setDecision(d)} />
            <span>{d === 'approve' ? t('esg.approve') : t('esg.sendBack')}</span>
          </label>
        ))}
      </fieldset>
      <TextAreaField
        label={decision === 'reject' ? t('esg.whatToFix') : t('esg.comment')}
        required={decision === 'reject'}
        rows={3}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        error={shown ? err : undefined}
      />
    </FormDialog>
  );
}

/** My work: the figures this person was asked for, newest year first. */
export function MyEsgData() {
  const { t } = useTranslation();
  const f = useFormat();
  const q = useMyEsgValues();
  const [editing, setEditing] = useState<EsgValue | null>(null);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <Empty title={t('esg.noneAsked')} body={t('esg.noneAskedBody')} />;
  const periods = [...new Set(q.data.map((v) => v.period ?? ''))].sort().reverse();
  const todo = q.data.filter((v) => v.status === 'requested' || v.status === 'rejected').length;
  return (
    <div className="stack">
      {todo > 0 && <Banner>{t('esg.toDo', { count: todo })}</Banner>}
      {periods.map((pc) => {
        const rows = q.data.filter((v) => (v.period ?? '') === pc);
        return (
          <section key={pc} className="esg-month" aria-labelledby={`esg-${pc}`}>
            <h3 id={`esg-${pc}`} className="sub-head">
              {t('esg.periodDue', { code: pc, date: rows[0]?.dueOn ? f.date(rows[0].dueOn) : '—' })}
            </h3>
            <ValueTable
              rows={rows}
              caption={pc}
              action={(v) =>
                v.status === 'requested' || v.status === 'rejected' ? (
                  <Button size="small" onClick={() => setEditing(v)}>
                    {v.status === 'rejected' ? t('esg.resubmitFor', { metric: v.metricName }) : t('esg.enterFor', { metric: v.metricName })}
                  </Button>
                ) : null
              }
            />
          </section>
        );
      })}
      {editing && <SubmitDialog value={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const formulaText = (m: EsgMetric) =>
  m.formula ? `(${m.formula.num.join(' + ')})${m.formula.den?.length ? ` ÷ (${m.formula.den.join(' + ')})` : ''}${m.formula.scale && m.formula.scale !== 1 ? ` × ${m.formula.scale}` : ''}` : '';

/** UES-01: the metric catalog, BRSR Core references and custom metrics. */
export function MetricsPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const q = useEsgMetrics();
  const [open, setOpen] = useState(false);
  const toggle = useApiMutation({
    fn: async (m: EsgMetric) => data(await api.PATCH('/v1/esg/metrics/{id}', { params: { path: { id: m.id } }, body: { active: !m.active } as never })),
    invalidate: [fk.metrics],
    success: (r) => ((r as EsgMetric).active ? t('esg.metricOn') : t('esg.metricOff')),
  });
  const configure = p.can('ESG', 'CONFIGURE');
  return (
    <>
      <PageHeader
        title={t('esg.metricsTitle')}
        intro={t('esg.metricsIntro')}
        actions={
          configure && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              {t('esg.newMetric')}
            </Button>
          )
        }
      />
      {toggle.formError && <Banner tone="critical">{toggle.formError}</Banner>}
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        PILLARS.map((pl) => {
          const rows = q.data.filter((m) => m.pillar === pl).sort((a, b) => a.topic.localeCompare(b.topic) || a.name.localeCompare(b.name));
          return rows.length ? (
            <Section key={pl} title={t(`esg.pillar.${pl}`)}>
              <div className="table-wrap">
                <table className="t">
                  <caption className="visually-hidden">{t(`esg.pillar.${pl}`)}</caption>
                  <thead>
                    <tr>
                      <th scope="col" style={{ width: '38%' }}>
                        {t('esg.metric')}
                      </th>
                      <th scope="col">{t('esg.topic')}</th>
                      <th scope="col">{t('esg.unitOfMeasure')}</th>
                      <th scope="col">{t('esg.how')}</th>
                      <th scope="col">{t('esg.brsr')}</th>
                      {configure && (
                        <th scope="col">
                          <span className="visually-hidden">{t('esg.actions')}</span>
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((m) => (
                      <tr key={m.id}>
                        <td>
                          {m.name}
                          <span className="t__sub">
                            <span className="num">{m.code}</span>
                            {m.source !== 'seed' && ` · ${t('esg.custom')}`}
                            {!m.active && ` · ${t('esg.inactive')}`}
                          </span>
                        </td>
                        <td>{m.topic}</td>
                        <td>{m.unit}</td>
                        <td>
                          {m.kind === 'derived' ? t('esg.derivedFrom', { formula: formulaText(m) }) : t('esg.collected', { how: t(`esg.agg.${m.aggregation}`, { defaultValue: m.aggregation ?? '' }) })}
                        </td>
                        <td>{m.brsrAttribute ? t('esg.attributeShort', { n: m.brsrAttribute, ref: m.brsrRef ?? '' }) : '—'}</td>
                        {configure && (
                          <td>
                            <Button size="small" variant="quiet" busy={toggle.isPending && toggle.variables?.id === m.id} onClick={() => toggle.mutate(m)}>
                              {m.active ? t('esg.deactivate', { name: m.name }) : t('esg.activate', { name: m.name })}
                            </Button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          ) : null;
        })
      )}
      {open && <MetricDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function MetricDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const metrics = useEsgMetrics();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [pillar, setPillar] = useState<EsgPillar>('E');
  const [topic, setTopic] = useState('');
  const [unit, setUnit] = useState('');
  const [kind, setKind] = useState<'input' | 'derived'>('input');
  const [aggregation, setAggregation] = useState('sum');
  const [num, setNum] = useState('');
  const [den, setDen] = useState('');
  const [scale, setScale] = useState('');
  const [decimals, setDecimals] = useState('2');
  const [better, setBetter] = useState('');
  const [shown, setShown] = useState(false);
  const inputs = (metrics.data ?? []).filter((m) => m.kind === 'input');
  const errs = {
    code: /^[A-Z][A-Z0-9_]{1,39}$/.test(code) ? undefined : t('esg.err.metricCode'),
    name: name.trim().length >= 3 ? undefined : t('esg.err.name'),
    topic: topic.trim().length >= 2 ? undefined : t('esg.err.topic'),
    unit: unit.trim() ? undefined : t('esg.err.unit'),
    num: kind === 'derived' && !num ? t('esg.err.numerator') : undefined,
    scale: scale && !(Number(scale) > 0) ? t('esg.err.scale') : undefined,
  };
  const body = {
    code,
    name: name.trim(),
    pillar,
    topic: topic.trim(),
    unit: unit.trim(),
    decimals: Number(decimals),
    ...(better ? { higherIsBetter: better === 'higher' } : {}),
    ...(kind === 'input' ? { aggregation } : { formula: { num: [num], ...(den ? { den: [den] } : {}), ...(scale ? { scale: Number(scale) } : {}) } }),
  };
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/esg/metrics', { body: body as never })),
    invalidate: [fk.metrics],
    success: t('esg.metricCreated'),
    onDone: onClose,
  });
  const inputOptions = inputs.map((x) => ({ value: x.code, label: `${x.name} (${x.unit})` }));
  return (
    <FormDialog
      open
      title={t('esg.newMetric')}
      description={t('esg.metricIntro')}
      submitLabel={t('esg.createMetric')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <div className="form-row">
        <TextField
          label={t('esg.metricCode')}
          required
          hint={t('esg.metricCodeHint')}
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))}
          error={shown ? errs.code : m.fieldErrors.code}
        />
        <SelectField label={t('esg.pillarLabel')} options={PILLARS.map((p) => ({ value: p, label: t(`esg.pillar.${p}`) }))} value={pillar} onChange={(e) => setPillar(e.target.value as EsgPillar)} />
      </div>
      <TextField label={t('esg.metricName')} required value={name} onChange={(e) => setName(e.target.value)} error={shown ? errs.name : undefined} />
      <div className="form-row">
        <TextField label={t('esg.topic')} required value={topic} onChange={(e) => setTopic(e.target.value)} error={shown ? errs.topic : undefined} />
        <TextField label={t('esg.unitOfMeasure')} required value={unit} onChange={(e) => setUnit(e.target.value)} error={shown ? errs.unit : undefined} />
      </div>
      <fieldset className="checks">
        <legend className="field__label">{t('esg.how')}</legend>
        {(['input', 'derived'] as const).map((k) => (
          <label key={k} className="check">
            <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
            <span>
              {t(`esg.kind.${k}`)}
              <span className="field__hint">{t(`esg.kindHint.${k}`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {kind === 'input' ? (
        <SelectField
          label={t('esg.aggregation')}
          options={['sum', 'avg', 'max', 'min'].map((a) => ({ value: a, label: t(`esg.agg.${a}`) }))}
          value={aggregation}
          onChange={(e) => setAggregation(e.target.value)}
        />
      ) : (
        <>
          <SelectField
            label={t('esg.numerator')}
            required
            placeholder={t('esg.choose')}
            options={inputOptions}
            value={num}
            onChange={(e) => setNum(e.target.value)}
            error={shown ? errs.num : undefined}
          />
          <SelectField label={t('esg.denominator')} placeholder={t('esg.noDenominator')} options={inputOptions} value={den} onChange={(e) => setDen(e.target.value)} />
          <TextField label={t('esg.scale')} inputMode="decimal" hint={t('esg.scaleHint')} value={scale} onChange={(e) => setScale(e.target.value)} error={shown ? errs.scale : undefined} />
        </>
      )}
      <div className="form-row">
        <SelectField label={t('esg.decimals')} options={['0', '1', '2', '3', '4'].map((d) => ({ value: d, label: d }))} value={decimals} onChange={(e) => setDecimals(e.target.value)} />
        <SelectField
          label={t('esg.direction')}
          placeholder={t('esg.noDirection')}
          options={[
            { value: 'higher', label: t('esg.higherIsBetter') },
            { value: 'lower', label: t('esg.lowerIsBetter') },
          ]}
          value={better}
          onChange={(e) => setBetter(e.target.value)}
        />
      </div>
    </FormDialog>
  );
}

/** UES-05: climate risks on the register by physical or transition type and time horizon. */
export function ClimatePage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const q = useClimate();
  const [open, setOpen] = useState(false);
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const cell = (c: ClimateType, h: (typeof HORIZONS)[number]) => q.data.matrix.find((m) => m.climateType === c && m.timeHorizon === h);
  const total = q.data.risks.reduce((s, r) => s + (r.financialImpact ?? 0), 0);
  return (
    <>
      <PageHeader
        title={t('esg.climateTitle')}
        intro={t('esg.climateIntro')}
        actions={
          p.can('RISK', 'CHANGE') && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              {t('esg.tagRisk')}
            </Button>
          )
        }
      />
      <div className="stats">
        <Stat value={q.data.risks.length} label={t('esg.climateRisks')} />
        <Stat value={total ? f.inr(total) : '—'} label={t('esg.estimatedImpact')} />
      </div>
      {q.data.risks.length === 0 ? (
        <Empty title={t('esg.noClimate')} body={t('esg.noClimateBody')} />
      ) : (
        <>
          <Section title={t('esg.byTypeHorizon')}>
            <div className="table-wrap">
              <table className="t">
                <caption className="visually-hidden">{t('esg.byTypeHorizon')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('esg.climateType')}</th>
                    {HORIZONS.map((h) => (
                      <th key={h} scope="col">
                        {t(`esg.horizon.${h}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {CLIMATE_TYPES.map((c) => (
                    <tr key={c}>
                      <th scope="row">{t(`esg.climate.${c}`)}</th>
                      {HORIZONS.map((h) => {
                        const m = cell(c, h);
                        return (
                          <td key={h}>
                            {m ? (
                              <>
                                {t('esg.risksN', { count: m.risks })}
                                {m.impact ? <span className="t__sub">{f.inr(m.impact)}</span> : null}
                              </>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
          <Section title={t('esg.climateRisks')}>
            <ul className="plain rows">
              {q.data.risks.map((r) => (
                <li key={r.id}>
                  <span>
                    <Link to={`/risks/${r.id}`}>
                      <span className="num">{r.riskNo}</span> {r.title}
                    </Link>
                    <span className="t__sub">
                      {t(`esg.climate.${r.climateType}`)} · {t(`esg.horizon.${r.timeHorizon}`)}
                      {r.scenario && ` · ${r.scenario}`}
                    </span>
                  </span>
                  <span className="num">{r.financialImpact ? f.inr(r.financialImpact) : '—'}</span>
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}
      {open && <ClimateDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ClimateDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [risk, setRisk] = useState<PickedRisk | null>(null);
  const [type, setType] = useState<ClimateType>('physical_acute');
  const [horizon, setHorizon] = useState<(typeof HORIZONS)[number]>('medium');
  const [scenario, setScenario] = useState('');
  const [impact, setImpact] = useState('');
  const [shown, setShown] = useState(false);
  const errs = { risk: risk ? undefined : t('esg.err.risk'), impact: impact && !(Number(impact) >= 0) ? t('esg.err.number') : undefined };
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/risks/{id}/climate', {
          params: { path: { id: risk!.id } },
          body: { climateType: type, timeHorizon: horizon, ...(scenario.trim() ? { scenario: scenario.trim() } : {}), ...(impact ? { financialImpact: Number(impact) } : {}) } as never,
        }),
      ),
    invalidate: [fk.climate],
    success: t('esg.tagged'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('esg.tagRisk')}
      description={t('esg.tagIntro')}
      submitLabel={t('esg.saveClimate')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <RiskSearch label={t('esg.risk')} value={risk} onChange={setRisk} error={shown ? errs.risk : undefined} />
      <div className="form-row">
        <SelectField
          label={t('esg.climateType')}
          options={CLIMATE_TYPES.map((c) => ({ value: c, label: t(`esg.climate.${c}`) }))}
          value={type}
          onChange={(e) => setType(e.target.value as ClimateType)}
        />
        <SelectField
          label={t('esg.timeHorizon')}
          options={HORIZONS.map((h) => ({ value: h, label: t(`esg.horizon.${h}`) }))}
          value={horizon}
          onChange={(e) => setHorizon(e.target.value as (typeof HORIZONS)[number])}
        />
      </div>
      <TextField label={t('esg.scenario')} hint={t('esg.scenarioHint')} value={scenario} onChange={(e) => setScenario(e.target.value)} />
      <TextField
        label={t('esg.financialImpact')}
        inputMode="decimal"
        hint={t('esg.financialImpactHint')}
        value={impact}
        onChange={(e) => setImpact(e.target.value)}
        error={shown ? errs.impact : undefined}
      />
    </FormDialog>
  );
}
