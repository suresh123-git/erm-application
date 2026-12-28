import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import type { Question, QuestionnaireDefinition, Tier, VendorAssessment } from '../../api/models';
import { useMe } from '../../api/queries';
import { useQuestionnaire, useQuestionnaires, useVendor, useVendorAssessment, useVendorAssessments, vk } from '../../api/resilience-queries';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { TierChip, TIERS } from './Vendors';

const QUEUES = ['submitted', 'sent', 'draft', 'completed', 'overdue'] as const;

/** UTP-03: assessments across vendors, starting with those waiting for a reviewer. */
export function AssessmentsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [params, setParams] = useSearchParams();
  const queue = (params.get('q') as (typeof QUEUES)[number]) ?? 'submitted';
  const list = useVendorAssessments(queue === 'overdue' ? { overdue: 'true' } : { status: queue });
  return (
    <>
      <PageHeader title={t('vd.assessmentsTitle')} intro={t('vd.assessmentsIntro')} />
      <div className="pills" role="group" aria-label={t('vd.queue')}>
        {QUEUES.map((q) => (
          <button key={q} type="button" className="pill" aria-pressed={queue === q} onClick={() => setParams({ q }, { replace: true })}>
            {t(`vd.queues.${q}`)}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t(`vd.queueEmpty.${queue}`)} />
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t(`vd.queues.${queue}`)}</caption>
            <thead>
              <tr>
                <th scope="col">{t('vd.assessment')}</th>
                <th scope="col">{t('vd.inherent')}</th>
                <th scope="col" className="t__num">
                  {t('vd.score')}
                </th>
                <th scope="col">{t('vd.residual')}</th>
                <th scope="col">{t('vd.dueDate')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link to={`/vendors/assessments/${a.id}`} style={{ fontWeight: 600 }}>
                      {a.vendorName}
                    </Link>
                    <span className="t__sub">
                      <span className="num">{a.assessmentNo}</span> · {a.questionnaire} · {t(`vd.aStatus.${a.status}`)}
                    </span>
                  </td>
                  <td>
                    <TierChip tier={a.inherentRating} />
                  </td>
                  <td className="t__num">{a.score === null ? '—' : Math.round(a.score)}</td>
                  <td>{a.residualRating ? <TierChip tier={a.residualRating} /> : <span className="muted">—</span>}</td>
                  <td>
                    {f.date(a.dueDate)}
                    {['draft', 'sent'].includes(a.status) && a.dueDate < new Date().toISOString().slice(0, 10) && <span className="t__sub tag-late">{t('vd.overdue')}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Same rule as the API's: a strong score lowers the inherent tier by up to two levels; a weak one raises it by one. */
export function residualFor(inherent: Tier, score: number): Tier {
  const order: Tier[] = ['low', 'medium', 'high', 'critical'];
  const shift = score >= 85 ? -2 : score >= 70 ? -1 : score >= 50 ? 0 : 1;
  return order[Math.max(0, Math.min(3, order.indexOf(inherent) + shift))]!;
}

export function answerText(q: Question, a: unknown, t: TFunction): string {
  if (a === undefined || a === null || a === '') return t('vd.notAnswered');
  if (q.type === 'yes_no') return a === true ? t('field.yes') : t('vd.no');
  if (q.type === 'choice') return q.options?.find((o) => o.value === a)?.label ?? String(a);
  if (q.type === 'multi') return (a as string[]).map((v) => q.options?.find((o) => o.value === v)?.label ?? v).join('; ');
  return String(a);
}

const visible = (q: Question, answers: Record<string, unknown>) => !q.showIf || answers[q.showIf.question] === q.showIf.equals;

/** The vendor's answers, section by section, with the section scores the API worked out. */
export function AnswersView({ def, answers, sectionScores }: { def: QuestionnaireDefinition; answers: Record<string, unknown>; sectionScores?: Record<string, number | null> | null }) {
  const { t } = useTranslation();
  return (
    <div className="stack">
      {def.sections.map((s) => (
        <section key={s.id} className="panel" aria-labelledby={`sec-${s.id}`}>
          <h3
            id={`sec-${s.id}`}
            className="panel__title"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <span>{s.title}</span>
            {sectionScores && sectionScores[s.id] !== undefined && (
              <span className="num muted">
                {sectionScores[s.id] === null
                  ? t('vd.notScored')
                  : t('vd.scoreOf', {
                      score: Math.round(sectionScores[s.id]!),
                    })}
              </span>
            )}
          </h3>
          <dl className="answers">
            {s.questions
              .filter((q) => visible(q, answers))
              .map((q) => (
                <div key={q.id}>
                  <dt>{q.text}</dt>
                  <dd className={answers[q.id] === undefined ? 'muted' : undefined}>{answerText(q, answers[q.id], t)}</dd>
                </div>
              ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

function ReviewDialog({ a, onClose }: { a: VendorAssessment; onClose: () => void }) {
  const { t } = useTranslation();
  const computed = residualFor(a.inherentRating ?? 'low', Number(a.score ?? 0));
  const [v, setV] = useState({
    decision: 'complete' as 'complete' | 'return',
    note: '',
    residual: '',
  });
  const [findings, setFindings] = useState<
    {
      title: string;
      severity: 'low' | 'medium' | 'high' | 'critical';
      dueInDays: number;
    }[]
  >([]);
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/vendor-assessments/{id}/review', {
          params: { path: { id: a.id } },
          body: {
            decision: v.decision,
            note: v.note.trim(),
            residualOverride: v.decision === 'complete' && v.residual ? (v.residual as 'low') : undefined,
            findings: v.decision === 'complete' ? findings.map((x) => ({ ...x, title: x.title.trim() })) : [],
          },
        }),
      ),
    invalidate: [vk.assessment(a.id), vk.assessments, vk.vendor(a.vendorId), vk.vendors],
    success: v.decision === 'complete' ? t('vd.reviewDone') : t('vd.returned'),
    onDone: onClose,
  });
  const submit = () => {
    const p = v.note.trim().length < 5 ? t('vd.noteShort') : findings.some((x) => x.title.trim().length < 5) ? t('vd.findingShort') : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={t('vd.reviewTitle', { no: a.assessmentNo })}
      description={t('vd.reviewIntro')}
      submitLabel={v.decision === 'complete' ? t('vd.complete') : t('vd.returnToVendor')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <fieldset className="checks">
        <legend>{t('vd.decision')}</legend>
        {(['complete', 'return'] as const).map((d) => (
          <label key={d} className="check">
            <input type="radio" name="decision" checked={v.decision === d} onChange={() => setV({ ...v, decision: d })} />
            <span>{t(`vd.decide.${d}`)}</span>
          </label>
        ))}
      </fieldset>
      {v.decision === 'complete' && (
        <>
          <p>
            {t('vd.computedResidual', {
              inherent: t(`vd.tier.${a.inherentRating ?? 'low'}`),
              score: Math.round(Number(a.score ?? 0)),
              residual: t(`vd.tier.${computed}`),
            })}
          </p>
          <SelectField
            label={t('vd.residualOverride')}
            placeholder={t('vd.keepComputed')}
            options={TIERS.map((x) => ({ value: x, label: t(`vd.tier.${x}`) }))}
            value={v.residual}
            onChange={(e) => setV({ ...v, residual: e.target.value })}
            hint={t('vd.overrideInNote')}
          />
        </>
      )}
      <TextAreaField
        label={v.decision === 'complete' ? t('vd.reviewNote') : t('vd.returnNote')}
        required
        rows={3}
        maxLength={4000}
        value={v.note}
        onChange={(e) => setV({ ...v, note: e.target.value })}
        hint={v.decision === 'return' ? t('vd.returnNoteHint') : undefined}
      />
      {v.decision === 'complete' && (
        <fieldset className="checks">
          <legend>{t('vd.findings')}</legend>
          <p className="field__hint">{t('vd.findingsHint')}</p>
          {findings.map((x, i) => (
            <div key={i} className="form-row">
              <TextField label={t('vd.findingN', { n: i + 1 })} required value={x.title} onChange={(e) => setFindings(findings.map((y, j) => (j === i ? { ...y, title: e.target.value } : y)))} />
              <SelectField
                label={t('ev.severity')}
                required
                options={(['low', 'medium', 'high', 'critical'] as const).map((s) => ({ value: s, label: t(`ev.sev.${s}`) }))}
                value={x.severity}
                onChange={(e) => setFindings(findings.map((y, j) => (j === i ? { ...y, severity: e.target.value as 'low' } : y)))}
              />
              <TextField
                label={t('vd.fixWithin')}
                type="number"
                min={1}
                max={365}
                value={String(x.dueInDays)}
                onChange={(e) => setFindings(findings.map((y, j) => (j === i ? { ...y, dueInDays: Number(e.target.value) || 60 } : y)))}
              />
            </div>
          ))}
          <Button size="small" onClick={() => setFindings([...findings, { title: '', severity: 'medium', dueInDays: 60 }])}>
            {t('vd.addFinding')}
          </Button>
        </fieldset>
      )}
    </FormDialog>
  );
}

/** One assessment: send it, read the answers and scores, and review it (not the vendor's own owner). */
export function VendorAssessmentPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const a = useVendorAssessment(id);
  const vendor = useVendor(a.data?.vendorId ?? '');
  const names = usePeopleNames([a.data?.requestedBy, a.data?.reviewedBy]);
  const [reviewing, setReviewing] = useState(false);
  const send = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/vendor-assessments/{id}/send', {
          params: { path: { id } },
        }),
      ),
    invalidate: [vk.assessment(id), vk.assessments],
    success: t('vd.sent'),
  });
  if (a.isPending || (a.data && vendor.isPending)) return <Loading />;
  if (a.isError) return <ErrorState error={a.error} onRetry={() => void a.refetch()} />;
  if (vendor.isError) return <ErrorState error={vendor.error} />;
  const x = a.data;
  const v = vendor.data!;
  const canAssess = perms.canAt('VENDOR', 'ASSESS', v.orgUnitId);
  const isOwner = me.data?.user.id === v.ownerId;
  const reviewable = ['submitted', 'in_review'].includes(x.status);
  return (
    <>
      <PageHeader
        back={<Link to="/vendors/assessments">{t('vd.nav.assessments')}</Link>}
        title={t('vd.assessmentOf', { vendor: v.name })}
        intro={
          <>
            <span className="num">{x.assessmentNo}</span> ·{' '}
            {t('vd.questionnaireV', {
              code: x.questionnaireCode,
              v: x.questionnaireVersion,
            })}{' '}
            · {t(`vd.aStatus.${x.status}`)} · {t('vd.dueOn', { date: f.date(x.dueDate) })}
          </>
        }
        actions={
          canAssess && (
            <>
              {x.status === 'draft' && (
                <Button variant="primary" busy={send.isPending} onClick={() => send.mutate(undefined)}>
                  {t('vd.sendToVendor')}
                </Button>
              )}
              {reviewable && !isOwner && (
                <Button variant="primary" onClick={() => setReviewing(true)}>
                  {t('vd.review')}
                </Button>
              )}
            </>
          )
        }
      />
      {send.formError && (
        <Banner tone="critical" action={<Link to={`/vendors/${v.id}`}>{t('vd.goToVendor')}</Link>}>
          {send.formError}
        </Banner>
      )}
      {reviewable && isOwner && <Banner>{t('vd.ownerCannotReview')}</Banner>}
      {x.status === 'sent' && <Banner>{x.reviewerNote ? t('vd.withVendorReturned', { note: x.reviewerNote }) : t('vd.withVendor')}</Banner>}
      <div className="assess">
        <Facts
          items={[
            [t('vd.inherent'), <TierChip key="i" tier={x.inherentRating} />],
            [t('vd.score'), x.score === null ? t('vd.notYet') : t('vd.scoreOf', { score: Math.round(Number(x.score)) })],
            [
              t('vd.residual'),
              x.residualRating ? (
                <TierChip key="r" tier={x.residualRating} />
              ) : x.score !== null ? (
                t('vd.wouldBe', {
                  tier: t(`vd.tier.${residualFor(x.inherentRating ?? 'low', Number(x.score))}`),
                })
              ) : (
                '—'
              ),
            ],
            [t('vd.requestedBy'), names(x.requestedBy)],
            [t('vd.submitted'), x.submittedAt ? f.dateTime(x.submittedAt) : '—'],
            [t('vd.reviewedBy'), x.reviewedBy ? `${names(x.reviewedBy)} · ${f.date(x.reviewedAt!)}` : '—'],
          ]}
        />
        <div className="stack">
          {x.status === 'completed' && x.reviewerNote && (
            <Section title={t('vd.reviewNote')}>
              <p className="prose">{x.reviewerNote}</p>
            </Section>
          )}
          {x.issues.length > 0 && (
            <Section title={t('vd.raisedIssues')}>
              <ul className="plain rows">
                {x.issues.map((i) => (
                  <li key={i.id}>
                    <span>
                      <span className="num muted">{i.issueNo}</span> <Link to={`/events/issues/${i.id}`}>{i.title}</Link>
                    </span>
                    <span>{t(`ev.sev.${i.severity}`)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      </div>
      <Section title={t('vd.answers')}>
        {Object.keys(x.answers).length === 0 && x.status !== 'completed' ? (
          <p className="muted">{t('vd.noAnswersYet')}</p>
        ) : (
          <AnswersView def={x.definition} answers={x.answers} sectionScores={x.sectionScores} />
        )}
      </Section>
      {reviewing && <ReviewDialog a={x} onClose={() => setReviewing(false)} />}
    </>
  );
}

/** UTP-01: questionnaires by code, each with its versions. */
export function QuestionnairesPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const nav = useNavigate();
  const qns = useQuestionnaires();
  const [creating, setCreating] = useState(false);
  const [v, setV] = useState({ code: '', name: '' });
  const create = useApiMutation({
    fn: async () =>
      data<{ id: string }>(
        await api.POST('/v1/questionnaires', {
          body: {
            code: v.code.trim().toUpperCase(),
            name: v.name.trim(),
            definition: {
              sections: [
                {
                  id: 'general',
                  title: t('vd.firstSection'),
                  weight: 1,
                  questions: [
                    {
                      id: 'q1',
                      text: t('vd.firstQuestion'),
                      type: 'yes_no',
                      required: true,
                      weight: 1,
                      yesScore: 100,
                    },
                  ],
                },
              ],
            } as never,
          },
        }),
      ),
    invalidate: [vk.questionnaires],
    success: t('vd.qnCreated'),
    onDone: (r) => nav(`/vendors/questionnaires/${r.id}`),
  });
  const groups = new Map<string, NonNullable<typeof qns.data>>();
  for (const q of qns.data ?? []) groups.set(q.code, [...(groups.get(q.code) ?? []), q]);
  return (
    <>
      <PageHeader
        title={t('vd.qnTitle')}
        intro={t('vd.qnIntro')}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            {t('vd.newQn')}
          </Button>
        }
      />
      {qns.isPending ? (
        <Loading />
      ) : qns.isError ? (
        <ErrorState error={qns.error} onRetry={() => void qns.refetch()} />
      ) : (
        <div className="stack">
          {[...groups.entries()].map(([code, versions]) => {
            const latest = [...versions].sort((a, b) => b.version - a.version);
            return (
              <section key={code} className="panel" aria-labelledby={`qn-${code}`}>
                <h2 id={`qn-${code}`} className="panel__title">
                  {latest[0]!.name} <span className="num muted">{code}</span>
                </h2>
                <ul className="plain rows">
                  {latest.map((q) => (
                    <li key={q.id}>
                      <span>
                        <Link to={`/vendors/questionnaires/${q.id}`}>{t('vd.versionN', { v: q.version })}</Link>
                        <span className="t__sub">
                          {t(`vd.qnStatus.${q.status}`)}
                          {q.publishedAt && ` · ${t('vd.publishedOn', { date: f.date(q.publishedAt) })}`}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {creating && (
        <FormDialog
          open
          title={t('vd.newQn')}
          description={t('vd.newQnIntro')}
          submitLabel={t('vd.createQn')}
          busy={create.isPending}
          error={create.formError}
          onClose={() => setCreating(false)}
          onSubmit={() => /^[A-Z][A-Z0-9_]{1,39}$/.test(v.code.trim().toUpperCase()) && v.name.trim().length >= 3 && create.mutate(undefined)}
        >
          <TextField label={t('vd.qnName')} required value={v.name} maxLength={200} onChange={(e) => setV({ ...v, name: e.target.value })} />
          <TextField
            label={t('vd.qnCode')}
            required
            value={v.code}
            maxLength={40}
            onChange={(e) =>
              setV({
                ...v,
                code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
              })
            }
            hint={t('vd.qnCodeHint')}
          />
        </FormDialog>
      )}
    </>
  );
}

const TYPES: Question['type'][] = ['yes_no', 'choice', 'multi', 'text', 'number', 'date'];
const slug = (s: string, used: Set<string>, fallback: string) => {
  let base =
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^([0-9])/, 'q_$1')
      .slice(0, 30) || fallback;
  if (!/^[a-z]/.test(base)) base = `q_${base}`;
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
  return id;
};

/** What the builder checks before saving, matching the API's rules so problems show next to the question. */
export function definitionProblems(def: QuestionnaireDefinition, t: TFunction): string[] {
  const p: string[] = [];
  if (!def.sections.length) p.push(t('vd.needSection'));
  const seen = new Set<string>();
  def.sections.forEach((s, si) => {
    if (s.title.trim().length < 2) p.push(t('vd.sectionNeedsTitle', { n: si + 1 }));
    if (!s.questions.length) p.push(t('vd.sectionNeedsQuestion', { title: s.title || si + 1 }));
    for (const q of s.questions) {
      if (q.text.trim().length < 3) p.push(t('vd.questionNeedsText', { section: s.title || si + 1 }));
      if ((q.type === 'choice' || q.type === 'multi') && (q.options ?? []).length < 2) p.push(t('vd.choiceNeedsOptions', { q: q.text || q.id }));
      else if ((q.type === 'choice' || q.type === 'multi') && (q.options ?? []).some((o) => !o.label.trim())) p.push(t('vd.optionNeedsLabel', { q: q.text || q.id }));
      if (q.showIf && !seen.has(q.showIf.question)) p.push(t('vd.showIfEarlier', { q: q.text || q.id }));
      seen.add(q.id);
    }
  });
  return p;
}

/** "Only asked if the answer to ‘Do you use subcontractors?’ is Yes." */
function onlyIfText(def: QuestionnaireDefinition, q: Question, t: TFunction) {
  const parent = def.sections.flatMap((y) => y.questions).find((y) => y.id === q.showIf!.question);
  const eq = q.showIf!.equals;
  const answer = parent?.type === 'yes_no' ? (eq === true ? t('field.yes') : t('vd.no')) : (parent?.options?.find((o) => o.value === eq)?.label ?? String(eq));
  return t('vd.onlyIf', { q: parent?.text ?? q.showIf!.question, a: answer });
}

/** UTP-01: the questionnaire builder. Drafts change in place; published versions are frozen. */
export function QuestionnairePage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const nav = useNavigate();
  const perms = usePermissions();
  const qn = useQuestionnaire(id);
  const [name, setName] = useState('');
  const [def, setDef] = useState<QuestionnaireDefinition | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  useEffect(() => {
    if (qn.data) {
      setName(qn.data.name);
      setDef(structuredClone(qn.data.definition));
    }
  }, [qn.data?.id, qn.data?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/questionnaires/{id}', {
          params: { path: { id } },
          body: { name: name.trim(), definition: def as never },
        }),
      ),
    invalidate: [vk.questionnaire(id), vk.questionnaires],
    success: t('vd.qnSaved'),
  });
  const publish = useApiMutation({
    fn: async () => {
      await api
        .PUT('/v1/questionnaires/{id}', {
          params: { path: { id } },
          body: { name: name.trim(), definition: def as never },
        })
        .then((r) => data(r));
      return data(
        await api.POST('/v1/questionnaires/{id}/publish', {
          params: { path: { id } },
        }),
      );
    },
    invalidate: [vk.questionnaire(id), vk.questionnaires],
    success: t('vd.qnPublished'),
  });
  const newVersion = useApiMutation({
    fn: async () =>
      data<{ id: string }>(
        await api.POST('/v1/questionnaires', {
          body: {
            code: qn.data!.code,
            name: qn.data!.name,
            definition: qn.data!.definition as never,
          },
        }),
      ),
    invalidate: [vk.questionnaires],
    success: t('vd.qnNewVersion'),
    onDone: (r) => nav(`/vendors/questionnaires/${r.id}`),
  });
  if (qn.isPending || !def) return qn.isError ? <ErrorState error={qn.error} onRetry={() => void qn.refetch()} /> : <Loading />;
  const q = qn.data!;
  const editable = q.status === 'draft' && perms.can('VENDOR', 'ASSESS');
  const used = new Set(def.sections.flatMap((s) => s.questions.map((x) => x.id)));
  const earlier = (si: number, qi: number) => def.sections.flatMap((s, i) => s.questions.filter((_, j) => i < si || (i === si && j < qi))).filter((x) => x.type === 'yes_no' || x.type === 'choice');
  const upd = (fn: (d: QuestionnaireDefinition) => void) => {
    const d = structuredClone(def);
    fn(d);
    setDef(d);
  };
  const check = (then: () => void) => {
    const p = definitionProblems(def, t);
    setProblems(p);
    if (!p.length) then();
  };
  const err = save.formError || publish.formError || newVersion.formError;

  return (
    <>
      <PageHeader
        back={<Link to="/vendors/questionnaires">{t('vd.nav.questionnaires')}</Link>}
        title={q.name}
        intro={
          <>
            <span className="num">{q.code}</span> · {t('vd.versionN', { v: q.version })} · {t(`vd.qnStatus.${q.status}`)}
          </>
        }
        actions={
          editable ? (
            <>
              <Button busy={save.isPending} onClick={() => check(() => save.mutate(undefined))}>
                {t('vd.saveDraft')}
              </Button>
              <Button variant="primary" busy={publish.isPending} onClick={() => check(() => publish.mutate(undefined))}>
                {t('vd.publish')}
              </Button>
            </>
          ) : (
            perms.can('VENDOR', 'ASSESS') &&
            q.status !== 'draft' && (
              <Button busy={newVersion.isPending} onClick={() => newVersion.mutate(undefined)}>
                {t('vd.startNewVersion')}
              </Button>
            )
          )
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {problems.length > 0 && (
        <Banner tone="critical">
          {t('vd.fixBeforeSaving')}
          <ul style={{ margin: '6px 0 0' }}>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Banner>
      )}
      {!editable && <p className="muted">{q.status === 'draft' ? t('vd.qnReadOnlyRole') : t('vd.qnFrozen')}</p>}
      {editable && <TextField label={t('vd.qnName')} required value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />}
      <p className="field__hint">{t('vd.scoringRule')}</p>
      <div className="stack">
        {def.sections.map((s, si) => (
          <section key={s.id} className="panel builder" aria-labelledby={`bs-${s.id}`}>
            <h2 id={`bs-${s.id}`} className={editable ? 'visually-hidden' : 'panel__title'}>
              {s.title || t('vd.sectionN', { n: si + 1 })}
              {!editable && <span className="muted"> · {t('vd.weightN', { w: s.weight })}</span>}
            </h2>
            {editable && (
              <div className="form-row">
                <TextField label={t('vd.sectionTitle', { n: si + 1 })} required value={s.title} maxLength={200} onChange={(e) => upd((d) => void (d.sections[si]!.title = e.target.value))} />
                <TextField
                  label={t('vd.sectionWeight')}
                  type="number"
                  min={0}
                  max={10}
                  value={String(s.weight)}
                  onChange={(e) => upd((d) => void (d.sections[si]!.weight = Number(e.target.value)))}
                  hint={t('vd.weightHint')}
                />
              </div>
            )}
            <ol className="builder__questions">
              {s.questions.map((x, qi) => (
                <li key={x.id}>
                  {editable ? (
                    <QuestionEditor
                      q={x}
                      n={qi + 1}
                      earlier={earlier(si, qi)}
                      onChange={(nq) => upd((d) => void (d.sections[si]!.questions[qi] = nq))}
                      onRemove={s.questions.length > 1 ? () => upd((d) => void d.sections[si]!.questions.splice(qi, 1)) : undefined}
                      onMove={(dir) =>
                        upd((d) => {
                          const qs = d.sections[si]!.questions;
                          const j = qi + dir;
                          if (j < 0 || j >= qs.length) return;
                          [qs[qi], qs[j]] = [qs[j]!, qs[qi]!];
                        })
                      }
                    />
                  ) : (
                    <div>
                      <b>{x.text}</b>
                      <span className="t__sub">
                        {t(`vd.qType.${x.type}`)} · {x.required ? t('vd.required') : t('vd.optional')} · {t('vd.weightN', { w: x.weight })}
                        {x.showIf && ` · ${onlyIfText(def, x, t)}`}
                      </span>
                      {x.options && (
                        <ul className="t__sub">
                          {x.options.map((o) => (
                            <li key={o.value}>
                              {o.label} — {t('vd.pointsShort', { n: o.score })}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {editable && (
              <div className="form-actions">
                <Button
                  size="small"
                  onClick={() =>
                    upd(
                      (d) =>
                        void d.sections[si]!.questions.push({
                          id: slug(`q ${used.size + 1}`, used, 'q'),
                          text: '',
                          type: 'yes_no',
                          required: true,
                          weight: 1,
                          yesScore: 100,
                        }),
                    )
                  }
                >
                  {t('vd.addQuestion')}
                </Button>
                {def.sections.length > 1 && (
                  <Button size="small" variant="quiet" onClick={() => upd((d) => void d.sections.splice(si, 1))}>
                    {t('vd.removeSection')}
                  </Button>
                )}
              </div>
            )}
          </section>
        ))}
      </div>
      {editable && (
        <div className="form-actions" style={{ marginTop: 16 }}>
          <Button
            onClick={() =>
              upd((d) => {
                const ids = new Set(d.sections.map((s) => s.id));
                const sid = slug(`section ${d.sections.length + 1}`, ids, 'section');
                d.sections.push({
                  id: sid,
                  title: '',
                  weight: 1,
                  questions: [
                    {
                      id: slug(`q ${used.size + 1}`, used, 'q'),
                      text: '',
                      type: 'yes_no',
                      required: true,
                      weight: 1,
                      yesScore: 100,
                    },
                  ],
                });
              })
            }
          >
            {t('vd.addSection')}
          </Button>
        </div>
      )}
    </>
  );
}

function QuestionEditor({
  q,
  n,
  earlier,
  onChange,
  onRemove,
  onMove,
}: {
  q: Question;
  n: number;
  earlier: Question[];
  onChange: (q: Question) => void;
  onRemove?: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<Question>) => onChange({ ...q, ...patch });
  const choice = q.type === 'choice' || q.type === 'multi';
  const scored = q.type === 'yes_no' || choice;
  const parent = earlier.find((x) => x.id === q.showIf?.question);
  return (
    <fieldset className="builder__q">
      <legend>{t('vd.questionN', { n })}</legend>
      <TextAreaField label={t('vd.questionText')} required rows={2} maxLength={1000} value={q.text} onChange={(e) => set({ text: e.target.value })} />
      <div className="form-row">
        <SelectField
          label={t('vd.answerType')}
          required
          options={TYPES.map((x) => ({ value: x, label: t(`vd.qType.${x}`) }))}
          value={q.type}
          onChange={(e) => {
            const type = e.target.value as Question['type'];
            set({
              type,
              options:
                type === 'choice' || type === 'multi'
                  ? q.options?.length
                    ? q.options
                    : [
                        { value: 'a', label: '', score: 100 },
                        { value: 'b', label: '', score: 0 },
                      ]
                  : undefined,
            });
          }}
        />
        <TextField
          label={t('vd.questionWeight')}
          type="number"
          min={0}
          max={10}
          value={String(q.weight)}
          onChange={(e) => set({ weight: Number(e.target.value) })}
          hint={scored ? t('vd.weightZero') : t('vd.notScoredType')}
        />
      </div>
      <CheckboxField label={t('vd.mustAnswer')} checked={q.required} onChange={(e) => set({ required: e.target.checked })} />
      {q.type === 'yes_no' && (
        <SelectField
          label={t('vd.goodAnswer')}
          options={[
            { value: '100', label: t('vd.yesIsGood') },
            { value: '0', label: t('vd.noIsGood') },
          ]}
          value={q.yesScore >= 50 ? '100' : '0'}
          onChange={(e) => set({ yesScore: Number(e.target.value) })}
        />
      )}
      {choice && (
        <div className="builder__options">
          <p className="field__label">{t('vd.options')}</p>
          {(q.options ?? []).map((o, i) => (
            <div key={i} className="form-row">
              <TextField
                label={t('vd.optionN', { n: i + 1 })}
                required
                value={o.label}
                maxLength={300}
                onChange={(e) =>
                  set({
                    options: q.options!.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)),
                  })
                }
              />
              <TextField
                label={t('vd.optionScore')}
                type="number"
                min={0}
                max={100}
                value={String(o.score)}
                onChange={(e) =>
                  set({
                    options: q.options!.map((y, j) =>
                      j === i
                        ? {
                            ...y,
                            score: Math.max(0, Math.min(100, Number(e.target.value))),
                          }
                        : y,
                    ),
                  })
                }
                hint={t('vd.optionScoreHint')}
              />
              {q.options!.length > 2 && (
                <Button size="small" variant="quiet" aria-label={t('vd.removeOptionN', { n: i + 1 })} onClick={() => set({ options: q.options!.filter((_, j) => j !== i) })}>
                  {t('vd.remove')}
                </Button>
              )}
            </div>
          ))}
          <Button
            size="small"
            onClick={() =>
              set({
                options: [
                  ...(q.options ?? []),
                  {
                    value: `opt_${(q.options?.length ?? 0) + 1}_${Date.now().toString(36).slice(-3)}`,
                    label: '',
                    score: 0,
                  },
                ],
              })
            }
          >
            {t('vd.addOption')}
          </Button>
        </div>
      )}
      <TextAreaField label={t('vd.guidance')} rows={2} maxLength={2000} value={q.guidance ?? ''} onChange={(e) => set({ guidance: e.target.value || undefined })} hint={t('vd.guidanceHint')} />
      {earlier.length > 0 && (
        <div className="form-row">
          <SelectField
            label={t('vd.askOnlyIf')}
            placeholder={t('vd.always')}
            options={earlier.map((x) => ({
              value: x.id,
              label: x.text || x.id,
            }))}
            value={q.showIf?.question ?? ''}
            onChange={(e) =>
              set({
                showIf: e.target.value ? { question: e.target.value, equals: true } : undefined,
              })
            }
          />
          {parent && (
            <SelectField
              label={t('vd.answerIs')}
              options={
                parent.type === 'yes_no'
                  ? [
                      { value: 'true', label: t('field.yes') },
                      { value: 'false', label: t('vd.no') },
                    ]
                  : (parent.options ?? []).map((o) => ({
                      value: o.value,
                      label: o.label || o.value,
                    }))
              }
              value={String(q.showIf!.equals)}
              onChange={(e) =>
                set({
                  showIf: {
                    question: parent.id,
                    equals: parent.type === 'yes_no' ? e.target.value === 'true' : e.target.value,
                  },
                })
              }
            />
          )}
        </div>
      )}
      <div className="form-actions">
        <Button size="small" variant="quiet" aria-label={t('vd.moveUpN', { n })} onClick={() => onMove(-1)}>
          {t('vd.moveUp')}
        </Button>
        <Button size="small" variant="quiet" aria-label={t('vd.moveDownN', { n })} onClick={() => onMove(1)}>
          {t('vd.moveDown')}
        </Button>
        {onRemove && (
          <Button size="small" variant="quiet" aria-label={t('vd.removeQuestionN', { n })} onClick={onRemove}>
            {t('vd.remove')}
          </Button>
        )}
      </div>
    </fieldset>
  );
}
