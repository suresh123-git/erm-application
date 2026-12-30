import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { byId, useActiveScoring, useCategories, useOrgTree } from '../../api/admin-queries';
import type { Assessment, RiskAggregate } from '../../api/models';
import { useMe } from '../../api/queries';
import { appetiteFor, categoryLabel, num, rk, useAggregate, useAppetiteStatus, useEffectiveness, useIndicatorValues, useRiskAssessments } from '../../api/risk-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Sparkline } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';
import { RecordHistory } from '../admin/RecordHistory';
import { RiskForm } from './RiskForm';
import { BowtieTab, RelatedRisksTab } from '../graph/Graph';
import { RiskLossTab } from '../quant/Quant';
import { AiAssist } from '../ai/Suggestions';
import { StatusLabel } from './Register';

type Kind = 'inherent' | 'residual' | 'target';

/**
 * The score track (URK-03): inherent, residual and target on one scale, with the appetite tolerance marked,
 * so the distance still to travel is the first thing on the page.
 */
export function ScoreTrack({ scores, tolerance, max }: { scores: Partial<Record<Kind, { score: number; band: string }>>; tolerance: number | null; max: number }) {
  const { t } = useTranslation();
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / max) * 100))}%`;
  const kinds: Kind[] = ['target', 'residual', 'inherent'];
  const shown = kinds.filter((k) => scores[k]);
  if (!shown.length) return <p className="muted">{t('risk.noScores')}</p>;
  return (
    <figure className="track">
      <figcaption className="visually-hidden">{t('risk.trackCaption')}</figcaption>
      <div className="track__rail" aria-hidden="true">
        {tolerance !== null && <span className="track__appetite" style={{ left: 0, width: pct(tolerance) }} />}
        {scores.residual && scores.inherent && (
          <span className="track__gap" style={{ left: pct(Math.min(scores.residual.score, scores.inherent.score)), width: `calc(${pct(Math.abs(scores.inherent.score - scores.residual.score))})` }} />
        )}
        {shown.map((k) => (
          <span key={k} className={`track__mark track__mark--${k}`} style={{ left: pct(scores[k]!.score) }}>
            <span className="track__label">
              {t(`risk.${k}`)} <b className="num">{scores[k]!.score}</b>
            </span>
          </span>
        ))}
        {tolerance !== null && (
          <span className="track__limit" style={{ left: pct(tolerance) }}>
            <span className="track__label track__label--below">
              {t('risk.appetite')} <b className="num">{tolerance}</b>
            </span>
          </span>
        )}
      </div>
      <ul className="visually-hidden">
        {shown.map((k) => (
          <li key={k}>{t('risk.trackItem', { kind: t(`risk.${k}`), score: scores[k]!.score, band: scores[k]!.band })}</li>
        ))}
        {tolerance !== null && <li>{t('risk.trackAppetite', { score: tolerance })}</li>}
      </ul>
    </figure>
  );
}

function IndicatorCard({ i }: { i: RiskAggregate['indicators'][number] }) {
  const { t } = useTranslation();
  const v = useIndicatorValues(i.id);
  const values = (v.data ?? []).slice().sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).map((x) => Number(x.value));
  return (
    <li className={`kri kri--${i.lastStatus ?? 'none'}`}>
      <div className="kri__head">
        <span className="num muted">{i.code}</span>
        <span className="kri__rag">{i.lastStatus ? t(`risk.rag.${i.lastStatus}`) : t('risk.noValue')}</span>
      </div>
      <b>{i.name}</b>
      <div className="kri__foot">
        <span className="num kri__value">{num(i.lastValue) ?? '—'}</span>
        <Sparkline values={values.slice(-12)} width={96} height={24} label={values.length > 1 ? t('risk.trend', { count: values.length }) : undefined} />
      </div>
    </li>
  );
}

function NewAssessment({ riskId, onClose }: { riskId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [kind, setKind] = useState<Kind>('residual');
  const m = useApiMutation({
    fn: async () => data<Assessment>(await api.POST('/v1/risks/{id}/assessments', { params: { path: { id: riskId } }, body: { kind, ratings: {} } as never })),
    invalidate: [rk.riskAssessments(riskId), rk.aggregate(riskId), rk.mine],
    success: '',
    onDone: (a) => nav(`/risks/assessments/${a.id}`),
  });
  return (
    <FormDialog open title={t('risk.newAssessment')} description={t('risk.newAssessmentIntro')} submitLabel={t('risk.startAssessment')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <SelectField label={t('risk.kind')} options={(['inherent', 'residual', 'target'] as const).map((k) => ({ value: k, label: t(`risk.kindHelp.${k}`) }))} value={kind} onChange={(e) => setKind(e.target.value as Kind)} />
    </FormDialog>
  );
}

function Treatment({ riskId, onClose }: { riskId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [decision, setDecision] = useState('mitigate');
  const [rationale, setRationale] = useState('');
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/risks/{id}/treatment', { params: { path: { id: riskId } }, body: { decision: decision as 'mitigate', rationale } })),
    invalidate: [rk.aggregate(riskId)],
    success: t('risk.treatmentProposed'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('risk.proposeTreatment')} description={t('risk.treatmentIntro')} submitLabel={t('risk.propose')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => rationale.trim().length >= 10 && m.mutate(undefined)}>
      <SelectField label={t('risk.decision')} options={['accept', 'mitigate', 'transfer', 'avoid'].map((d) => ({ value: d, label: t(`risk.treat.${d}`) }))} value={decision} onChange={(e) => setDecision(e.target.value)} />
      <TextAreaField label={t('risk.rationale')} required rows={4} minLength={10} maxLength={4000} hint={t('risk.rationaleHint')} value={rationale} onChange={(e) => setRationale(e.target.value)} error={m.fieldErrors.rationale} />
    </FormDialog>
  );
}

function Retire({ riskId, onClose }: { riskId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/risks/{id}/retire', { params: { path: { id: riskId } }, body: { reason } })),
    invalidate: [rk.risks],
    success: t('risk.retired'),
    onDone: onClose,
  });
  return (
    <FormDialog open danger title={t('risk.retireTitle')} description={t('risk.retireIntro')} submitLabel={t('risk.retire')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => reason.trim().length >= 10 && m.mutate(undefined)}>
      <TextAreaField label={t('risk.reason')} required rows={3} minLength={10} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
    </FormDialog>
  );
}

export function AddAction({ riskId, onClose }: { riskId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState<Person | null>(null);
  const [due, setDue] = useState('');
  const [evidence, setEvidence] = useState(false);
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/risks/{id}/action-plans', { params: { path: { id: riskId } }, body: { title: title.trim(), ownerId: owner!.id, dueDate: due, evidenceRequired: evidence } })),
    invalidate: [rk.aggregate(riskId), rk.actions],
    success: t('risk.actionAdded'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('risk.addAction')} submitLabel={t('risk.addAction')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => title.trim().length >= 3 && owner && due && m.mutate(undefined)}>
      <TextField label={t('risk.actionTitle')} required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} error={m.fieldErrors.title} />
      <PersonPicker label={t('risk.owner')} required value={owner} onChange={setOwner} />
      <TextField label={t('risk.dueDate')} type="date" required value={due} onChange={(e) => setDue(e.target.value)} error={m.fieldErrors.dueDate} />
      <CheckboxField label={t('risk.evidenceRequired')} checked={evidence} onChange={(e) => setEvidence(e.target.checked)} />
    </FormDialog>
  );
}

export function RiskDetailPage() {
  const { id = '' } = useParams();
  // R1: the register's Assess link opens straight on the Assessments tab.
  const tabParam = useSearchParams()[0].get('tab');
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const agg = useAggregate(id);
  const assessments = useRiskAssessments(id);
  const eff = useEffectiveness(id);
  const scoring = useActiveScoring();
  const cats = useCategories();
  const appetite = useAppetiteStatus();
  const units = useOrgTree();
  const [dialog, setDialog] = useState<'assess' | 'treat' | 'retire' | 'action' | null>(null);
  const a = agg.data;
  const names = usePeopleNames([a?.risk.ownerId, ...(a?.actions.map((x) => x.ownerId) ?? []), ...(assessments.data?.map((x) => x.assessorId) ?? []), a?.treatment?.proposedBy]);
  const submit = useApiMutation({
    fn: async () => data(await api.POST('/v1/risks/{id}/submit', { params: { path: { id } } })),
    invalidate: [rk.risks],
    success: t('risk.submitted'),
  });

  if (agg.isPending) return <Loading />;
  if (agg.isError) return <ErrorState error={agg.error} onRetry={() => void agg.refetch()} />;
  const r = a!.risk;
  const scores: Partial<Record<Kind, { score: number; band: string }>> = {};
  for (const s of a!.currentScores) scores[s.scoreType] = { score: Number(s.score), band: s.bandCode };
  const bands = scoring.data?.definition.bands ?? [];
  const max = Math.max(25, ...bands.map((b) => b.max), ...Object.values(scores).map((s) => s!.score));
  const tol = appetiteFor(appetite.data, units.data, cats.data, r);
  const tolerance = tol ? Number(tol.toleranceScore) : null;
  const above = a!.openBreaches.length > 0;
  const exposure = a!.currentScores.find((s) => s.scoreType === 'residual')?.exposure;
  // Same rule as the API: the owner with any change right, or anyone with change rights over the risk's unit.
  const canChange = perms.canAt('RISK', 'CHANGE', r.orgUnitId) || (r.ownerId === me.data?.user.id && perms.can('RISK', 'CHANGE'));

  return (
    <>
      <PageHeader
        back={<Link to="/risks">{t('risk.register')}</Link>}
        title={r.title}
        intro={
          <>
            <span className="num">{r.riskNo}</span> · {categoryLabel(cats.data, r.categoryId) || r.categoryCode} · {byId(units.data).get(r.orgUnitId)?.name ?? r.orgUnitName ?? ''} · {t('risk.ownedBy', { name: names(r.ownerId) })} · <StatusLabel status={r.status} />
          </>
        }
        actions={
          r.status !== 'retired' && (
            <>
              {canChange && (
                <Link to={`/risks/${r.id}/edit`} className="btn">
                  {t('risk.edit')}
                </Link>
              )}
              {r.status === 'draft' && canChange && (
                <Button variant="primary" busy={submit.isPending} onClick={() => submit.mutate(undefined)}>
                  {t('risk.submit')}
                </Button>
              )}
              {r.status === 'active' && (
                <Can object="RISK_ASSESSMENT" activity="CREATE">
                  <Button variant="primary" onClick={() => setDialog('assess')}>
                    {t('risk.newAssessment')}
                  </Button>
                </Can>
              )}
            </>
          )
        }
      />
      {submit.formError && <Banner tone="critical">{submit.formError}</Banner>}
      {above && <Banner tone="critical">{t('risk.aboveBanner', { count: a!.openBreaches.length })}</Banner>}

      <section className="panel" aria-labelledby="track-h">
        <h2 id="track-h" className="panel__title">
          {t('risk.whereItStands')}
        </h2>
        <ScoreTrack scores={scores} tolerance={tolerance} max={max} />
        <div className="track__facts">
          {(['inherent', 'residual', 'target'] as Kind[]).map((k) => (
            <div key={k}>
              <span className="muted">{t(`risk.${k}`)}</span>
              {scores[k] ? <SeverityChip band={scores[k]!.band} score={scores[k]!.score} /> : <span className="muted">{t('risk.notAssessed')}</span>}
            </div>
          ))}
          <div>
            <span className="muted">{t('risk.exposure')}</span>
            <b className="num">{num(exposure) !== null ? f.inr(Number(exposure)) : '—'}</b>
          </div>
        </div>
      </section>

      <Tabs
        label={t('risk.sections')}
        initial={tabParam ?? undefined}
        tabs={[
          {
            id: 'overview',
            label: t('risk.tab.overview'),
            content: (
              <div className="stack">
                {r.description && <p className="prose">{r.description}</p>}
                <AiAssist
                  targetId={r.id}
                  orgUnitId={r.orgUnitId}
                  invalidate={[rk.risk(r.id), rk.aggregate(r.id)]}
                  asks={[
                    { task: 'risk_category', label: t('ai.askCategory'), run: async () => data(await api.POST('/v1/ai/suggest/risk-category', { body: { riskId: r.id } as never })) },
                    { task: 'duplicate_risks', label: t('ai.askDuplicates'), run: async () => data(await api.POST('/v1/ai/suggest/duplicate-risks', { body: { riskId: r.id } as never })) },
                  ]}
                />
                <div className="form-row">
                  <Section title={t('risk.drivers')}>
                    {a!.drivers.length ? (
                      <ul className="plain">
                        {a!.drivers.map((d) => (
                          <li key={d.id}>
                            {d.description}
                            {d.category && <span className="t__sub">{d.category}</span>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">{t('risk.noneYet')}</p>
                    )}
                  </Section>
                  <Section title={t('risk.impacts')}>
                    {a!.impacts.length ? (
                      <ul className="plain">
                        {a!.impacts.map((d) => (
                          <li key={d.id}>
                            {d.description}
                            {d.category && <span className="t__sub">{d.category}</span>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted">{t('risk.noneYet')}</p>
                    )}
                  </Section>
                </div>
                <Section
                  title={t('risk.treatment')}
                  actions={
                    r.status === 'active' &&
                    canChange &&
                    a!.treatment?.status !== 'in_review' && (
                      <Button size="small" onClick={() => setDialog('treat')}>
                        {a!.treatment ? t('risk.changeTreatment') : t('risk.proposeTreatment')}
                      </Button>
                    )
                  }
                >
                  {a!.treatment ? (
                    <Facts
                      items={[
                        [t('risk.decision'), t(`risk.treat.${a!.treatment.decision}`)],
                        [t('risk.rationale'), a!.treatment.rationale],
                        [t('work.state'), t(`risk.treatStatus.${a!.treatment.status}`, { defaultValue: a!.treatment.status })],
                        [t('risk.proposedBy'), `${names(a!.treatment.proposedBy)}, ${f.date(a!.treatment.proposedAt)}`],
                      ]}
                    />
                  ) : (
                    <p className="muted">{t('risk.noTreatment')}</p>
                  )}
                </Section>
                <Section title={t('risk.objectives')}>
                  {a!.objectives.length ? (
                    <ul className="plain">
                      {a!.objectives.map((o) => (
                        <li key={o.id}>
                          <span className="num">{o.code}</span> {o.name}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">{t('risk.noObjectives')}</p>
                  )}
                </Section>
              </div>
            ),
          },
          {
            id: 'assessments',
            label: t('risk.tab.assessments', { count: assessments.data?.length ?? a!.assessments.length }),
            content: assessments.isError ? (
              <ErrorState error={assessments.error} />
            ) : (assessments.data ?? []).length === 0 ? (
              <Empty title={t('risk.noAssessments')} body={t('risk.noAssessmentsBody')} />
            ) : (
              <div className="table-wrap">
                <table className="t">
                  <caption className="visually-hidden">{t('risk.tab.assessments', { count: assessments.data!.length })}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('risk.kind')}</th>
                      <th scope="col">{t('risk.score')}</th>
                      <th scope="col">{t('risk.assessor')}</th>
                      <th scope="col">{t('work.state')}</th>
                      <th scope="col">{t('risk.updated')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assessments.data!.map((x) => (
                      <tr key={x.id}>
                        <td>
                          <Link to={`/risks/assessments/${x.id}`}>{t(`risk.${x.kind}`)}</Link>
                          {x.overrideBand && <span className="t__sub">{t('risk.overridden')}</span>}
                        </td>
                        <td>{x.finalBand ?? x.computedBand ? <SeverityChip band={x.finalBand ?? x.computedBand} score={num(x.finalScore ?? x.computedScore)} /> : <span className="muted">—</span>}</td>
                        <td>{names(x.assessorId)}</td>
                        <td>{t(`risk.aStatus.${x.status}`, { defaultValue: x.status })}</td>
                        <td className="num muted">{f.shortDate(x.decidedAt ?? x.submittedAt ?? x.dueDate ?? new Date())}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ),
          },
          {
            id: 'controls',
            label: t('risk.tab.controls', { count: a!.controls.length }),
            content: a!.controls.length === 0 ? (
              <Empty title={t('risk.noControls')} body={t('risk.noControlsBody')} />
            ) : (
              <div className="stack">
                {eff.data && (
                  <p>
                    {t('risk.overallEffectiveness')} <b>{t(`risk.eff.${eff.data.overall}`, { defaultValue: eff.data.overall })}</b>
                  </p>
                )}
                <ul className="plain rows">
                  {a!.controls.map((c) => (
                    <li key={c.id}>
                      <span>
                        <span className="num muted">{c.controlNo}</span> <b>{c.title}</b>
                        {c.keyControl && <span className="tag">{t('risk.keyControl')}</span>}
                      </span>
                      <span className="muted">{t('risk.design', { rating: t(`risk.eff.${c.designRating}`, { defaultValue: c.designRating ?? '—' }) })}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ),
          },
          {
            id: 'indicators',
            label: t('risk.tab.indicators', { count: a!.indicators.length }),
            content: a!.indicators.length === 0 ? (
              <Empty title={t('risk.noIndicators')} body={t('risk.noIndicatorsBody')} action={<Link to="/risks/indicators">{t('risk.goIndicators')}</Link>} />
            ) : (
              <ul className="kris">
                {a!.indicators.map((i) => (
                  <IndicatorCard key={i.id} i={i} />
                ))}
              </ul>
            ),
          },
          {
            id: 'actions',
            label: t('risk.tab.actions', { count: a!.actions.length }),
            content: (
              <div className="stack">
                {r.status !== 'retired' && (
                  <Can object="ACTION_PLAN" activity="CREATE">
                    <div>
                      <Button size="small" onClick={() => setDialog('action')}>
                        {t('risk.addAction')}
                      </Button>
                    </div>
                  </Can>
                )}
                {a!.actions.length === 0 ? (
                  <Empty title={t('risk.noActions')} body={t('risk.noActionsBody')} />
                ) : (
                  <ul className="plain rows">
                    {a!.actions.map((x) => {
                      const late = x.status !== 'done' && x.status !== 'cancelled' && f.daysFromToday(x.dueDate) < 0;
                      return (
                        <li key={x.id}>
                          <span>
                            <span className="num muted">{x.actionNo}</span> <b>{x.title}</b>
                            <span className="t__sub">
                              {names(x.ownerId)} · {late ? <span style={{ color: 'var(--danger)' }}>{t('risk.overdueSince', { date: f.shortDate(x.dueDate) })}</span> : t('risk.dueOn', { date: f.shortDate(x.dueDate) })}
                            </span>
                          </span>
                          <span className="progress" role="progressbar" aria-valuenow={x.pctDone} aria-valuemin={0} aria-valuemax={100} aria-label={t('risk.progressOf', { title: x.title })}>
                            <span style={{ width: `${x.pctDone}%` }} />
                          </span>
                          <span className="muted">{t(`risk.actStatus.${x.status}`, { defaultValue: x.status })}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ),
          },
          { id: 'bowtie', label: t('risk.tab.bowtie'), content: <BowtieTab risk={{ ...r, residualBand: scores.residual?.band ?? null }} /> },
          { id: 'related', label: t('risk.tab.related'), content: <RelatedRisksTab risk={r} /> },
          ...(perms.can('QUANT', 'DISPLAY') ? [{ id: 'losses', label: t('risk.tab.losses'), content: <RiskLossTab risk={r} /> }] : []),
          { id: 'history', label: t('risk.tab.history'), content: <RecordHistory objectType="RISK" id={r.id} entries={a!.history} /> },
        ]}
      />

      {r.status === 'active' && (
        <Can object="RISK" activity="RETIRE" orgUnitId={r.orgUnitId}>
          <p style={{ marginTop: 32 }}>
            <Button variant="quiet" onClick={() => setDialog('retire')}>
              {t('risk.retire')}
            </Button>
          </p>
        </Can>
      )}

      {dialog === 'assess' && <NewAssessment riskId={r.id} onClose={() => setDialog(null)} />}
      {dialog === 'treat' && <Treatment riskId={r.id} onClose={() => setDialog(null)} />}
      {dialog === 'retire' && <Retire riskId={r.id} onClose={() => setDialog(null)} />}
      {dialog === 'action' && <AddAction riskId={r.id} onClose={() => setDialog(null)} />}
    </>
  );
}

export function EditRiskPage() {
  const { id = '' } = useParams();
  const agg = useAggregate(id);
  if (agg.isPending) return <Loading />;
  if (agg.isError) return <ErrorState error={agg.error} onRetry={() => void agg.refetch()} />;
  return <RiskForm existing={agg.data} />;
}
