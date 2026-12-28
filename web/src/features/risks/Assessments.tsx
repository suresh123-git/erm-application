import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useOrgTree } from '../../api/admin-queries';
import type { Assessment, Campaign, ScoringProfile } from '../../api/models';
import { num, rk, useAssessment, useCampaigns, useMyAssessments, useRisk } from '../../api/risk-queries';
import { useMe } from '../../api/queries';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';

const useProfile = (id: string | undefined) =>
  useQuery({ queryKey: ['scoring-profiles', id], enabled: !!id, staleTime: Infinity, queryFn: async () => data<ScoringProfile>(await api.GET('/v1/scoring-profiles/{id}', { params: { path: { id: id! } } })) });

function RiskTitle({ id }: { id: string }) {
  const r = useRisk(id);
  return r.data ? (
    <>
      <span className="num muted">{r.data.riskNo}</span> {r.data.title}
    </>
  ) : (
    <span className="skeleton" style={{ width: 160, height: 14 }} />
  );
}

function NewCampaign({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const [name, setName] = useState('');
  const [kind, setKind] = useState('residual');
  const [scope, setScope] = useState('');
  const [children, setChildren] = useState(true);
  const [due, setDue] = useState('');
  const m = useApiMutation({
    fn: async () => data<Campaign>(await api.POST('/v1/assessment-campaigns', { body: { name: name.trim(), kind: kind as 'residual', scopeOrgId: scope, includeChildren: children, dueDate: due } })),
    invalidate: [rk.campaigns],
    success: t('risk.campaignCreated'),
    onDone: (c) => nav(`/risks/campaigns/${c.id}`),
  });
  return (
    <FormDialog open title={t('risk.newCampaign')} description={t('risk.newCampaignIntro')} submitLabel={t('risk.createCampaign')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => name.trim().length >= 3 && scope && due && m.mutate(undefined)}>
      <TextField label={t('risk.campaignName')} required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('risk.campaignNameHint')} />
      <SelectField label={t('risk.kind')} options={['inherent', 'residual', 'target'].map((k) => ({ value: k, label: t(`risk.kindHelp.${k}`) }))} value={kind} onChange={(e) => setKind(e.target.value)} />
      <SelectField label={t('risk.scope')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={scope} onChange={(e) => setScope(e.target.value)} />
      <CheckboxField label={t('risk.includeChildren')} checked={children} onChange={(e) => setChildren(e.target.checked)} />
      <TextField label={t('risk.dueDate')} type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
    </FormDialog>
  );
}

function Progress({ done, total, overdue }: { done: number; total: number; overdue: number }) {
  const { t } = useTranslation();
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <span className="campaign-progress">
      <span className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t('risk.campaignProgress')}>
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="num">{t('risk.doneOf', { done, total })}</span>
      {overdue > 0 && <span style={{ color: 'var(--danger)' }}>{t('risk.overdueN', { count: overdue })}</span>}
    </span>
  );
}

/** My assessments and the campaigns that sent them (UAS-01, UAS-02). */
export function AssessmentsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const mine = useMyAssessments();
  const canSeeCampaigns = perms.can('RISK_ASSESSMENT', 'DISPLAY');
  const campaigns = useCampaigns(canSeeCampaigns);
  const units = useOrgTree();
  const unitMap = byId(units.data);
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader title={t('risk.nav.assessments')} intro={t('risk.assessmentsIntro')} />
      <Section title={t('risk.myAssessments')}>
        {mine.isPending ? (
          <Loading lines={2} />
        ) : mine.isError ? (
          <ErrorState error={mine.error} onRetry={() => void mine.refetch()} />
        ) : mine.data.length === 0 ? (
          <Empty title={t('risk.noMine')} body={t('risk.noMineBody')} />
        ) : (
          <ul className="plain rows">
            {mine.data.map((a) => {
              const late = a.dueDate && f.daysFromToday(a.dueDate) < 0;
              return (
                <li key={a.id}>
                  <span>
                    <Link to={`/risks/assessments/${a.id}`}>
                      <RiskTitle id={a.riskId} />
                    </Link>
                    <span className="t__sub">
                      {t(`risk.${a.kind}`)} · {t(`risk.aStatus.${a.status}`, { defaultValue: a.status })}
                    </span>
                  </span>
                  <span className={late ? '' : 'muted'} style={late ? { color: 'var(--danger)' } : undefined}>
                    {a.dueDate ? (late ? t('risk.overdueSince', { date: f.shortDate(a.dueDate) }) : t('risk.dueOn', { date: f.shortDate(a.dueDate) })) : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {canSeeCampaigns && (
        <Section
          title={t('risk.campaigns')}
          actions={
            <Can object="RISK_ASSESSMENT" activity="CAMPAIGN">
              <Button size="small" onClick={() => setCreating(true)}>
                {t('risk.newCampaign')}
              </Button>
            </Can>
          }
        >
          {campaigns.isPending ? (
            <Loading lines={2} />
          ) : campaigns.isError ? (
            <ErrorState error={campaigns.error} />
          ) : campaigns.data.length === 0 ? (
            <Empty title={t('risk.noCampaigns')} body={t('risk.noCampaignsBody')} />
          ) : (
            <ul className="plain rows">
              {campaigns.data.map((c) => (
                <li key={c.id}>
                  <span>
                    <Link to={`/risks/campaigns/${c.id}`}>
                      <b>{c.name}</b>
                    </Link>
                    <span className="t__sub">
                      {t(`risk.${c.kind}`)} · {unitMap.get(c.scopeOrgId)?.name ?? ''} · {t('risk.dueOn', { date: f.shortDate(c.dueDate) })}
                    </span>
                  </span>
                  {c.status === 'draft' ? <span className="muted">{t('risk.notLaunched')}</span> : <Progress done={c.done ?? 0} total={c.total ?? 0} overdue={c.overdue ?? 0} />}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      {creating && <NewCampaign onClose={() => setCreating(false)} />}
    </>
  );
}

export function CampaignPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const units = useOrgTree();
  const c = useQuery({ queryKey: [...rk.campaigns, id], queryFn: async () => data<Campaign>(await api.GET('/v1/assessment-campaigns/{id}', { params: { path: { id } } })) });
  const [confirm, setConfirm] = useState(false);
  const launch = useApiMutation({
    fn: async () => data<{ launched: number }>(await api.POST('/v1/assessment-campaigns/{id}/launch', { params: { path: { id } } })),
    invalidate: [rk.campaigns, rk.mine],
    success: (r) => t('risk.launched', { count: r.launched ?? 0 }),
    onDone: () => setConfirm(false),
  });
  if (c.isPending) return <Loading />;
  if (c.isError) return <ErrorState error={c.error} onRetry={() => void c.refetch()} />;
  const k = c.data;
  const prog = k.progress ?? [];
  const total = prog.reduce((s, p) => s + p.count, 0);
  const done = prog.filter((p) => p.status === 'approved' || p.status === 'rejected').reduce((s, p) => s + p.count, 0);
  const overdue = prog.reduce((s, p) => s + (p.overdue ?? 0), 0);
  return (
    <>
      <PageHeader
        back={<Link to="/risks/assessments">{t('risk.nav.assessments')}</Link>}
        title={k.name}
        actions={
          k.status === 'draft' && (
            <Can object="RISK_ASSESSMENT" activity="CAMPAIGN" orgUnitId={k.scopeOrgId}>
              <Button variant="primary" onClick={() => setConfirm(true)}>
                {t('risk.launch')}
              </Button>
            </Can>
          )
        }
      />
      <Section title={t('risk.campaignDetails')}>
        <Facts
          items={[
            [t('risk.kind'), t(`risk.${k.kind}`)],
            [t('risk.scope'), `${byId(units.data).get(k.scopeOrgId)?.name ?? ''}${k.includeChildren ? ` ${t('risk.andBelow')}` : ''}`],
            [t('risk.dueDate'), f.date(k.dueDate)],
            [t('work.state'), k.status === 'draft' ? t('risk.notLaunched') : t('risk.launchedOn', { date: f.date(k.launchedAt!) })],
          ]}
        />
      </Section>
      {k.status !== 'draft' && (
        <Section title={t('risk.campaignProgress')}>
          <Progress done={done} total={total} overdue={overdue} />
          <ul className="plain rows" style={{ marginTop: 12 }}>
            {prog.map((p) => (
              <li key={p.status}>
                <span>{t(`risk.aStatus.${p.status}`, { defaultValue: p.status })}</span>
                <b className="num">{p.count}</b>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <FormDialog open={confirm} title={t('risk.launchTitle')} description={t('risk.launchIntro')} submitLabel={t('risk.launch')} busy={launch.isPending} error={launch.formError} onClose={() => setConfirm(false)} onSubmit={() => launch.mutate(undefined)}>
        <p>{t('risk.launchBody', { date: f.date(k.dueDate) })}</p>
      </FormDialog>
    </>
  );
}

type Ratings = Record<string, { level?: number; rationale: string }>;

/**
 * The assessment form (UAS-03): a card per scored dimension with each level's description,
 * the live score from the same engine the API uses, an override with a reason, and exposure in rupees.
 */
export function AssessmentPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const a = useAssessment(id);
  const profile = useProfile(a.data?.profileId);
  const names = usePeopleNames([a.data?.assessorId]);
  const [ratings, setRatings] = useState<Ratings>({});
  const [override, setOverride] = useState(false);
  const [overrideBand, setOverrideBand] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [exposure, setExposure] = useState('');
  const [comment, setComment] = useState('');
  const [loaded, setLoaded] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!a.data || loaded === a.data.id) return;
    const r: Ratings = {};
    for (const s of a.data.scores ?? []) r[s.dimension] = { level: s.level, rationale: s.rationale ?? '' };
    setRatings(r);
    setOverride(!!a.data.overrideBand);
    setOverrideBand(a.data.overrideBand ?? '');
    setOverrideReason(a.data.overrideReason ?? '');
    setExposure(num(a.data.exposure)?.toString() ?? '');
    setComment(a.data.comment ?? '');
    setLoaded(a.data.id);
  }, [a.data, loaded]);

  const def = profile.data?.definition;
  const scored = useMemo(() => (def ? def.dimensions.filter((d) => def.scoredDimensions.includes(d.key)) : []), [def]);
  const levels = Object.fromEntries(Object.entries(ratings).filter(([, v]) => v.level).map(([k, v]) => [k, v.level!]));
  const complete = scored.every((d) => levels[d.key]);
  const preview = useQuery({
    queryKey: ['scoring-preview', profile.data?.id, levels],
    enabled: !!def && complete,
    staleTime: Infinity,
    queryFn: async () => data<{ score: number; band: { code: string; label: string } }>(await api.POST('/v1/scoring-profiles/preview', { body: { definition: def, ratings: levels } })),
  });

  const editable = a.data?.status === 'draft' && a.data.assessorId === me.data?.user.id;
  const body = () => ({
    ratings: Object.fromEntries(Object.entries(ratings).filter(([, v]) => v.level).map(([k, v]) => [k, { level: v.level!, rationale: v.rationale.trim() || undefined }])),
    overrideBand: override ? overrideBand || null : null,
    overrideReason: override ? overrideReason.trim() || null : null,
    exposure: exposure === '' ? null : Number(exposure),
    currency: exposure === '' ? null : 'INR',
    comment: comment.trim() || null,
  });
  const validate = () => {
    if (override && (!overrideBand || overrideReason.trim().length < 10)) return t('risk.overrideNeedsReason');
    if (exposure !== '' && !(Number(exposure) >= 0)) return t('risk.exposureNumber');
    return '';
  };
  const save = useApiMutation({
    fn: async () => data<Assessment>(await api.PATCH('/v1/assessments/{id}', { params: { path: { id } }, headers: ifMatch(a.data!.version), body: body() })),
    invalidate: [rk.assessment(id)],
    success: t('risk.assessmentSaved'),
    onDone: () => setLoaded(null),
  });
  const submit = useApiMutation({
    fn: async () => {
      const saved = data<Assessment>(await api.PATCH('/v1/assessments/{id}', { params: { path: { id } }, headers: ifMatch(a.data!.version), body: body() }));
      return data(await api.POST('/v1/assessments/{id}/submit', { params: { path: { id: saved.id } } }));
    },
    invalidate: [rk.assessment(id), rk.mine, rk.risks],
    success: t('risk.assessmentSubmitted'),
    onDone: () => setLoaded(null),
  });
  const run = (m: { mutate: (v: undefined) => void }) => {
    const p = validate();
    setProblem(p);
    if (!p) m.mutate(undefined);
  };

  if (a.isPending || (a.data && profile.isPending)) return <Loading />;
  if (a.isError) return <ErrorState error={a.error} onRetry={() => void a.refetch()} />;
  if (profile.isError) return <ErrorState error={profile.error} />;
  const x = a.data!;
  const bands = def!.bands;
  const shownScore = editable ? preview.data : x.finalScore !== null ? { score: Number(x.finalScore), band: { code: x.finalBand!, label: x.finalBand! } } : undefined;
  const err = problem || save.formError || submit.formError;

  return (
    <>
      <PageHeader
        back={<Link to={`/risks/${x.riskId}`}>{t('risk.backToRisk')}</Link>}
        title={t('risk.assessmentOf', { kind: t(`risk.${x.kind}`) })}
        intro={
          <>
            <RiskTitle id={x.riskId} /> · {t('risk.byAssessor', { name: names(x.assessorId) })} · {t(`risk.aStatus.${x.status}`, { defaultValue: x.status })}
            {x.dueDate && ` · ${t('risk.dueOn', { date: f.shortDate(x.dueDate) })}`}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {!editable && x.status === 'draft' && <Banner>{t('risk.notYourAssessment')}</Banner>}

      <div className="assess">
        <div className="stack">
          {scored.map((d) => (
            <fieldset key={d.key} className="rating" disabled={!editable}>
              <legend>{d.label}</legend>
              <div className="rating__levels" role="radiogroup" aria-label={d.label}>
                {d.levels.map((l) => {
                  const on = ratings[d.key]?.level === l.level;
                  return (
                    <label key={l.level} className={`rating__level${on ? ' is-on' : ''}`}>
                      <input
                        type="radio"
                        name={`r-${d.key}`}
                        value={l.level}
                        checked={on}
                        onChange={() => setRatings({ ...ratings, [d.key]: { rationale: ratings[d.key]?.rationale ?? '', level: l.level } })}
                      />
                      <span className="rating__n num">{l.level}</span>
                      <b>{l.label}</b>
                      {l.description && <span className="rating__d">{l.description}</span>}
                    </label>
                  );
                })}
              </div>
              <TextAreaField
                label={t('risk.whyLevel', { dimension: d.label.toLowerCase() })}
                rows={2}
                maxLength={2000}
                value={ratings[d.key]?.rationale ?? ''}
                onChange={(e) => setRatings({ ...ratings, [d.key]: { level: ratings[d.key]?.level, rationale: e.target.value } })}
              />
            </fieldset>
          ))}

          <Section title={t('risk.exposureAndNotes')}>
            <TextField label={t('risk.exposureInr')} hint={exposure && Number(exposure) > 0 ? f.inr(Number(exposure)) : t('risk.exposureHint')} inputMode="decimal" disabled={!editable} value={exposure} onChange={(e) => setExposure(e.target.value.replace(/[^\d.]/g, ''))} />
            <TextAreaField label={t('risk.comment')} rows={3} maxLength={4000} disabled={!editable} value={comment} onChange={(e) => setComment(e.target.value)} />
          </Section>
        </div>

        <aside className="assess__side panel" aria-labelledby="result-h">
          <h2 id="result-h" className="panel__title">
            {t('risk.result')}
          </h2>
          <div aria-live="polite" className="assess__score">
            {shownScore ? (
              <>
                <span className="num assess__big">{shownScore.score}</span>
                <SeverityChip band={shownScore.band.code} label={bands.find((b) => b.code === shownScore.band.code)?.label} />
              </>
            ) : (
              <span className="muted">{t('risk.rateAll', { count: scored.filter((d) => !levels[d.key]).length })}</span>
            )}
          </div>
          {editable && (
            <>
              <CheckboxField label={t('risk.overrideBand')} checked={override} onChange={(e) => setOverride(e.target.checked)} />
              {override && (
                <>
                  <SelectField label={t('risk.band')} required placeholder={t('field.choose')} options={bands.map((b) => ({ value: b.code, label: b.label }))} value={overrideBand} onChange={(e) => setOverrideBand(e.target.value)} />
                  <TextAreaField label={t('risk.overrideReason')} required rows={3} minLength={10} maxLength={2000} hint={t('risk.overrideHint')} value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
                </>
              )}
              <div className="stack" style={{ gap: 8 }}>
                <Button variant="primary" busy={submit.isPending} disabled={!complete} onClick={() => run(submit)}>
                  {t('risk.submitAssessment')}
                </Button>
                <Button busy={save.isPending} onClick={() => run(save)}>
                  {t('risk.saveProgress')}
                </Button>
              </div>
              <p className="field__hint">{t('risk.submitHint')}</p>
            </>
          )}
          {!editable && x.overrideBand && <Facts items={[[t('risk.overrideBand'), x.overrideBand], [t('risk.overrideReason'), x.overrideReason ?? '']]} />}
        </aside>
      </div>
    </>
  );
}
