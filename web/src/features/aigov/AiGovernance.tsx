import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { aik, useAiAssessment, useAiSystem, useAiSystems } from '../../api/ai-queries';
import { useOrgTree } from '../../api/admin-queries';
import { api, data, ifMatch } from '../../api/client';
import type { AiAssessment, AiScores, AiSystem, AiSystemRow, AiTier, AnswerStatus } from '../../api/models';
import { useMe } from '../../api/queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { RiskSearch, type PickedRisk } from '../../forms/RiskSearch';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { ShareBar } from '../../ui/Charts';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';

const DEPLOYMENTS = ['built_in_house', 'vendor_product', 'embedded_in_vendor_service', 'api_model'] as const;
const LIFECYCLES = ['idea', 'development', 'pilot', 'production', 'retired'] as const;
const AFFECTS = ['customers', 'employees', 'applicants', 'public', 'patients', 'students', 'internal_only'] as const;
const STATUSES: AnswerStatus[] = ['implemented', 'partial', 'not_implemented', 'not_applicable'];
const FUNCTIONS = ['GOVERN', 'MAP', 'MEASURE', 'MANAGE'] as const;
/** The tier is a risk band, so it wears the severity colours with its word, never colour alone. */
const tierBand = (t: AiTier) => (t === 'high' ? 'HIGH' : t === 'medium' ? 'MEDIUM' : 'LOW');

function TierTag({ tier }: { tier: AiTier }) {
  const { t } = useTranslation();
  return (
    <span className={`chip chip--${tierBand(tier).toLowerCase()}`}>
      <span className="chip__dot" aria-hidden="true" />
      {t(`ag.tierOf.${tier}`)}
    </span>
  );
}

/** AIG-01: every AI system in use, tiered by what it does to people, with its assessments. */
export function AiSystemsPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const list = useAiSystems();
  const names = usePeopleNames((list.data ?? []).map((s) => s.ownerId));
  const [creating, setCreating] = useState(false);
  const due = (list.data ?? []).filter((s) => s.effectiveTier === 'high' && s.latestAssessment !== 'approved' && s.lifecycle !== 'retired').length;
  return (
    <>
      <PageHeader
        title={t('ag.title')}
        intro={t('ag.intro')}
        actions={
          p.can('AI_SYSTEM', 'CHANGE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('ag.new')}
            </Button>
          )
        }
      />
      {due > 0 && <Banner>{t('ag.dueBanner', { count: due })}</Banner>}
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('ag.none')} body={t('ag.noneBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('ag.title')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '40%' }}>
                    {t('ag.system')}
                  </th>
                  <th scope="col">{t('ag.tier')}</th>
                  <th scope="col">{t('ag.lifecycle')}</th>
                  <th scope="col">{t('ag.assessment')}</th>
                  <th scope="col">{t('ag.owner')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <Link to={`/ai-governance/${s.id}`} style={{ fontWeight: 600 }}>
                        {s.name}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{s.systemNo}</span> · {t(`ag.deploymentOf.${s.deployment}`)}
                        {s.managedByPlatform && ` · ${t('ag.platform')}`}
                      </span>
                    </td>
                    <td>
                      <TierTag tier={s.effectiveTier} />
                      {s.tierOverride && <span className="t__sub">{t('ag.overridden')}</span>}
                    </td>
                    <td>{t(`ag.lifecycleOf.${s.lifecycle}`)}</td>
                    <td>{s.latestAssessment ? t(`ag.statusOf.${s.latestAssessment}`) : <span className="muted">{t('ag.notAssessed')}</span>}</td>
                    <td>{names(s.ownerId)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && <SystemDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function SystemDialog({ existing, onClose }: { existing?: AiSystem; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const me = useMe();
  const org = useOrgTree();
  const names = usePeopleNames(existing ? [existing.ownerId] : []);
  const [v, setV] = useState({
    name: existing?.name ?? '',
    purpose: existing?.purpose ?? '',
    orgUnitId: existing?.orgUnitId ?? '',
    provider: existing?.provider ?? '',
    model: existing?.model ?? '',
    deployment: existing?.deployment ?? ('vendor_product' as (typeof DEPLOYMENTS)[number]),
    lifecycle: existing?.lifecycle ?? ('idea' as (typeof LIFECYCLES)[number]),
    dataCategories: (existing?.dataCategories ?? []).join(', '),
    personalData: existing?.personalData ?? false,
    automatedDecisions: existing?.automatedDecisions ?? false,
    affects: existing?.affects ?? ([] as string[]),
  });
  const [owner, setOwner] = useState<Person | null>(existing ? { id: existing.ownerId, name: names(existing.ownerId), email: '', status: 'active' } : null);
  const ownerOrMe = owner ?? (me.data && !existing ? { id: me.data.user.id, name: me.data.user.name, email: me.data.user.email, status: 'active' } : null);
  const [shown, setShown] = useState(false);
  const cats = v.dataCategories
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, '_'))
    .filter(Boolean);
  const errs = {
    name: v.name.trim().length < 3 ? t('ag.err.name') : undefined,
    purpose: v.purpose.trim().length < 10 ? t('ag.err.purpose') : undefined,
    orgUnitId: !v.orgUnitId ? t('ag.err.unit') : undefined,
    dataCategories: cats.some((c) => !/^[a-z_]{2,40}$/.test(c)) ? t('ag.err.categories') : undefined,
    owner: !ownerOrMe ? t('ag.err.owner') : undefined,
  };
  const m = useApiMutation({
    fn: async () => {
      const body = {
        name: v.name.trim(),
        purpose: v.purpose.trim(),
        ownerId: ownerOrMe!.id,
        orgUnitId: v.orgUnitId,
        ...(v.provider.trim() ? { provider: v.provider.trim() } : {}),
        ...(v.model.trim() ? { model: v.model.trim() } : {}),
        deployment: v.deployment,
        lifecycle: v.lifecycle,
        dataCategories: cats,
        personalData: v.personalData,
        automatedDecisions: v.automatedDecisions,
        affects: v.affects,
      };
      return existing
        ? data<AiSystem>(await api.PATCH('/v1/ai-systems/{id}', { params: { path: { id: existing.id } }, headers: ifMatch(existing.version), body: body as never }))
        : data<AiSystemRow>(await api.POST('/v1/ai-systems', { body: body as never }));
    },
    invalidate: [aik.systems, ...(existing ? [aik.system(existing.id)] : [])],
    success: existing ? t('ag.saved') : t('ag.created'),
    onDone: (r) => (existing ? onClose() : nav(`/ai-governance/${r.id}`)),
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <FormDialog
      open
      title={existing ? t('ag.edit') : t('ag.new')}
      description={t('ag.dialogIntro')}
      submitLabel={existing ? t('ag.save') : t('ag.add')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField label={t('ag.name')} required value={v.name} onChange={set('name')} error={shown ? errs.name : undefined} />
      <TextAreaField label={t('ag.purpose')} required rows={3} value={v.purpose} onChange={set('purpose')} error={shown ? errs.purpose : undefined} hint={t('ag.purposeHint')} />
      <div className="form-row">
        <SelectField label={t('ag.deployment')} value={v.deployment} onChange={set('deployment')} options={DEPLOYMENTS.map((d) => ({ value: d, label: t(`ag.deploymentOf.${d}`) }))} />
        <SelectField label={t('ag.lifecycle')} value={v.lifecycle} onChange={set('lifecycle')} options={LIFECYCLES.map((d) => ({ value: d, label: t(`ag.lifecycleOf.${d}`) }))} />
      </div>
      <div className="form-row">
        <TextField label={t('ag.provider')} value={v.provider} onChange={set('provider')} />
        <TextField label={t('ag.model')} value={v.model} onChange={set('model')} />
      </div>
      <SelectField
        label={t('ag.unit')}
        required
        placeholder={t('ag.chooseUnit')}
        value={v.orgUnitId}
        onChange={set('orgUnitId')}
        options={orgOptions(org.data)}
        error={shown ? errs.orgUnitId : undefined}
      />
      <fieldset className="checks">
        <legend>{t('ag.whatItDoes')}</legend>
        <CheckboxField label={t('ag.personalData')} checked={v.personalData} onChange={(e) => setV({ ...v, personalData: e.target.checked })} />
        <CheckboxField label={t('ag.automated')} checked={v.automatedDecisions} onChange={(e) => setV({ ...v, automatedDecisions: e.target.checked })} />
      </fieldset>
      <fieldset className="checks">
        <legend>{t('ag.affects')}</legend>
        {AFFECTS.map((a) => (
          <CheckboxField
            key={a}
            label={t(`ag.affectsOf.${a}`)}
            checked={v.affects.includes(a)}
            onChange={(e) => setV({ ...v, affects: e.target.checked ? [...v.affects, a] : v.affects.filter((x) => x !== a) })}
          />
        ))}
      </fieldset>
      <TextField label={t('ag.dataCategories')} value={v.dataCategories} onChange={set('dataCategories')} error={shown ? errs.dataCategories : undefined} hint={t('ag.dataCategoriesHint')} />
      <PersonPicker label={t('ag.owner')} required value={ownerOrMe} onChange={setOwner} error={shown ? errs.owner : undefined} />
    </FormDialog>
  );
}

export function AiSystemPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const nav = useNavigate();
  const s = useAiSystem(id);
  const org = useOrgTree();
  const names = usePeopleNames(s.data ? [s.data.ownerId, ...s.data.assessments.map((a) => a.assessorId), ...s.data.assessments.map((a) => a.approverId ?? '')].filter(Boolean) : []);
  const [dialog, setDialog] = useState<'' | 'edit' | 'tier' | 'risk'>('');
  const start = useApiMutation({
    fn: async () => data<AiAssessment>(await api.POST('/v1/ai-systems/{id}/assessments', { params: { path: { id } } })),
    invalidate: [aik.system(id), aik.systems],
    onDone: (a) => nav(`/ai-governance/assessments/${a.id}`),
  });
  const unlink = useApiMutation({
    fn: async (riskId: string) => data(await api.PUT('/v1/ai-systems/{id}/risks', { params: { path: { id } }, body: { riskId, linked: false } as never })),
    invalidate: [aik.system(id)],
    success: t('ag.unlinked'),
  });
  if (s.isPending) return <Loading />;
  if (s.isError) return <ErrorState error={s.error} onRetry={() => void s.refetch()} />;
  const x = s.data;
  const canChange = p.canAt('AI_SYSTEM', 'CHANGE', x.orgUnitId) && !x.managedByPlatform;
  const open = x.assessments.find((a) => a.status === 'draft' || a.status === 'returned' || a.status === 'submitted');
  return (
    <>
      <PageHeader
        back={<Link to="/ai-governance">{t('ag.title')}</Link>}
        title={x.name}
        intro={
          <>
            <span className="num">{x.systemNo}</span> · {t(`ag.lifecycleOf.${x.lifecycle}`)} · <TierTag tier={x.effectiveTier} />
          </>
        }
        actions={
          <>
            {p.canAt('AI_SYSTEM', 'ASSESS', x.orgUnitId) &&
              (open ? (
                <Link className="btn btn--primary" to={`/ai-governance/assessments/${open.id}`}>
                  {t('ag.openAssessment')}
                </Link>
              ) : (
                <Button variant="primary" busy={start.isPending} onClick={() => start.mutate(undefined)}>
                  {t('ag.startAssessment')}
                </Button>
              ))}
            {canChange && <Button onClick={() => setDialog('edit')}>{t('ag.edit')}</Button>}
            {canChange && <Button onClick={() => setDialog('tier')}>{t('ag.changeTier')}</Button>}
          </>
        }
      />
      {start.formError && <Banner tone="critical">{start.formError}</Banner>}
      {x.managedByPlatform && <Banner>{t('ag.platformBanner')}</Banner>}
      {x.needsAssessment && <Banner>{t('ag.needsBanner')}</Banner>}
      <p className="prose">{x.purpose}</p>
      <Facts
        items={[
          [
            t('ag.tier'),
            x.tierOverride ? t('ag.tierOverride', { tier: t(`ag.tierOf.${x.tierOverride}`), computed: t(`ag.tierOf.${x.riskTier}`), reason: x.tierOverrideReason }) : t(`ag.tierOf.${x.riskTier}`),
          ],
          [t('ag.why'), x.tierBasis.length ? x.tierBasis.join('; ') : t('ag.noBasis')],
          [t('ag.deployment'), t(`ag.deploymentOf.${x.deployment}`)],
          [t('ag.providerModel'), [x.provider, x.model].filter(Boolean).join(' · ') || '—'],
          [t('ag.unit'), org.data?.find((o) => o.id === x.orgUnitId)?.name ?? '—'],
          [t('ag.owner'), names(x.ownerId)],
          [t('ag.data'), [x.personalData ? t('ag.personalData') : t('ag.noPersonal'), ...x.dataCategories].join(', ')],
          [t('ag.affects'), x.affects.length ? x.affects.map((a) => t(`ag.affectsOf.${a}`)).join(', ') : '—'],
          [t('ag.decides'), x.automatedDecisions ? t('ag.yesAutomated') : t('ag.notAutomated')],
        ]}
      />
      <Section title={t('ag.assessments')}>
        {x.assessments.length === 0 ? (
          <p className="muted">{t('ag.noAssessments')}</p>
        ) : (
          <ul className="plain rows">
            {x.assessments.map((a) => (
              <li key={a.id}>
                <span>
                  <Link to={`/ai-governance/assessments/${a.id}`}>{t('ag.assessmentN', { n: a.version })}</Link>
                  <span className="t__sub">
                    {t(`ag.statusOf.${a.status}`)} · {names(a.assessorId)} · {f.date(a.createdAt)}
                    {a.approverId && ` · ${t('ag.approvedBy', { who: names(a.approverId) })}`}
                  </span>
                </span>
                {a.scores && <span className="num">{t('ag.overallN', { n: a.scores.overall.toFixed(0) })}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section
        title={t('ag.risks')}
        actions={
          canChange && (
            <Button size="small" onClick={() => setDialog('risk')}>
              {t('ag.linkRisk')}
            </Button>
          )
        }
      >
        {x.risks.length === 0 ? (
          <p className="muted">{t('ag.noRisks')}</p>
        ) : (
          <ul className="plain rows">
            {x.risks.map((r) => (
              <li key={r.id}>
                <Link to={`/risks/${r.id}`}>
                  <span className="num">{r.riskNo}</span> {r.title}
                </Link>
                {canChange && (
                  <Button size="small" variant="quiet" busy={unlink.isPending && unlink.variables === r.id} onClick={() => unlink.mutate(r.id)} aria-label={t('ag.unlinkRisk', { risk: r.riskNo })}>
                    {t('ag.unlink')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === 'edit' && <SystemDialog existing={x} onClose={() => setDialog('')} />}
      {dialog === 'tier' && <TierDialog s={x} onClose={() => setDialog('')} />}
      {dialog === 'risk' && <LinkRiskDialog s={x} onClose={() => setDialog('')} />}
    </>
  );
}

function TierDialog({ s, onClose }: { s: AiSystem; onClose: () => void }) {
  const { t } = useTranslation();
  const [tier, setTier] = useState<AiTier | ''>(s.tierOverride ?? '');
  const [reason, setReason] = useState(s.tierOverrideReason ?? '');
  const [shown, setShown] = useState(false);
  const err = tier && reason.trim().length < 10 ? t('ag.err.reason') : undefined;
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PATCH('/v1/ai-systems/{id}', {
          params: { path: { id: s.id } },
          headers: ifMatch(s.version),
          body: (tier ? { tierOverride: tier, tierOverrideReason: reason.trim() } : { tierOverride: null }) as never,
        }),
      ),
    invalidate: [aik.system(s.id), aik.systems],
    success: t('ag.tierSaved'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('ag.changeTier')}
      description={t('ag.tierIntro', { tier: t(`ag.tierOf.${s.riskTier}`) })}
      submitLabel={t('ag.save')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <SelectField
        label={t('ag.tier')}
        placeholder={t('ag.useComputed', { tier: t(`ag.tierOf.${s.riskTier}`) })}
        value={tier}
        onChange={(e) => setTier(e.target.value as AiTier | '')}
        options={(['high', 'medium', 'low'] as const).map((x) => ({ value: x, label: t(`ag.tierOf.${x}`) }))}
      />
      {tier && <TextAreaField label={t('ag.overrideReason')} required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={shown ? err : undefined} />}
    </FormDialog>
  );
}

function LinkRiskDialog({ s, onClose }: { s: AiSystem; onClose: () => void }) {
  const { t } = useTranslation();
  const [risk, setRisk] = useState<PickedRisk | null>(null);
  const [shown, setShown] = useState(false);
  const m = useApiMutation({
    fn: async () => data(await api.PUT('/v1/ai-systems/{id}/risks', { params: { path: { id: s.id } }, body: { riskId: risk!.id, linked: true } as never })),
    invalidate: [aik.system(s.id)],
    success: t('ag.linked'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('ag.linkRisk')}
      submitLabel={t('ag.link')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (risk) m.mutate(undefined);
      }}
    >
      <RiskSearch value={risk} onChange={setRisk} exclude={s.risks.map((r) => r.id)} error={shown && !risk ? t('ag.err.risk') : undefined} />
    </FormDialog>
  );
}

function ScoreSummary({ s }: { s: AiScores }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="stats">
        <Stat value={`${s.overall.toFixed(0)}`} label={t('ag.overall')} note={t('ag.outOf100')} />
        {FUNCTIONS.map((fn) => (
          <Stat
            key={fn}
            value={s.functions[fn] ? `${s.functions[fn]!.score.toFixed(0)}` : '—'}
            label={t(`ag.fn.${fn}`)}
            note={s.functions[fn]?.gaps.length ? t('ag.gapsN', { count: s.functions[fn]!.gaps.length }) : t('ag.noGaps')}
          />
        ))}
      </div>
      <h3 className="sub-head">{t('ag.iso')}</h3>
      <div className="table-wrap">
        <table className="t">
          <caption className="visually-hidden">{t('ag.iso')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('ag.objective')}</th>
              <th scope="col">{t('ag.score')}</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(s.iso42001)
              .sort(([a], [b]) => Number(a.slice(2)) - Number(b.slice(2)))
              .map(([k, v]) => (
                <tr key={k}>
                  <td>{t('ag.annexA', { ref: k })}</td>
                  <td>{v === null ? <span className="muted">{t('ag.notScored')}</span> : <ShareBar pct={v} label={`${v.toFixed(0)}`} />}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">{t('ag.isoNote')}</p>
    </>
  );
}

/** AIG-02: a NIST AI RMF assessment, scored as it is filled in, mapped to ISO/IEC 42001 objectives. */
export function AiAssessmentPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const me = useMe();
  const a = useAiAssessment(id);
  const sys = useAiSystem(a.data?.systemId ?? '');
  const names = usePeopleNames(a.data ? [a.data.assessorId, a.data.approverId ?? ''].filter(Boolean) : []);
  const [answers, setAnswers] = useState<AiAssessment['answers']>({});
  const [dirty, setDirty] = useState(false);
  const [deciding, setDeciding] = useState(false);
  useEffect(() => {
    if (a.data && !dirty) setAnswers(a.data.answers ?? {});
  }, [a.data, dirty]);
  const inv = [aik.assessment(id), ...(a.data ? [aik.system(a.data.systemId), aik.systems] : [])];
  const save = useApiMutation({
    fn: async () => data(await api.PUT('/v1/ai-assessments/{id}/answers', { params: { path: { id } }, headers: ifMatch(a.data!.rowVersion), body: { answers } as never })),
    invalidate: inv,
    success: t('ag.answersSaved'),
    onDone: () => setDirty(false),
  });
  const submit = useApiMutation({ fn: async () => data(await api.POST('/v1/ai-assessments/{id}/submit', { params: { path: { id } } })), invalidate: inv, success: t('ag.submitted') });
  const groups = useMemo(() => FUNCTIONS.map((fn) => ({ fn, items: (a.data?.items ?? []).filter((i) => i.fn === fn) })), [a.data]);
  if (a.isPending) return <Loading />;
  if (a.isError) return <ErrorState error={a.error} onRetry={() => void a.refetch()} />;
  const x = a.data;
  const editable = (x.status === 'draft' || x.status === 'returned') && p.can('AI_SYSTEM', 'ASSESS');
  const answered = x.items.filter((i) => answers[i.id]?.status).length;
  const complete = answered === x.items.length;
  const isAssessor = me.data?.user.id === x.assessorId;
  const canDecide = x.status === 'submitted' && p.can('AI_SYSTEM', 'APPROVE') && !isAssessor;
  return (
    <>
      <PageHeader
        back={sys.data ? <Link to={`/ai-governance/${sys.data.id}`}>{sys.data.name}</Link> : <Link to="/ai-governance">{t('ag.title')}</Link>}
        title={t('ag.assessmentTitle', { n: x.version, name: sys.data?.name ?? '' })}
        intro={
          <>
            {t(`ag.statusOf.${x.status}`)} · {t('ag.assessedBy', { who: names(x.assessorId) })} · {f.date(x.createdAt)}
          </>
        }
        actions={
          <>
            {canDecide && (
              <Button variant="primary" onClick={() => setDeciding(true)}>
                {t('ag.decide')}
              </Button>
            )}
            {editable && (
              <Button busy={save.isPending} disabled={!dirty} onClick={() => save.mutate(undefined)}>
                {t('ag.saveAnswers')}
              </Button>
            )}
            {editable && (
              <Button variant="primary" busy={submit.isPending} disabled={!complete || dirty} onClick={() => submit.mutate(undefined)}>
                {t('ag.submit')}
              </Button>
            )}
          </>
        }
      />
      {(save.formError || submit.formError) && <Banner tone="critical">{save.formError ?? submit.formError}</Banner>}
      {x.status === 'submitted' && isAssessor && p.can('AI_SYSTEM', 'APPROVE') && <Banner>{t('ag.assessorCannotApprove')}</Banner>}
      {x.status === 'submitted' && !p.can('AI_SYSTEM', 'APPROVE') && <Banner>{t('ag.awaiting')}</Banner>}
      {x.status === 'returned' && x.note && <Banner>{t('ag.returnedBanner', { note: x.note })}</Banner>}
      {x.status === 'approved' && <Banner>{t('ag.approvedBanner', { who: names(x.approverId ?? ''), when: f.date(x.approvedAt ?? x.createdAt) })}</Banner>}
      {editable && <p className="small muted">{t('ag.progress', { n: answered, total: x.items.length })}</p>}
      <Section title={t('ag.scores')}>
        <ScoreSummary s={x.live ?? x.scores!} />
      </Section>
      {groups.map((g) => (
        <Section key={g.fn} title={t(`ag.fn.${g.fn}`)}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {t(`ag.fnHint.${g.fn}`)}
          </p>
          <ol className="plain ag-items">
            {g.items.map((i) => {
              const ans = answers[i.id];
              return (
                <li key={i.id} className="ag-item">
                  {!editable ? (
                    <div className="ag-item__read">
                      <p className="ag-item__q">
                        <span className="num">{i.id}</span> {i.text}
                        <span className="t__sub">{t('ag.isoRef', { ref: i.iso })}</span>
                      </p>
                      <p className={`ag-answer ag-answer--${ans?.status ?? 'none'}`}>{ans?.status ? t(`ag.answer.${ans.status}`) : t('ag.unanswered')}</p>
                      {ans?.evidence && <p className="small">{t('ag.evidenceText', { evidence: ans.evidence })}</p>}
                    </div>
                  ) : (
                    <fieldset className="checks">
                      <legend>
                        <span className="num">{i.id}</span> {i.text}
                        <span className="t__sub">{t('ag.isoRef', { ref: i.iso })}</span>
                      </legend>
                      <div className="ag-item__choices">
                        {STATUSES.map((st) => (
                          <label key={st} className="radio">
                            <input
                              type="radio"
                              name={`ans-${i.id}`}
                              checked={ans?.status === st}
                              onChange={() => {
                                setAnswers({ ...answers, [i.id]: { ...ans, status: st } });
                                setDirty(true);
                              }}
                            />
                            <span>{t(`ag.answer.${st}`)}</span>
                          </label>
                        ))}
                      </div>
                      <TextField
                        label={t('ag.evidence')}
                        value={ans?.evidence ?? ''}
                        onChange={(e) => {
                          setAnswers({ ...answers, [i.id]: { status: ans?.status ?? 'not_implemented', ...ans, evidence: e.target.value } });
                          setDirty(true);
                        }}
                      />
                    </fieldset>
                  )}
                </li>
              );
            })}
          </ol>
        </Section>
      ))}
      {deciding && <DecideDialog id={x.id} invalidate={inv} onClose={() => setDeciding(false)} />}
    </>
  );
}

function DecideDialog({ id, invalidate, onClose }: { id: string; invalidate: readonly (readonly unknown[])[]; onClose: () => void }) {
  const { t } = useTranslation();
  const [decision, setDecision] = useState<'approve' | 'return'>('approve');
  const [note, setNote] = useState('');
  const [shown, setShown] = useState(false);
  const err = note.trim().length < 5 ? t('ag.err.note') : undefined;
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/ai-assessments/{id}/decision', { params: { path: { id } }, body: { decision, note: note.trim() } as never })),
    invalidate: invalidate as never,
    success: decision === 'approve' ? t('ag.approved') : t('ag.returned'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('ag.decide')}
      description={t('ag.decideIntro')}
      submitLabel={decision === 'approve' ? t('ag.approve') : t('ag.return')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <fieldset className="checks">
        <legend>{t('ag.outcome')}</legend>
        {(['approve', 'return'] as const).map((d) => (
          <label key={d} className="radio">
            <input type="radio" name="decision" checked={decision === d} onChange={() => setDecision(d)} />
            <span>{t(`ag.outcomeOf.${d}`)}</span>
          </label>
        ))}
      </fieldset>
      <TextAreaField label={t('ag.note')} required rows={3} value={note} onChange={(e) => setNote(e.target.value)} error={shown ? err : undefined} />
    </FormDialog>
  );
}
