import { useMemo, useState } from 'react';
import { Link, Outlet, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { ak, useModelCard, usePortfolio, usePortfolios, useScenario, useScenarioRuns, useScenarios } from '../../api/analytics-queries';
import type { Backtest, LossSummary, Portfolio, QuantScenario, ScenarioRow } from '../../api/models';
import { useMe } from '../../api/queries';
import { RiskSearch } from '../../forms/RiskSearch';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { ChartFrame, CurveTable, LossCurve } from '../../ui/Charts';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { correlationMatrix, isPositiveDefinite, pairs, scenarioBody, validateScenario, type ScenarioForm } from './rules';

/** Money in the scenario's currency: ₹ lakh and crore for INR, plain grouped numbers otherwise. */
export function useMoney(currency = 'INR') {
  const f = useFormat();
  return (n: number) => (currency === 'INR' ? f.inr(Math.round(n)) : `${currency} ${f.number(Math.round(n))}`);
}

export function QuantLayout() {
  const { t } = useTranslation();
  return (
    <div className="area">
      <SubNav
        label={t('qn.nav.label')}
        items={[
          { to: '/quantification', label: t('qn.nav.scenarios'), end: true },
          { to: '/quantification/portfolios', label: t('qn.nav.portfolios') },
          { to: '/quantification/model', label: t('qn.nav.model') },
        ]}
      />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- scenarios

/** UAN-01: loss scenarios in money, one or more per risk. */
export function ScenariosPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const list = useScenarios();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title={t('qn.scenariosTitle')}
        intro={t('qn.scenariosIntro')}
        actions={
          p.can('QUANT', 'CHANGE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('qn.newScenario')}
            </Button>
          )
        }
      />
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('qn.noScenarios')} body={p.can('QUANT', 'CHANGE') ? t('qn.noScenariosBody') : undefined} />
        ) : (
          <ScenarioTable rows={list.data} caption={t('qn.scenariosTitle')} />
        )}
      </div>
      {creating && <ScenarioDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function ScenarioTable({ rows, caption, showRisk = true }: { rows: ScenarioRow[]; caption: string; showRisk?: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <div className="table-wrap">
      <table className="t">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ width: '40%' }}>
              {t('qn.scenario')}
            </th>
            <th scope="col">{t('qn.state')}</th>
            <th scope="col" className="num">
              {t('qn.expectedLoss')}
            </th>
            <th scope="col" className="num">
              {t('qn.oneIn100')}
            </th>
            <th scope="col">{t('qn.updated')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <ScenarioRowView key={s.id} s={s} showRisk={showRisk} date={f.shortDate(s.updatedAt)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ScenarioRowView({ s, showRisk, date }: { s: ScenarioRow; showRisk: boolean; date: string }) {
  const { t } = useTranslation();
  const money = useMoney(s.currency);
  return (
    <tr>
      <td>
        <Link to={`/quantification/scenarios/${s.id}`} style={{ fontWeight: 600 }}>
          {s.name}
        </Link>
        <span className="t__sub">
          <span className="num">{s.scenarioNo}</span>
          {showRisk && (
            <>
              {' · '}
              {t('qn.forRisk', { risk: s.riskNo })}
            </>
          )}
          {' · '}
          {t(`qn.kind.${s.kind}`)}
        </span>
      </td>
      <td>{t(`qn.status.${s.status}`)}</td>
      <td className="num">{s.lastMean === null ? <span className="muted">{t('qn.notRun')}</span> : money(s.lastMean)}</td>
      <td className="num">{s.lastP99 === null ? '—' : money(s.lastP99)}</td>
      <td>{date}</td>
    </tr>
  );
}

const blankForm = (): ScenarioForm => ({
  name: '',
  kind: 'residual',
  currency: 'INR',
  fMin: '',
  fMl: '',
  fMax: '',
  distribution: 'lognormal',
  p05: '',
  p95: '',
  mMin: '',
  mMl: '',
  mMax: '',
  cap: '',
  rationale: '',
  dataSources: '',
});

const formOf = (s: QuantScenario): ScenarioForm => {
  const m = s.magnitude;
  return {
    name: s.name,
    kind: s.kind,
    currency: s.currency,
    fMin: String(s.frequency.min),
    fMl: String(s.frequency.mostLikely),
    fMax: String(s.frequency.max),
    distribution: m.distribution,
    p05: m.distribution === 'lognormal' ? String(m.p05) : '',
    p95: m.distribution === 'lognormal' ? String(m.p95) : '',
    mMin: m.distribution === 'pert' ? String(m.min) : '',
    mMl: m.distribution === 'pert' ? String(m.mostLikely) : '',
    mMax: m.distribution === 'pert' ? String(m.max) : '',
    cap: m.cap ? String(m.cap) : '',
    rationale: s.rationale,
    dataSources: s.dataSources ?? '',
  };
};

/** Create a scenario, or change one (which sends it back to draft for a fresh approval). */
export function ScenarioDialog({ scenario, risk: fixedRisk, onClose }: { scenario?: QuantScenario; risk?: { id: string; label: string }; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const me = useMe();
  const names = usePeopleNames(scenario ? [scenario.ownerId] : []);
  const [v, setV] = useState<ScenarioForm>(scenario ? formOf(scenario) : blankForm());
  const [risk, setRisk] = useState<{ id: string; label: string } | null>(fixedRisk ?? (scenario ? { id: scenario.riskId, label: `${scenario.risk.riskNo} ${scenario.risk.title}` } : null));
  const [owner, setOwner] = useState<Person | null>(scenario ? { id: scenario.ownerId, name: names(scenario.ownerId), email: '', status: 'active' } : null);
  const ownerOrMe = owner ?? (me.data && !scenario ? { id: me.data.user.id, name: me.data.user.name, email: me.data.user.email, status: 'active' } : null);
  const [shown, setShown] = useState(false);
  const errs = validateScenario(v);
  const riskErr = !risk ? t('qn.err.risk') : undefined;
  const err = (k: keyof ScenarioForm) => (shown && errs[k] ? t(`qn.err.${errs[k]}`) : undefined);
  const set = (k: keyof ScenarioForm) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const money = useMoney(v.currency);
  const amountHint = (s: string, base?: string) => {
    const n = Number(s.replace(/,/g, ''));
    return s.trim() && Number.isFinite(n) && n > 0 ? money(n) : base;
  };
  const m = useApiMutation({
    fn: async () => {
      const body = { ...scenarioBody(v), ownerId: ownerOrMe!.id };
      return scenario
        ? data<QuantScenario>(await api.PATCH('/v1/quant/scenarios/{id}', { params: { path: { id: scenario.id } }, headers: ifMatch(scenario.version), body: body as never }))
        : data<{ id: string }>(await api.POST('/v1/quant/scenarios', { body: { ...body, riskId: risk!.id } as never }));
    },
    invalidate: [['quant']],
    success: scenario ? t('qn.scenarioSaved') : t('qn.scenarioCreated'),
    onDone: (out) => (scenario ? onClose() : nav(`/quantification/scenarios/${(out as { id: string }).id}`)),
  });
  return (
    <FormDialog
      open
      title={scenario ? t('qn.editScenario') : t('qn.newScenario')}
      description={scenario?.status === 'approved' ? t('qn.editApprovedNote') : t('qn.scenarioDialogIntro')}
      submitLabel={scenario ? t('qn.saveScenario') : t('qn.createScenario')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (Object.keys(errs).length || riskErr || !ownerOrMe) return;
        m.mutate(undefined);
      }}
    >
      {!scenario && (fixedRisk ? <p style={{ margin: 0 }}>{t('qn.forRiskLong', { risk: fixedRisk.label })}</p> : <RiskSearch value={risk} onChange={setRisk} error={shown ? riskErr : undefined} />)}
      <TextField label={t('qn.name')} required value={v.name} onChange={set('name')} error={err('name')} hint={t('qn.nameHint')} />
      <div className="form-row">
        <SelectField
          label={t('qn.kindLabel')}
          value={v.kind}
          onChange={set('kind')}
          options={(['residual', 'inherent'] as const).map((k) => ({ value: k, label: t(`qn.kind.${k}`) }))}
          hint={t('qn.kindHint')}
        />
        <TextField label={t('qn.currency')} value={v.currency} maxLength={3} onChange={(e) => setV({ ...v, currency: e.target.value.toUpperCase() })} error={err('currency')} />
      </div>
      <fieldset className="checks">
        <legend>{t('qn.howOften')}</legend>
        <p className="small muted" style={{ margin: 0 }}>
          {t('qn.howOftenHint')}
        </p>
        <div className="form-row">
          <TextField label={t('qn.fewest')} inputMode="decimal" required value={v.fMin} onChange={set('fMin')} error={err('fMin')} />
          <TextField label={t('qn.mostLikely')} inputMode="decimal" required value={v.fMl} onChange={set('fMl')} error={err('fMl')} />
          <TextField label={t('qn.most')} inputMode="decimal" required value={v.fMax} onChange={set('fMax')} error={err('fMax')} />
        </div>
      </fieldset>
      <fieldset className="checks">
        <legend>{t('qn.howBig')}</legend>
        <SelectField
          label={t('qn.shape')}
          value={v.distribution}
          onChange={set('distribution')}
          options={(['lognormal', 'pert'] as const).map((d) => ({ value: d, label: t(`qn.dist.${d}`) }))}
          hint={t(`qn.distHint.${v.distribution}`)}
        />
        {v.distribution === 'lognormal' ? (
          <div className="form-row">
            <TextField label={t('qn.p05')} inputMode="numeric" required value={v.p05} onChange={set('p05')} error={err('p05')} hint={amountHint(v.p05)} />
            <TextField label={t('qn.p95')} inputMode="numeric" required value={v.p95} onChange={set('p95')} error={err('p95')} hint={amountHint(v.p95)} />
          </div>
        ) : (
          <div className="form-row">
            <TextField label={t('qn.smallest')} inputMode="numeric" required value={v.mMin} onChange={set('mMin')} error={err('mMin')} hint={amountHint(v.mMin)} />
            <TextField label={t('qn.typical')} inputMode="numeric" required value={v.mMl} onChange={set('mMl')} error={err('mMl')} hint={amountHint(v.mMl)} />
            <TextField label={t('qn.largest')} inputMode="numeric" required value={v.mMax} onChange={set('mMax')} error={err('mMax')} hint={amountHint(v.mMax)} />
          </div>
        )}
        <TextField label={t('qn.cap')} inputMode="numeric" value={v.cap} onChange={set('cap')} error={err('cap')} hint={amountHint(v.cap, t('qn.capHint'))} />
      </fieldset>
      <TextAreaField label={t('qn.rationale')} required rows={4} value={v.rationale} onChange={set('rationale')} error={err('rationale')} hint={t('qn.rationaleHint')} />
      <TextAreaField label={t('qn.dataSources')} rows={2} value={v.dataSources} onChange={set('dataSources')} hint={t('qn.dataSourcesHint')} />
      <PersonPicker label={t('qn.owner')} required value={ownerOrMe} onChange={setOwner} error={shown && !ownerOrMe ? t('qn.err.owner') : undefined} />
    </FormDialog>
  );
}

/** The five numbers people ask about, from a run's summary. */
function LossStats({ s, money }: { s: LossSummary; money: (n: number) => string }) {
  const { t } = useTranslation();
  return (
    <div className="stats">
      <Stat value={money(s.mean)} label={t('qn.expectedLoss')} note={t('qn.expectedLossNote')} />
      <Stat value={money(s.percentiles.p95)} label={t('qn.oneIn20')} note={t('qn.oneIn20Note')} />
      <Stat value={money(s.percentiles.p99)} label={t('qn.oneIn100')} note={t('qn.oneIn100Note')} />
      <Stat value={money(s.tailMean99)} label={t('qn.tailMean')} note={t('qn.tailMeanNote')} />
      <Stat value={`${(s.probabilityOfAnyLoss * 100).toFixed(0)}%`} label={t('qn.anyLoss')} note={t('qn.anyLossNote')} />
    </div>
  );
}

function CurveChart({ s, money, title }: { s: LossSummary; money: (n: number) => string; title: string }) {
  const { t } = useTranslation();
  const markers = [
    { loss: s.percentiles.p95, label: t('qn.marker20') },
    { loss: s.percentiles.p99, label: t('qn.marker100') },
  ].filter((m) => m.loss > 0);
  return (
    <ChartFrame title={title} caption={t('qn.curveCaption', { n: s.iterations.toLocaleString('en-IN') })} table={<CurveTable points={s.exceedance} money={money} caption={title} />}>
      <LossCurve series={[{ key: 'total', label: title, points: s.exceedance }]} markers={markers} money={money} label={t('qn.curveLabel')} />
    </ChartFrame>
  );
}

export function ScenarioPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const me = useMe();
  const s = useScenario(id);
  const runs = useScenarioRuns(id);
  const money = useMoney(s.data?.currency);
  const names = usePeopleNames(s.data ? [s.data.ownerId, s.data.createdBy, s.data.approvedBy ?? '', ...(runs.data ?? []).map((r) => r.createdBy)].filter(Boolean) : []);
  const [dialog, setDialog] = useState<'' | 'edit' | 'run' | 'approve' | 'retire' | 'backtest'>('');
  const [backtest, setBacktest] = useState<Backtest | null>(null);
  const inv = [ak.scenario(id), ak.runs(id), ak.scenarios];
  const replay = useApiMutation({
    fn: async (runId: string) => data<{ matches: boolean; engineVersion?: string; reason?: string }>(await api.POST('/v1/quant/runs/{id}/reproduce', { params: { path: { id: runId } } })),
    success: (r) => (r.matches ? t('qn.replayMatched') : t('qn.replayDiffered', { reason: r.reason ?? '' })),
  });
  if (s.isPending) return <Loading />;
  if (s.isError) return <ErrorState error={s.error} onRetry={() => void s.refetch()} />;
  const sc = s.data;
  const run = sc.lastRun;
  const isAuthor = me.data?.user.id === sc.createdBy;
  const canApprove = p.can('QUANT', 'APPROVE') && sc.status === 'draft';
  const mg = sc.magnitude;
  return (
    <>
      <PageHeader
        back={<Link to="/quantification">{t('qn.nav.scenarios')}</Link>}
        title={sc.name}
        intro={
          <>
            <span className="num">{sc.scenarioNo}</span> · {t(`qn.status.${sc.status}`)} · {t(`qn.kind.${sc.kind}`)} · <Link to={`/risks/${sc.riskId}`}>{`${sc.risk.riskNo} ${sc.risk.title}`}</Link>
          </>
        }
        actions={
          sc.status !== 'retired' && (
            <>
              {p.can('QUANT', 'RUN') && (
                <Button variant="primary" onClick={() => setDialog('run')}>
                  {t('qn.run')}
                </Button>
              )}
              {canApprove && run && !isAuthor && <Button onClick={() => setDialog('approve')}>{t('qn.approve')}</Button>}
              {p.can('QUANT', 'RUN') && run && <Button onClick={() => setDialog('backtest')}>{t('qn.backtest')}</Button>}
              {p.can('QUANT', 'CHANGE') && <Button onClick={() => setDialog('edit')}>{t('qn.edit')}</Button>}
              {p.can('QUANT', 'CHANGE') && (
                <Button variant="quiet" onClick={() => setDialog('retire')}>
                  {t('qn.retire')}
                </Button>
              )}
            </>
          )
        }
      />
      {sc.status === 'retired' && <Banner>{t('qn.retiredBanner')}</Banner>}
      {sc.status === 'draft' && !run && <Banner>{t('qn.needsRunBanner')}</Banner>}
      {canApprove && run && isAuthor && <Banner>{t('qn.authorCannotApprove')}</Banner>}
      {sc.status === 'draft' && run && !p.can('QUANT', 'APPROVE') && <Banner>{t('qn.awaitingApproval')}</Banner>}
      {run ? (
        <>
          <LossStats s={run.results.summary} money={money} />
          <CurveChart s={run.results.summary} money={money} title={t('qn.curveTitle')} />
        </>
      ) : (
        <Empty title={t('qn.noRunYet')} body={t('qn.noRunYetBody')} />
      )}
      {backtest && <BacktestResult b={backtest} money={money} onClose={() => setBacktest(null)} />}
      <Section title={t('qn.assumptions')}>
        <Facts
          items={[
            [t('qn.howOften'), t('qn.freqText', { min: sc.frequency.min, ml: sc.frequency.mostLikely, max: sc.frequency.max })],
            [
              t('qn.howBig'),
              mg.distribution === 'lognormal'
                ? t('qn.lognormalText', { p05: money(mg.p05), p95: money(mg.p95) })
                : t('qn.pertText', { min: money(mg.min), ml: money(mg.mostLikely), max: money(mg.max) }),
            ],
            [t('qn.cap'), mg.cap ? money(mg.cap) : t('qn.noCap')],
            [t('qn.owner'), names(sc.ownerId)],
            [t('qn.builtBy'), names(sc.createdBy)],
            [t('qn.approvedBy'), sc.approvedBy ? `${names(sc.approvedBy)}, ${f.date(sc.approvedAt!)}` : t('qn.notApproved')],
          ]}
        />
        <h3 className="sub-head">{t('qn.rationale')}</h3>
        <p className="prose">{sc.rationale}</p>
        {sc.dataSources && (
          <>
            <h3 className="sub-head">{t('qn.dataSources')}</h3>
            <p className="prose">{sc.dataSources}</p>
          </>
        )}
      </Section>
      <Section title={t('qn.runs')}>
        {runs.isPending ? (
          <Loading lines={2} />
        ) : runs.isError ? (
          <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
        ) : runs.data.length === 0 ? (
          <p className="muted">{t('qn.noRuns')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('qn.runs')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('qn.ranAt')}</th>
                  <th scope="col" className="num">
                    {t('qn.iterations')}
                  </th>
                  <th scope="col" className="num">
                    {t('qn.seed')}
                  </th>
                  <th scope="col" className="num">
                    {t('qn.expectedLoss')}
                  </th>
                  <th scope="col" className="num">
                    {t('qn.oneIn100')}
                  </th>
                  <th scope="col">{t('qn.ranBy')}</th>
                  {p.can('QUANT', 'RUN') && (
                    <th scope="col">
                      <span className="visually-hidden">{t('qn.replay')}</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {f.dateTime(r.createdAt)}
                      <span className="t__sub">{t('qn.engine', { v: r.engineVersion, ms: r.durationMs })}</span>
                    </td>
                    <td className="num">{f.number(r.iterations)}</td>
                    <td className="num">{r.seed}</td>
                    <td className="num">{money(r.mean)}</td>
                    <td className="num">{money(r.percentiles.p99)}</td>
                    <td>{names(r.createdBy)}</td>
                    {p.can('QUANT', 'RUN') && (
                      <td>
                        <Button
                          size="small"
                          variant="quiet"
                          busy={replay.isPending && replay.variables === r.id}
                          onClick={() => replay.mutate(r.id)}
                          aria-label={t('qn.replayRun', { when: f.dateTime(r.createdAt) })}
                        >
                          {t('qn.replay')}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="small muted">{t('qn.replayHint')}</p>
      </Section>
      {dialog === 'edit' && <ScenarioDialog scenario={sc} onClose={() => setDialog('')} />}
      {dialog === 'run' && <RunDialog path="scenario" id={sc.id} invalidate={inv} onClose={() => setDialog('')} />}
      {dialog === 'approve' && <SimpleAction kind="approve" sc={sc} invalidate={inv} onClose={() => setDialog('')} />}
      {dialog === 'retire' && <SimpleAction kind="retire" sc={sc} invalidate={inv} onClose={() => setDialog('')} />}
      {dialog === 'backtest' && (
        <BacktestDialog
          id={sc.id}
          onClose={() => setDialog('')}
          onDone={(b) => {
            setBacktest(b);
            setDialog('');
          }}
        />
      )}
    </>
  );
}

function RunDialog({
  path,
  id,
  invalidate,
  onClose,
  scenarios = 1,
}: {
  path: 'scenario' | 'portfolio';
  id: string;
  invalidate: readonly (readonly string[])[];
  onClose: () => void;
  scenarios?: number;
}) {
  const { t } = useTranslation();
  const [iterations, setIterations] = useState('20000');
  const [seed, setSeed] = useState('');
  const [shown, setShown] = useState(false);
  const n = Number(iterations);
  const max = path === 'portfolio' ? Math.min(200_000, Math.floor(2_000_000 / Math.max(1, scenarios))) : 200_000;
  const itErr = !Number.isInteger(n) || n < 1000 || n > max ? t('qn.err.iterations', { max: max.toLocaleString('en-IN') }) : undefined;
  const seedN = seed.trim() === '' ? undefined : Number(seed);
  const seedErr = seedN !== undefined && (!Number.isInteger(seedN) || seedN < 0 || seedN > 2 ** 32 - 1) ? t('qn.err.seed') : undefined;
  const m = useApiMutation({
    fn: async () => {
      const body = { iterations: n, ...(seedN !== undefined ? { seed: seedN } : {}) };
      return path === 'scenario'
        ? data(await api.POST('/v1/quant/scenarios/{id}/runs', { params: { path: { id } }, body: body as never }))
        : data(await api.POST('/v1/quant/portfolios/{id}/runs', { params: { path: { id } }, body: body as never }));
    },
    invalidate: invalidate as never,
    success: t('qn.runDone'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('qn.runTitle')}
      description={t('qn.runIntro')}
      submitLabel={t('qn.run')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!itErr && !seedErr) m.mutate(undefined);
      }}
    >
      <TextField
        label={t('qn.iterations')}
        inputMode="numeric"
        required
        value={iterations}
        onChange={(e) => setIterations(e.target.value)}
        error={shown ? itErr : undefined}
        hint={t('qn.iterationsHint')}
      />
      <TextField label={t('qn.seed')} inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value)} error={shown ? seedErr : undefined} hint={t('qn.seedHint')} />
    </FormDialog>
  );
}

function SimpleAction({ kind, sc, invalidate, onClose }: { kind: 'approve' | 'retire'; sc: QuantScenario; invalidate: readonly (readonly string[])[]; onClose: () => void }) {
  const { t } = useTranslation();
  const m = useApiMutation({
    fn: async () =>
      kind === 'approve'
        ? data(await api.POST('/v1/quant/scenarios/{id}/approve', { params: { path: { id: sc.id } } }))
        : data(await api.POST('/v1/quant/scenarios/{id}/retire', { params: { path: { id: sc.id } } })),
    invalidate: invalidate as never,
    success: kind === 'approve' ? t('qn.approved') : t('qn.retired'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t(`qn.${kind}Title`, { name: sc.name })}
      description={t(`qn.${kind}Intro`)}
      submitLabel={kind === 'approve' ? t('qn.approve') : t('qn.retire')}
      danger={kind === 'retire'}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => m.mutate(undefined)}
    >
      {null}
    </FormDialog>
  );
}

function BacktestDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (b: Backtest) => void }) {
  const { t } = useTranslation();
  const year = new Date().getFullYear();
  const [from, setFrom] = useState(String(year - 4));
  const [to, setTo] = useState(String(year));
  const [confidence, setConfidence] = useState('0.95');
  const [shown, setShown] = useState(false);
  const [a, b] = [Number(from), Number(to)];
  const err = !Number.isInteger(a) || !Number.isInteger(b) || a < 1990 || b > 2100 || a > b ? t('qn.err.years') : undefined;
  const m = useApiMutation({
    fn: async () => data<Backtest>(await api.POST('/v1/quant/scenarios/{id}/backtest', { params: { path: { id } }, body: { fromYear: a, toYear: b, confidence: Number(confidence) } as never })),
    onDone: (r) => onDone(r),
  });
  return (
    <FormDialog
      open
      title={t('qn.backtestTitle')}
      description={t('qn.backtestIntro')}
      submitLabel={t('qn.backtestRun')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <div className="form-row">
        <TextField label={t('qn.fromYear')} inputMode="numeric" required value={from} onChange={(e) => setFrom(e.target.value)} error={shown ? err : undefined} />
        <TextField label={t('qn.toYear')} inputMode="numeric" required value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <SelectField
        label={t('qn.confidence')}
        value={confidence}
        onChange={(e) => setConfidence(e.target.value)}
        options={['0.9', '0.95', '0.99'].map((c) => ({ value: c, label: t('qn.confidenceOpt', { pct: Number(c) * 100, years: Math.round(1 / (1 - Number(c))) }) }))}
      />
    </FormDialog>
  );
}

function BacktestResult({ b, money, onClose }: { b: Backtest; money: (n: number) => string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Section
      title={t('qn.backtestResult')}
      actions={
        <Button size="small" variant="quiet" onClick={onClose}>
          {t('qn.hide')}
        </Button>
      }
    >
      <p className="prose">
        <b>{t(`qn.verdict.${b.verdict}`)}</b>{' '}
        {t('qn.verdictBody', { n: b.exceedances, expected: b.expectedExceedances.toFixed(1), threshold: money(b.threshold), pct: Math.round(b.confidence * 100) })}
      </p>
      <Facts
        items={[
          [t('qn.kupiec'), b.kupiec.reject ? t('qn.kupiecReject', { lr: b.kupiec.lr.toFixed(2) }) : t('qn.kupiecKeep', { lr: b.kupiec.lr.toFixed(2) })],
          [t('qn.observedFrequency'), t(`qn.freqCheck.${b.frequencyCheck}`, { observed: b.observedEventsPerYear.toFixed(1), min: b.frequencyRange.min, max: b.frequencyRange.max })],
        ]}
      />
      <div className="table-wrap">
        <table className="t">
          <caption className="visually-hidden">{t('qn.backtestResult')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('qn.year')}</th>
              <th scope="col" className="num">
                {t('qn.events')}
              </th>
              <th scope="col" className="num">
                {t('qn.netLoss')}
              </th>
              <th scope="col" className="num">
                {t('qn.percentile')}
              </th>
              <th scope="col">{t('qn.aboveThreshold')}</th>
            </tr>
          </thead>
          <tbody>
            {b.years.map((y) => (
              <tr key={y.year}>
                <td className="num">{y.year}</td>
                <td className="num">{y.events}</td>
                <td className="num">{money(y.net)}</td>
                <td className="num">{`${Math.round(y.percentile * 100)}%`}</td>
                <td>{y.exceeds ? <span className="tag tag-late">{t('qn.yes')}</span> : t('qn.no')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {b.caveat && <p className="small muted">{b.caveat}</p>}
    </Section>
  );
}

// ---------------------------------------------------------------- portfolios

/** UAN-04: losses across several scenarios together, with stated correlations. */
export function PortfoliosPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const list = usePortfolios();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title={t('qn.portfoliosTitle')}
        intro={t('qn.portfoliosIntro')}
        actions={
          p.can('QUANT', 'CHANGE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('qn.newPortfolio')}
            </Button>
          )
        }
      />
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('qn.noPortfolios')} body={t('qn.noPortfoliosBody')} />
        ) : (
          <ul className="plain rows">
            {list.data.map((x) => (
              <li key={x.id}>
                <Link to={`/quantification/portfolios/${x.id}`} style={{ fontWeight: 600 }}>
                  {x.name}
                </Link>
                <span className="t__sub">
                  {t('qn.scenarioCount', { count: x.scenarios })} · {x.currency} · {f.date(x.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {creating && <PortfolioDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function PortfolioDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const all = useScenarios();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [rho, setRho] = useState<Record<string, { rho: string; rationale: string }>>({});
  const [shown, setShown] = useState(false);
  const rows = all.data ?? [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const currency = chosen.length ? byId.get(chosen[0]!)?.currency : undefined;
  const ps = pairs(chosen);
  const key = (a: string, b: string) => `${a}|${b}`;
  const listed = ps
    .map(([a, b]) => ({ a, b, ...(rho[key(a, b)] ?? { rho: '', rationale: '' }) }))
    .filter((c) => c.rho.trim() !== '')
    .map((c) => ({ a: c.a, b: c.b, rho: Number(c.rho), rationale: c.rationale.trim() }));
  const pairErr = (a: string, b: string) => {
    const c = rho[key(a, b)];
    if (!c || c.rho.trim() === '') return {};
    const r = Number(c.rho);
    return {
      rho: !Number.isFinite(r) || r < -0.99 || r > 0.99 ? t('qn.err.rho') : undefined,
      rationale: c.rationale.trim().length < 5 ? t('qn.err.corrRationale') : undefined,
    };
  };
  const pd = useMemo(
    () =>
      isPositiveDefinite(
        correlationMatrix(
          chosen,
          listed.filter((c) => Number.isFinite(c.rho)),
        ),
      ),
    [chosen, listed],
  );
  const errors = {
    name: name.trim().length < 3 ? t('qn.err.name') : undefined,
    chosen: chosen.length < 2 ? t('qn.err.twoScenarios') : chosen.length > 50 ? t('qn.err.tooManyScenarios') : undefined,
    pairs: ps.some(([a, b]) => Object.values(pairErr(a, b)).some(Boolean)),
    pd: !pd ? t('qn.err.notPd') : undefined,
  };
  const m = useApiMutation({
    fn: async () => data<{ id: string }>(await api.POST('/v1/quant/portfolios', { body: { name: name.trim(), scenarioIds: chosen, correlations: listed } as never })),
    invalidate: [ak.portfolios],
    success: t('qn.portfolioCreated'),
    onDone: (out) => nav(`/quantification/portfolios/${out.id}`),
  });
  const label = (id: string) => {
    const s = byId.get(id);
    return s ? `${s.scenarioNo} ${s.name}` : id;
  };
  return (
    <FormDialog
      open
      title={t('qn.newPortfolio')}
      description={t('qn.portfolioDialogIntro')}
      submitLabel={t('qn.createPortfolio')}
      busy={m.isPending}
      error={m.formError ?? (shown ? errors.pd : undefined)}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (errors.name || errors.chosen || errors.pairs || errors.pd) return;
        m.mutate(undefined);
      }}
    >
      <TextField label={t('qn.portfolioName')} required value={name} onChange={(e) => setName(e.target.value)} error={shown ? errors.name : undefined} />
      <fieldset className="checks">
        <legend>{t('qn.chooseScenarios')}</legend>
        {shown && errors.chosen && (
          <p className="form-error" role="alert">
            {errors.chosen}
          </p>
        )}
        {all.isPending ? (
          <Loading lines={2} />
        ) : (
          rows.map((s) => (
            <CheckboxField
              key={s.id}
              label={[`${s.scenarioNo} ${s.name}`, currency && s.currency !== currency ? t('qn.otherCurrency', { currency: s.currency }) : s.lastMean === null ? t('qn.notRun') : '']
                .filter(Boolean)
                .join(' · ')}
              disabled={!!currency && s.currency !== currency}
              checked={chosen.includes(s.id)}
              onChange={(e) => setChosen(e.target.checked ? [...chosen, s.id] : chosen.filter((c) => c !== s.id))}
            />
          ))
        )}
      </fieldset>
      {ps.length > 0 && (
        <fieldset className="checks">
          <legend>{t('qn.correlations')}</legend>
          <p className="small muted" style={{ margin: 0 }}>
            {t('qn.correlationsHint')}
          </p>
          {ps.map(([a, b]) => {
            const c = rho[key(a, b)] ?? { rho: '', rationale: '' };
            const e = shown ? pairErr(a, b) : {};
            const put = (patch: Partial<typeof c>) => setRho({ ...rho, [key(a, b)]: { ...c, ...patch } });
            return (
              <div key={key(a, b)} className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                <p className="small" style={{ margin: 0, fontWeight: 600 }}>
                  {t('qn.pair', { a: label(a), b: label(b) })}
                </p>
                <div className="form-row">
                  <TextField label={t('qn.rho')} inputMode="decimal" value={c.rho} onChange={(ev) => put({ rho: ev.target.value })} error={e.rho} hint={t('qn.rhoHint')} />
                  {c.rho.trim() !== '' && <TextField label={t('qn.why')} value={c.rationale} onChange={(ev) => put({ rationale: ev.target.value })} error={e.rationale} />}
                </div>
              </div>
            );
          })}
        </fieldset>
      )}
    </FormDialog>
  );
}

export function PortfolioPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const pf = usePortfolio(id);
  const money = useMoney(pf.data?.currency);
  const [running, setRunning] = useState(false);
  if (pf.isPending) return <Loading />;
  if (pf.isError) return <ErrorState error={pf.error} onRetry={() => void pf.refetch()} />;
  const x: Portfolio = pf.data;
  const r = x.lastRun?.results;
  const names = new Map((r?.standalone ?? []).map((s) => [s.scenarioId, `${s.scenarioNo} ${s.name}`]));
  const sum = (k: 'mean' | 'p99' | 'p995') => (r ? r.standalone.reduce((a, s) => a + s[k], 0) : 0);
  return (
    <>
      <PageHeader
        back={<Link to="/quantification/portfolios">{t('qn.nav.portfolios')}</Link>}
        title={x.name}
        intro={t('qn.portfolioIntro', { count: x.scenarioIds.length, currency: x.currency })}
        actions={
          p.can('QUANT', 'RUN') && (
            <Button variant="primary" onClick={() => setRunning(true)}>
              {t('qn.run')}
            </Button>
          )
        }
      />
      {!r ? (
        <Empty title={t('qn.noRunYet')} body={t('qn.noPortfolioRunBody')} />
      ) : (
        <>
          <div className="stats">
            <Stat value={money(r.summary.mean)} label={t('qn.expectedLoss')} note={t('qn.combinedNote')} />
            <Stat value={money(r.summary.percentiles.p99)} label={t('qn.oneIn100')} />
            <Stat value={money(r.summary.percentiles.p995)} label={t('qn.oneIn200')} />
            <Stat value={money(r.diversification.p99)} label={t('qn.diversification')} note={t('qn.diversificationNote', { pct: r.diversification.p99Pct.toFixed(0) })} />
          </div>
          <CurveChart s={r.summary} money={money} title={t('qn.portfolioCurveTitle')} />
          <Section title={t('qn.standalone')}>
            <div className="table-wrap">
              <table className="t">
                <caption className="visually-hidden">{t('qn.standalone')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('qn.scenario')}</th>
                    <th scope="col" className="num">
                      {t('qn.expectedLoss')}
                    </th>
                    <th scope="col" className="num">
                      {t('qn.oneIn100')}
                    </th>
                    <th scope="col" className="num">
                      {t('qn.oneIn200')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {r.standalone.map((s) => (
                    <tr key={s.scenarioId}>
                      <td>
                        <Link to={`/quantification/scenarios/${s.scenarioId}`}>{s.name}</Link>
                        <span className="t__sub num">{s.scenarioNo}</span>
                      </td>
                      <td className="num">{money(s.mean)}</td>
                      <td className="num">{money(s.p99)}</td>
                      <td className="num">{money(s.p995)}</td>
                    </tr>
                  ))}
                  <tr>
                    <th scope="row">{t('qn.sumAlone')}</th>
                    <td className="num">{money(sum('mean'))}</td>
                    <td className="num">{money(sum('p99'))}</td>
                    <td className="num">{money(sum('p995'))}</td>
                  </tr>
                  <tr>
                    <th scope="row">{t('qn.together')}</th>
                    <td className="num">{money(r.summary.mean)}</td>
                    <td className="num">{money(r.summary.percentiles.p99)}</td>
                    <td className="num">{money(r.summary.percentiles.p995)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="small muted">{t('qn.ranOn', { when: f.dateTime(x.lastRun!.createdAt), n: f.number(x.lastRun!.iterations), seed: x.lastRun!.seed })}</p>
          </Section>
        </>
      )}
      <Section title={t('qn.correlations')}>
        {x.correlations.length === 0 ? (
          <p className="muted">{t('qn.noCorrelations')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('qn.correlations')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('qn.pairCol')}</th>
                  <th scope="col" className="num">
                    {t('qn.rhoCol')}
                  </th>
                  <th scope="col">{t('qn.whyCol')}</th>
                </tr>
              </thead>
              <tbody>
                {x.correlations.map((c) => (
                  <tr key={`${c.a}${c.b}`}>
                    <td>{t('qn.between', { a: names.get(c.a) ?? c.a.slice(0, 8), b: names.get(c.b) ?? c.b.slice(0, 8) })}</td>
                    <td className="num">{c.rho.toFixed(2)}</td>
                    <td>{c.rationale}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r && <p className="small muted">{t('qn.assumptionLine', { dependence: r.assumptions.dependence, unlisted: r.assumptions.unlistedPairs })}</p>}
      </Section>
      {running && <RunDialog path="portfolio" id={x.id} scenarios={x.scenarioIds.length} invalidate={[ak.portfolio(id), ak.portfolios]} onClose={() => setRunning(false)} />}
    </>
  );
}

// ---------------------------------------------------------------- model card

/** How the engine works, its assumptions and limits: what a model validator asks for first. */
export function ModelPage() {
  const { t } = useTranslation();
  const m = useModelCard();
  if (m.isPending) return <Loading />;
  if (m.isError) return <ErrorState error={m.error} onRetry={() => void m.refetch()} />;
  const c = m.data;
  const list = (title: string, items: string[]) => (
    <Section title={title}>
      <ul className="prose">
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </Section>
  );
  return (
    <>
      <PageHeader title={t('qn.modelTitle')} intro={c.purpose} />
      <Facts
        items={[
          [t('qn.engineVersion'), <span className="num">{c.engineVersion}</span>],
          [t('qn.reproducibility'), c.reproducibility],
          [t('qn.validation'), c.validation],
        ]}
      />
      {list(t('qn.method'), c.method)}
      {list(t('qn.assumptionsList'), c.assumptions)}
      {list(t('qn.limitations'), c.limitations)}
    </>
  );
}

// ---------------------------------------------------------------- risk tab

/** The risk page's "Loss estimates" tab: this risk's scenarios, and a way to add one. */
export function RiskLossTab({ risk }: { risk: { id: string; riskNo: string; title: string } }) {
  const { t } = useTranslation();
  const p = usePermissions();
  const list = useScenarios(risk.id);
  const [creating, setCreating] = useState(false);
  return (
    <Section
      title={t('qn.lossEstimates')}
      actions={
        p.can('QUANT', 'CHANGE') && (
          <Button size="small" onClick={() => setCreating(true)}>
            {t('qn.newScenario')}
          </Button>
        )
      }
    >
      {list.isPending ? (
        <Loading lines={2} />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <p className="muted">{t('qn.noRiskScenarios')}</p>
      ) : (
        <ScenarioTable rows={list.data} caption={t('qn.lossEstimates')} showRisk={false} />
      )}
      {creating && <ScenarioDialog risk={{ id: risk.id, label: `${risk.riskNo} ${risk.title}` }} onClose={() => setCreating(false)} />}
    </Section>
  );
}
