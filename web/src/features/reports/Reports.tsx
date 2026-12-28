import { useEffect, useState } from 'react';
import { Link, Navigate, Outlet, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useCategories, useOrgTree } from '../../api/admin-queries';
import { downloadFile, ek, useAuditorDashboard, useBoardPack, useBoardPacks, useControlOwnerDashboard, useCroDashboard, useHeatCell, useHeatmap, useSchedules, type HeatFilter } from '../../api/event-queries';
import type { BoardPack } from '../../api/models';
import { useMe } from '../../api/queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Terrain, type TerrainPoint } from '../../ui/Terrain';
import { orgOptions } from '../admin/People';
import { Eff } from '../controls/Controls';
import { ClockBadge } from '../events/Events';

export function ReportsLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/reports/dashboards', label: t('rp.nav.dashboards'), show: p.can('REPORT', 'DISPLAY') || p.can('CONTROL', 'DISPLAY') || p.can('AUDIT_LOG', 'DISPLAY') },
    { to: '/reports/heatmap', label: t('rp.nav.heatmap'), show: p.can('RISK', 'DISPLAY') },
    { to: '/reports/board-packs', label: t('rp.nav.packs'), show: p.can('BOARD_PACK', 'DISPLAY') || p.can('BOARD_PACK', 'PREPARE') },
    { to: '/reports/exports', label: t('rp.nav.exports'), show: p.can('REPORT', 'EXPORT') },
    { to: '/reports/saved', label: t('rp.nav.saved'), show: p.can('REPORT', 'DISPLAY') },
    { to: '/reports/designer', label: t('rp.nav.designer'), show: p.can('REPORT', 'DISPLAY') },
    { to: '/reports/trends', label: t('rp.nav.trends'), show: p.can('REPORT', 'DISPLAY') },
    { to: '/reports/data', label: t('rp.nav.data'), show: p.can('REPORT', 'DISPLAY') },
    { to: '/reports/narratives', label: t('rp.nav.narratives'), show: p.can('REPORT', 'DISPLAY') },
  ].filter((i) => i.show);
  return (
    <div className="area">
      <SubNav label={t('rp.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

export function ReportsHome() {
  const p = usePermissions();
  const to = p.can('REPORT', 'DISPLAY') ? '/reports/dashboards' : p.can('BOARD_PACK', 'DISPLAY') ? '/reports/board-packs' : '/reports/heatmap';
  return <Navigate to={to} replace />;
}

function Stat({ label, value, note, tone }: { label: string; value: React.ReactNode; note?: string; tone?: 'bad' }) {
  return (
    <div className={`stat${tone === 'bad' ? ' stat--bad' : ''}`}>
      <span className="stat__label">{label}</span>
      <b className="stat__value num">{value}</b>
      {note && <span className="stat__note">{note}</span>}
    </div>
  );
}

function CroView() {
  const { t } = useTranslation();
  const f = useFormat();
  const d = useCroDashboard();
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const x = d.data;
  const issues = Object.values(x.openIssues.bySeverity).reduce((a, b) => a + (b ?? 0), 0);
  const net = x.incidents.netLossYtd.find((n) => n.currency === 'INR');
  return (
    <div className="stack">
      <div className="stats">
        <Stat label={t('rp.aboveAppetite')} value={x.openAppetiteBreaches + x.openKriAppetiteBreaches} tone={x.openAppetiteBreaches + x.openKriAppetiteBreaches ? 'bad' : undefined} note={t('rp.breachesNote', { risks: x.openAppetiteBreaches, kris: x.openKriAppetiteBreaches })} />
        <Stat label={t('rp.kriRed')} value={x.kriStatus.red ?? 0} tone={x.kriStatus.red ? 'bad' : undefined} note={t('rp.kriNote', { amber: x.kriStatus.amber ?? 0, green: x.kriStatus.green ?? 0 })} />
        <Stat label={t('rp.openIssues')} value={issues} note={t('rp.overdueN', { count: x.openIssues.overdue })} tone={x.openIssues.overdue ? 'bad' : undefined} />
        <Stat label={t('rp.openActions')} value={x.actions.open} note={t('rp.overdueN', { count: x.actions.overdue })} tone={x.actions.overdue ? 'bad' : undefined} />
        <Stat label={t('rp.incidentsYtd')} value={x.incidents.ytd} note={t('rp.openN', { count: x.incidents.open })} />
        <Stat label={t('rp.netLossYtd')} value={net ? f.inr(Number(net.net)) : '₹0'} />
        <Stat label={t('rp.testsFailed')} value={x.controlTestsLast12Months.ineffective ?? 0} note={t('rp.testsNote', { ok: x.controlTestsLast12Months.effective ?? 0 })} tone={x.controlTestsLast12Months.ineffective ? 'bad' : undefined} />
      </div>
      {x.pendingRegulatoryClocks.length > 0 && (
        <Section title={t('rp.regulatorDeadlines')}>
          <ul className="plain rows">
            {x.pendingRegulatoryClocks.map((c) => (
              <li key={c.id}>
                <span>
                  <b>{c.regulator}</b> <span className="num muted">{c.ruleCode}</span>
                  <span className="t__sub num">{c.incidentNo}</span>
                </span>
                <ClockBadge c={{ dueAt: c.dueAt, status: c.overdue ? 'overdue' : 'pending', regulator: c.regulator }} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title={t('rp.topRisks')} actions={<span className="muted">{Object.entries(x.risksByResidualBand).map(([b, n]) => `${t(`severity.${b.toLowerCase()}`, { defaultValue: t('rp.unscored') })} ${n}`).join(' · ')}</span>}>
        <ul className="plain rows">
          {x.topRisks.map((r) => (
            <li key={r.id}>
              <Link to={`/risks/${r.id}`}>
                <span className="num muted">{r.riskNo}</span> {r.title}
              </Link>
              <span style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                {r.appetiteBreached && <span className="late">{t('risk.above')}</span>}
                <SeverityChip band={r.residualBand} score={Number(r.residualScore)} />
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <p className="field__hint">{t('rp.generatedAt', { date: f.dateTime(x.generatedAt) })}</p>
    </div>
  );
}

function ControlOwnerView() {
  const { t } = useTranslation();
  const f = useFormat();
  const d = useControlOwnerDashboard();
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const x = d.data;
  return (
    <div className="stack">
      <div className="stats">
        <Stat label={t('rp.myControls')} value={x.controls.length} />
        <Stat label={t('rp.attestationsDue', { period: x.period })} value={x.attestationsDue} tone={x.attestationsDue ? 'bad' : undefined} />
        <Stat label={t('rp.openIssues')} value={x.issues.length} />
      </div>
      <Section title={t('rp.myControls')}>
        {x.controls.length === 0 ? (
          <Empty title={t('rp.noControls')} />
        ) : (
          <ul className="plain rows">
            {x.controls.map((c) => (
              <li key={c.id}>
                <Link to={`/controls/${c.id}`}>
                  <span className="num muted">{c.controlNo}</span> {c.title}
                </Link>
                <span>{c.lastTestResult ? <Eff value={c.lastTestResult} /> : <span className="muted">{t('ctl.eff.not_tested')}</span>}</span>
                <span className={c.attestationDue ? 'late' : 'muted'}>{c.attestationDue ? t('rp.attestDue', { period: x.period }) : t(`ctl.att.${c.attestation}`, { defaultValue: '' })}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {x.issues.length > 0 && (
        <Section title={t('rp.issuesOnMyControls')}>
          <ul className="plain rows">
            {x.issues.map((i) => (
              <li key={i.id}>
                <Link to={`/events/issues/${i.id}`}>
                  <span className="num muted">{i.issueNo}</span> {i.title}
                </Link>
                <span className="muted">{i.dueDate ? t('risk.dueOn', { date: f.shortDate(i.dueDate) }) : ''}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function AuditorView() {
  const { t } = useTranslation();
  const f = useFormat();
  const d = useAuditorDashboard();
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const x = d.data;
  const changes = x.changesLast30Days.reduce((s, c) => s + c.n, 0);
  return (
    <div className="stack">
      <div className="stats">
        <Stat label={t('rp.lastAnchor')} value={x.lastAnchor ? f.date(x.lastAnchor.anchorDate) : t('rp.none')} note={x.lastAnchor ? t('rp.headSeq', { seq: x.lastAnchor.headSeq }) : t('rp.noAnchorYet')} />
        <Stat label={t('rp.changes30')} value={changes} />
        <Stat label={t('rp.testsSigned90')} value={x.testsSignedOffLast90Days} />
        <Stat label={t('rp.validationQueue')} value={x.issuesAwaitingValidation.length} />
        <Stat label={t('rp.lateSubmissions')} value={x.lateRegulatorySubmissions.length} tone={x.lateRegulatorySubmissions.length ? 'bad' : undefined} />
      </div>
      <div className="form-row">
        <Section title={t('rp.changesByType')}>
          <ul className="plain bars">
            {x.changesLast30Days.slice(0, 10).map((c) => (
              <li key={c.objectType}>
                <span>{t(`objects.${c.objectType}`, { defaultValue: c.objectType.replace(/_/g, ' ').toLowerCase() })}</span>
                <span className="bar" aria-hidden="true">
                  <span style={{ width: `${(c.n / Math.max(...x.changesLast30Days.map((y) => y.n))) * 100}%` }} />
                </span>
                <b className="num">{c.n}</b>
              </li>
            ))}
          </ul>
        </Section>
        <Section title={t('rp.securityEvents')}>
          {x.securityEvents.length === 0 ? (
            <p className="muted">{t('rp.noSecurityEvents')}</p>
          ) : (
            <ul className="plain rows">
              {x.securityEvents.map((e) => (
                <li key={e.eventType}>
                  <span>{e.eventType.replace(/_/g, ' ')}</span>
                  <span className="num">{e.n}</span>
                  <span className="muted">{f.shortDate(e.lastAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      {x.issuesAwaitingValidation.length > 0 && (
        <Section title={t('rp.validationQueue')}>
          <ul className="plain rows">
            {x.issuesAwaitingValidation.map((i) => (
              <li key={i.id}>
                <Link to={`/events/issues/${i.id}`}>
                  <span className="num muted">{i.issueNo}</span> {i.title}
                </Link>
                <span className="muted">{f.shortDate(i.validationRequestedAt)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {x.lateRegulatorySubmissions.length > 0 && (
        <Section title={t('rp.lateSubmissions')}>
          <ul className="plain rows">
            {x.lateRegulatorySubmissions.map((l, n) => (
              <li key={n}>
                <span className="num">
                  {l.incidentNo} · {l.ruleCode}
                </span>
                <span className="late">{l.submittedAt ? t('rp.submittedLate', { date: f.dateTime(l.submittedAt) }) : t('rp.notSubmitted', { date: f.dateTime(l.dueAt) })}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/** Role dashboards (URP-02): each person sees the views their role can open; the risk owner's is the home page. */
export function DashboardsPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const [params, setParams] = useSearchParams();
  const views = [
    { id: 'cro', show: p.can('REPORT', 'DISPLAY') },
    { id: 'control-owner', show: p.can('CONTROL', 'DISPLAY') || p.can('CONTROL', 'ATTEST') },
    { id: 'auditor', show: p.can('AUDIT_LOG', 'DISPLAY') },
  ].filter((v) => v.show);
  const view = views.find((v) => v.id === params.get('view'))?.id ?? views[0]?.id;
  return (
    <>
      <PageHeader title={t('rp.dashboards')} intro={t('rp.dashboardsIntro')} />
      {views.length > 1 && (
        <div className="pills" role="group" aria-label={t('rp.whichView')}>
          {views.map((v) => (
            <button key={v.id} type="button" className="pill" aria-pressed={view === v.id} onClick={() => setParams({ view: v.id }, { replace: true })}>
              {t(`rp.view.${v.id}`)}
            </button>
          ))}
          <Link to="/" className="pill">
            {t('rp.view.risk-owner')}
          </Link>
        </div>
      )}
      {view === 'cro' ? <CroView /> : view === 'control-owner' ? <ControlOwnerView /> : view === 'auditor' ? <AuditorView /> : <Empty title={t('rp.noDashboards')} />}
    </>
  );
}

/** Heatmap with drill-down (URP-01): the terrain, then the risks behind the chosen point. */
export function HeatmapPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [params, setParams] = useSearchParams();
  const units = useOrgTree();
  const cats = useCategories();
  const filter: HeatFilter = { scoreType: params.get('type') === 'inherent' ? 'inherent' : 'residual', orgUnitId: params.get('unit') ?? undefined, categoryId: params.get('cat') ?? undefined };
  const l = Number(params.get('l'));
  const i = Number(params.get('i'));
  const cell = l && i ? { likelihood: l, impact: i } : null;
  const map = useHeatmap(filter);
  const drill = useHeatCell(filter, cell);
  const names = usePeopleNames(drill.data?.map((r) => r.ownerId) ?? []);
  const unitMap = byId(units.data);
  const set = (k: string, v?: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k !== 'l' && k !== 'i') {
      n.delete('l');
      n.delete('i');
    }
    setParams(n, { replace: true });
  };
  const base = new URLSearchParams(params);
  const points: TerrainPoint[] = (map.data?.cells ?? []).map((c) => {
    const q = new URLSearchParams(base);
    q.set('l', String(c.likelihood));
    q.set('i', String(c.impact));
    return {
      id: `${c.likelihood}-${c.impact}`,
      label: t('rp.cellLabel', { count: c.count }),
      likelihood: c.likelihood,
      impact: c.impact,
      level: c.band.toLowerCase() as never,
      count: c.count,
      note: t('rp.cellNote', { count: c.count, max: c.maxScore }),
      href: `/reports/heatmap?${q.toString()}`,
    };
  });
  const bands = map.data?.bands ?? [];
  useEffect(() => {
    if (cell) document.getElementById('drill')?.scrollIntoView?.({ block: 'nearest' });
  }, [l, i]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <PageHeader title={t('rp.heatmap')} intro={map.data ? t('rp.heatmapIntro', { count: map.data.cells.reduce((s, c) => s + c.count, 0) }) : undefined} />
      <div className="panel filters">
        <div className="filters__row">
          <SelectField filter label={t('rp.scoreType')} options={[{ value: 'residual', label: t('risk.residual') }, { value: 'inherent', label: t('risk.inherent') }]} value={filter.scoreType} onChange={(e) => set('type', e.target.value === 'residual' ? undefined : e.target.value)} />
          <SelectField filter label={t('admin.user.orgUnitId')} placeholder={t('risk.any')} options={orgOptions(units.data)} value={filter.orgUnitId ?? ''} onChange={(e) => set('unit', e.target.value || undefined)} />
          <SelectField filter label={t('risk.category')} placeholder={t('risk.any')} options={(cats.data ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.name}` }))} value={filter.categoryId ?? ''} onChange={(e) => set('cat', e.target.value || undefined)} />
        </div>
        <div style={{ padding: 16 }}>
          {map.isPending ? (
            <Loading />
          ) : map.isError ? (
            <ErrorState error={map.error} onRetry={() => void map.refetch()} />
          ) : points.length === 0 ? (
            <Empty title={t('rp.noScored')} body={t('rp.noScoredBody')} />
          ) : (
            <Terrain title={t('rp.heatmapTitle', { type: t(`risk.${filter.scoreType}`) })} points={points} levels={{ likelihood: map.data.likelihoodLevels, impact: map.data.impactLevels }} contours={bands.slice(0, -1).map((b) => b.max)} />
          )}
          {(map.data?.unplotted ?? 0) > 0 && <p className="field__hint">{t('rp.unplotted', { count: map.data!.unplotted })}</p>}
        </div>
      </div>
      {cell && (
        <section id="drill" className="panel" style={{ marginTop: 20 }} aria-labelledby="drill-h">
          <div className="cov-item__head">
            <h2 id="drill-h" className="panel__title">
              {t('rp.drillTitle', { l: cell.likelihood, i: cell.impact })}
            </h2>
            <Button size="small" variant="quiet" onClick={() => { const n = new URLSearchParams(params); n.delete('l'); n.delete('i'); setParams(n, { replace: true }); }}>
              {t('action.close')}
            </Button>
          </div>
          {drill.isPending ? (
            <Loading lines={2} />
          ) : drill.isError ? (
            <ErrorState error={drill.error} />
          ) : drill.data.length === 0 ? (
            <Empty title={t('rp.drillEmpty')} />
          ) : (
            <ul className="plain rows">
              {drill.data.map((r) => (
                <li key={r.id}>
                  <span>
                    <Link to={`/risks/${r.id}`}>
                      <span className="num muted">{r.riskNo}</span> {r.title}
                    </Link>
                    <span className="t__sub">
                      {names(r.ownerId)} · {unitMap.get(r.orgUnitId)?.name ?? ''}
                    </span>
                  </span>
                  <SeverityChip band={r.bandCode} score={Number(r.score)} />
                </li>
              ))}
            </ul>
          )}
          <p className="field__hint">{t('rp.asOf', { date: f.dateTime(new Date()) })}</p>
        </section>
      )}
    </>
  );
}

/* ---------- Board packs (URP-03, URP-04) ---------- */

const SECTIONS = ['summary', 'risks', 'appetite', 'controls', 'incidents', 'issues', 'outlook'] as const;

function NewPack({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const now = new Date();
  const [period, setPeriod] = useState(`${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`);
  const m = useApiMutation({
    fn: async () => data<{ id: string }>(await api.POST('/v1/board-packs', { body: { period } })),
    invalidate: [ek.packs],
    success: t('rp.packCreated'),
    onDone: onClose,
  });
  const ok = /^\d{4}-(Q[1-4]|H[12]|FY)$/.test(period);
  return (
    <FormDialog open title={t('rp.newPack')} description={t('rp.newPackIntro')} submitLabel={t('rp.assemble')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => ok && m.mutate(undefined)}>
      <TextField label={t('ctl.period')} required value={period} onChange={(e) => setPeriod(e.target.value.toUpperCase())} hint={t('rp.packPeriodHint')} error={ok ? undefined : t('rp.packPeriodBad')} />
    </FormDialog>
  );
}

export function PacksPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const packs = useBoardPacks();
  const [creating, setCreating] = useState(false);
  const preparer = p.can('BOARD_PACK', 'PREPARE');
  return (
    <>
      <PageHeader
        title={preparer ? t('rp.packs') : t('rp.portal')}
        intro={preparer ? t('rp.packsIntro') : t('rp.portalIntro')}
        actions={
          <Can object="BOARD_PACK" activity="PREPARE">
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('rp.newPack')}
            </Button>
          </Can>
        }
      />
      {packs.isPending ? (
        <Loading />
      ) : packs.isError ? (
        <ErrorState error={packs.error} onRetry={() => void packs.refetch()} />
      ) : packs.data.length === 0 ? (
        <Empty title={preparer ? t('rp.noPacks') : t('rp.noReleased')} body={preparer ? t('rp.noPacksBody') : undefined} />
      ) : (
        <ul className="fws">
          {packs.data.map((x) => (
            <li key={x.id} className="fw">
              <Link to={`/reports/board-packs/${x.id}`} className="fw__link">
                <span className="muted">{t('rp.boardPack')}</span>
                <b>{x.period}</b>
              </Link>
              <span className={`reqstatus reqstatus--${x.status === 'released' ? 'accepted' : x.status === 'rejected' ? 'rejected' : 'submitted'}`}>{t(`rp.packStatus.${x.status}`, { defaultValue: x.status })}</span>
              <span className="t__sub">{x.releasedAt ? t('rp.releasedOn', { date: f.date(x.releasedAt) }) : t('rp.frozenOn', { date: f.date(x.frozenAt) })}</span>
            </li>
          ))}
        </ul>
      )}
      {creating && <NewPack onClose={() => setCreating(false)} />}
    </>
  );
}

function PackBody({ pack }: { pack: BoardPack }) {
  const { t } = useTranslation();
  const d = pack.data;
  const issuesOpen = d.issues.openBySeverity.reduce((s, x) => s + x.n, 0);
  const incidents = d.incidents.inPeriod.reduce((s, x) => s + x.n, 0);
  return (
    <div className="pack">
      <section aria-labelledby="ps-risks">
        <h2 id="ps-risks">{t('rp.sec.risks')}</h2>
        <p className="pack__lead">{t('rp.packRisksLead', { n: d.risks.newInPeriod, bands: d.risks.byResidualBand.map((b) => `${t(`severity.${b.band.toLowerCase()}`, { defaultValue: t('rp.unscored') })} ${b.n}`).join(', ') })}</p>
        <ol className="pack__list">
          {d.risks.top.map((r) => (
            <li key={r.riskNo}>
              <span className="num muted">{r.riskNo}</span> {r.title} <SeverityChip band={r.residualBand} score={r.residualScore} />
              {r.appetiteBreached && <span className="late"> {t('risk.above')}</span>}
            </li>
          ))}
        </ol>
      </section>
      <section aria-labelledby="ps-app">
        <h2 id="ps-app">{t('rp.sec.appetite')}</h2>
        <p className="pack__lead">{t('rp.packAppetiteLead', { risks: t('rp.nRisks', { count: d.appetite.openBreaches.length }), kris: t('rp.nIndicators', { count: d.appetite.openKriBreaches.length }), red: d.kri.find((k) => k.status === 'red')?.n ?? 0 })}</p>
      </section>
      <section aria-labelledby="ps-ctl">
        <h2 id="ps-ctl">{t('rp.sec.controls')}</h2>
        <p className="pack__lead">{t('rp.packControlsLead', { ok: d.controls.effective, bad: d.controls.ineffective })}</p>
      </section>
      <section aria-labelledby="ps-inc">
        <h2 id="ps-inc">{t('rp.sec.incidents')}</h2>
        <p className="pack__lead">{t('rp.packIncidentsLead', { n: incidents, late: d.incidents.regulatoryLate.length })}</p>
      </section>
      <section aria-labelledby="ps-iss">
        <h2 id="ps-iss">{t('rp.sec.issues')}</h2>
        <p className="pack__lead">{t('rp.packIssuesLead', { open: issuesOpen, closed: d.issues.closedInPeriod, overdue: d.issues.openBySeverity.reduce((s, x) => s + x.overdue, 0) })}</p>
      </section>
    </div>
  );
}

export function PackPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const me = useMe();
  const pack = useBoardPack(id);
  const names = usePeopleNames([pack.data?.preparedBy, pack.data?.approvedBy]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState<number | null>(null);
  useEffect(() => {
    if (pack.data && loaded !== pack.data.version) {
      setDraft({ ...pack.data.commentary } as Record<string, string>);
      setLoaded(pack.data.version);
    }
  }, [pack.data, loaded]);
  const save = useApiMutation({
    fn: async () => data(await api.PATCH('/v1/board-packs/{id}/commentary', { params: { path: { id } }, headers: ifMatch(pack.data!.version), body: draft })),
    invalidate: [ek.pack(id)],
    success: t('rp.commentarySaved'),
  });
  const submit = useApiMutation({
    fn: async () => {
      data(await api.PATCH('/v1/board-packs/{id}/commentary', { params: { path: { id } }, headers: ifMatch(pack.data!.version), body: draft }));
      return data(await api.POST('/v1/board-packs/{id}/submit', { params: { path: { id } } }));
    },
    invalidate: [ek.pack(id), ek.packs],
    success: t('rp.packSubmitted'),
  });
  const release = useApiMutation({
    fn: async () => data(await api.POST('/v1/board-packs/{id}/release', { params: { path: { id } } })),
    invalidate: [ek.pack(id), ek.packs],
    success: t('rp.packReleased'),
  });
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfProblem, setPdfProblem] = useState('');
  if (pack.isPending) return <Loading />;
  if (pack.isError) return <ErrorState error={pack.error} onRetry={() => void pack.refetch()} />;
  const x = pack.data;
  const preparer = p.can('BOARD_PACK', 'PREPARE');
  const editable = preparer && x.status === 'draft';
  const missing = SECTIONS.filter((s) => !(draft[s] ?? '').trim());
  return (
    <>
      <PageHeader
        back={<Link to="/reports/board-packs">{preparer ? t('rp.packs') : t('rp.portal')}</Link>}
        title={t('rp.packTitle', { period: x.period })}
        intro={t('rp.packIntro', { from: f.date(x.data.from), to: f.date(x.data.to), status: t(`rp.packStatus.${x.status}`, { defaultValue: x.status }) })}
        actions={
          <>
            <Button
              busy={pdfBusy}
              onClick={async () => {
                setPdfBusy(true);
                setPdfProblem('');
                try {
                  await downloadFile(`/v1/board-packs/${id}/pdf`, `board-pack-${x.period}.pdf`);
                } catch (e) {
                  setPdfProblem((e as Error).message);
                } finally {
                  setPdfBusy(false);
                }
              }}
            >
              {t('rp.downloadPdf')}
            </Button>
            {x.status === 'approved' && p.can('BOARD_PACK', 'APPROVE') && (
              <Button variant="primary" busy={release.isPending} onClick={() => release.mutate(undefined)}>
                {t('rp.release')}
              </Button>
            )}
          </>
        }
      />
      {(save.formError || submit.formError || release.formError) && <Banner tone="critical">{save.formError || submit.formError || release.formError}</Banner>}
      {pdfProblem && <Banner tone="critical">{pdfProblem}</Banner>}
      {x.status === 'in_review' && <Banner>{t('rp.inReview')}</Banner>}
      {x.integrity === 'mismatch' && <Banner tone="critical">{t('rp.integrityBad')}</Banner>}

      <div className="assess">
        <div className="stack">
          <section className="pack-commentary" aria-labelledby="pc-summary">
            <h2 id="pc-summary">{t('rp.sec.summary')}</h2>
            {editable ? <TextAreaField label={t('rp.commentaryFor', { section: t('rp.sec.summary') })} rows={4} maxLength={8000} value={draft.summary ?? ''} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} /> : <p className="prose">{x.commentary.summary}</p>}
          </section>
          <PackBody pack={x} />
          {SECTIONS.filter((s) => s !== 'summary').map((s) => (
            <section key={s} className="pack-commentary" aria-label={t('rp.commentaryFor', { section: t(`rp.sec.${s}`) })}>
              <h3>{t('rp.commentaryOn', { section: t(`rp.sec.${s}`) })}</h3>
              {editable ? <TextAreaField label={t('rp.commentaryFor', { section: t(`rp.sec.${s}`) })} rows={3} maxLength={8000} value={draft[s] ?? ''} onChange={(e) => setDraft({ ...draft, [s]: e.target.value })} /> : <p className="prose">{x.commentary[s] || <span className="muted">—</span>}</p>}
            </section>
          ))}
        </div>
        <aside className="assess__side panel" aria-labelledby="pack-facts">
          <h2 id="pack-facts" className="panel__title">
            {t('rp.aboutPack')}
          </h2>
          <Facts
            items={[
              [t('work.state'), t(`rp.packStatus.${x.status}`, { defaultValue: x.status })],
              [t('rp.preparedBy'), names(x.preparedBy)],
              [t('rp.approvedBy'), x.approvedBy ? `${names(x.approvedBy)}${x.approvedAt ? `, ${f.date(x.approvedAt)}` : ''}` : '—'],
              [t('rp.frozen'), f.dateTime(x.frozenAt)],
              [t('rp.integrity'), x.integrity === 'verified' ? t('rp.integrityOk') : x.integrity === 'mismatch' ? t('rp.integrityBadShort') : '—'],
            ]}
          />
          <p className="field__hint num" style={{ wordBreak: 'break-all' }}>
            SHA-256 {x.contentSha256}
          </p>
          {editable && (
            <div className="stack" style={{ gap: 8 }}>
              <Button
                variant="primary"
                busy={submit.isPending}
                disabled={missing.length > 0}
                onClick={() => submit.mutate(undefined)}
              >
                {t('rp.submitPack')}
              </Button>
              <Button busy={save.isPending} onClick={() => save.mutate(undefined)}>
                {t('rp.saveCommentary')}
              </Button>
              <p className="field__hint">{missing.length ? t('rp.missingSections', { list: missing.map((s) => t(`rp.sec.${s}`)).join(', ') }) : t('rp.submitPackHint')}</p>
            </div>
          )}
          {x.status === 'in_review' && x.preparedBy !== me.data?.user.id && p.can('BOARD_PACK', 'APPROVE') && (
            <Link to="/work" className="btn">
              {t('rp.approveInWork')}
            </Link>
          )}
        </aside>
      </div>
    </>
  );
}

/* ---------- Exports and subscriptions (URP-05) ---------- */

const EXPORTS = ['risk_register', 'issues', 'incidents'] as const;

function NewSchedule({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const [v, setV] = useState({ exportType: 'risk_register', frequency: 'monthly', format: 'xlsx' });
  const [people, setPeople] = useState<Person[]>([]);
  const [pick, setPick] = useState<Person | null>(null);
  useEffect(() => {
    if (me.data && people.length === 0) setPeople([{ id: me.data.user.id, name: me.data.user.name, email: me.data.user.email, status: 'active' }]);
  }, [me.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pick && !people.some((x) => x.id === pick.id)) setPeople([...people, pick]);
    if (pick) setPick(null);
  }, [pick]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/reports/export-schedules', { body: { exportType: v.exportType as 'issues', frequency: v.frequency as 'monthly', format: v.format as 'xlsx', recipients: people.map((x) => x.id) } })),
    invalidate: [ek.schedules],
    success: t('rp.scheduleCreated'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('rp.newSchedule')} description={t('rp.newScheduleIntro')} submitLabel={t('rp.subscribe')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => people.length && m.mutate(undefined)}>
      <SelectField label={t('rp.what')} required options={EXPORTS.map((x) => ({ value: x, label: t(`rp.export.${x}`) }))} value={v.exportType} onChange={(e) => setV({ ...v, exportType: e.target.value })} />
      <div className="form-row">
        <SelectField label={t('rp.howOften')} required options={['weekly', 'monthly'].map((x) => ({ value: x, label: t(`rp.freq.${x}`) }))} value={v.frequency} onChange={(e) => setV({ ...v, frequency: e.target.value })} />
        <SelectField label={t('rp.format')} required options={['xlsx', 'pdf'].map((x) => ({ value: x, label: t(`rp.fmt.${x}`) }))} value={v.format} onChange={(e) => setV({ ...v, format: e.target.value })} />
      </div>
      <fieldset className="checks">
        <legend>{t('rp.recipients')}</legend>
        <ul className="plain chips">
          {people.map((x) => (
            <li key={x.id} className="chip">
              {x.name}
              <button type="button" className="pill-x" aria-label={t('rp.removeRecipient', { name: x.name })} onClick={() => setPeople(people.filter((y) => y.id !== x.id))}>
                ×
              </button>
            </li>
          ))}
        </ul>
        <PersonPicker label={t('rp.addRecipient')} value={pick} onChange={setPick} hint={t('rp.recipientsHint')} />
      </fieldset>
    </FormDialog>
  );
}

export function ExportsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const schedules = useSchedules();
  const names = usePeopleNames((schedules.data ?? []).flatMap((s) => s.recipients));
  const [busy, setBusy] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState('');
  const get = async (type: string, format: string) => {
    setBusy(`${type}-${format}`);
    setProblem('');
    try {
      await downloadFile(`/v1/reports/exports/${type}/${format}`, `${type}.${format}`);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <PageHeader title={t('rp.exports')} intro={t('rp.exportsIntro')} actions={<Button variant="primary" onClick={() => setCreating(true)}>{t('rp.newSchedule')}</Button>} />
      {problem && <Banner tone="critical">{problem}</Banner>}
      <Section title={t('rp.downloadNow')}>
        <ul className="plain rows">
          {EXPORTS.map((x) => (
            <li key={x}>
              <span>
                <b>{t(`rp.export.${x}`)}</b>
                <span className="t__sub">{t(`rp.exportHint.${x}`)}</span>
              </span>
              <span style={{ display: 'flex', gap: 8 }}>
                <Button size="small" busy={busy === `${x}-xlsx`} onClick={() => void get(x, 'xlsx')} aria-label={t('rp.downloadAs', { what: t(`rp.export.${x}`), fmt: 'Excel' })}>
                  Excel
                </Button>
                <Button size="small" busy={busy === `${x}-pdf`} onClick={() => void get(x, 'pdf')} aria-label={t('rp.downloadAs', { what: t(`rp.export.${x}`), fmt: 'PDF' })}>
                  PDF
                </Button>
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title={t('rp.mySchedules')}>
        {schedules.isPending ? (
          <Loading lines={2} />
        ) : schedules.isError ? (
          <ErrorState error={schedules.error} />
        ) : schedules.data.length === 0 ? (
          <Empty title={t('rp.noSchedules')} body={t('rp.noSchedulesBody')} />
        ) : (
          <ul className="plain rows">
            {schedules.data.map((s) => (
              <li key={s.id}>
                <span>
                  <b>{t(`rp.export.${s.exportType}`)}</b>, {t(`rp.freq.${s.frequency}`).toLowerCase()}, {t(`rp.fmt.${s.format}`)}
                  <span className="t__sub">{t('rp.sentTo', { list: s.recipients.map((r) => names(r)).join(', ') })}</span>
                </span>
                <span className="muted">{s.lastRunOn ? t('rp.lastSent', { date: f.date(s.lastRunOn) }) : t('rp.notSentYet')}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {creating && <NewSchedule onClose={() => setCreating(false)} />}
    </>
  );
}
