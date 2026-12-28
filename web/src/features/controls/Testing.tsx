import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { useOrgTree } from '../../api/admin-queries';
import { ck, currentQuarter, PERIOD_RE, useTest, useTests } from '../../api/control-queries';
import type { ControlTest } from '../../api/models';
import { useMe } from '../../api/queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';
import { EvidencePanel } from '../evidence/EvidencePanel';
import { Eff } from './Controls';

function PlanMany({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const units = useOrgTree();
  const [v, setV] = useState({ period: currentQuarter(), scopeOrgId: '', includeChildren: true, keyOnly: true, dueDate: '' });
  const [tester, setTester] = useState<Person | null>(null);
  const m = useApiMutation({
    fn: async () => data<{ planned: number; skippedOwnControls: number }>(await api.POST('/v1/control-test-plans', { body: { ...v, testerId: tester!.id } })),
    invalidate: [ck.tests],
    success: (r) => (r.skippedOwnControls ? t('ctl.plannedSkipped', { count: r.planned, skipped: r.skippedOwnControls }) : t('ctl.plannedN', { count: r.planned })),
    onDone: onClose,
  });
  const ok = PERIOD_RE.test(v.period) && v.scopeOrgId && tester && v.dueDate;
  return (
    <FormDialog open title={t('ctl.planPeriod')} description={t('ctl.planPeriodIntro')} submitLabel={t('ctl.planTests')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => ok && m.mutate(undefined)}>
      <TextField label={t('ctl.period')} required value={v.period} onChange={(e) => setV({ ...v, period: e.target.value })} hint={t('ctl.periodHint')} error={PERIOD_RE.test(v.period) ? undefined : t('ctl.periodBad')} />
      <SelectField label={t('risk.scope')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.scopeOrgId} onChange={(e) => setV({ ...v, scopeOrgId: e.target.value })} />
      <CheckboxField label={t('risk.includeChildren')} checked={v.includeChildren} onChange={(e) => setV({ ...v, includeChildren: e.target.checked })} />
      <CheckboxField label={t('ctl.keyOnly')} checked={v.keyOnly} onChange={(e) => setV({ ...v, keyOnly: e.target.checked })} />
      <PersonPicker label={t('ctl.tester')} required value={tester} onChange={setTester} hint={t('ctl.testerManyHint')} />
      <TextField label={t('risk.dueDate')} type="date" required value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
    </FormDialog>
  );
}

const STATUSES = ['planned', 'in_progress', 'in_review', 'signed_off'] as const;

/** Control tests: what each tester has to do and what waits for review (UCT-02). */
export function TestsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const [status, setStatus] = useState('');
  const [period, setPeriod] = useState('');
  const list = useTests({ status: status || undefined, period: PERIOD_RE.test(period) ? period : undefined });
  const names = usePeopleNames(list.data?.map((x) => x.testerId) ?? []);
  const [planning, setPlanning] = useState(false);
  const rows = list.data ?? [];
  const myOpen = rows.filter((x) => x.testerId === me.data?.user.id && (x.status === 'planned' || x.status === 'in_progress')).length;
  const toReview = rows.filter((x) => x.status === 'in_review' && x.testerId !== me.data?.user.id).length;

  return (
    <>
      <PageHeader
        title={t('ctl.testing')}
        intro={list.data ? t('ctl.testingIntro', { mine: myOpen, review: toReview }) : undefined}
        actions={
          <Can object="CONTROL_TEST" activity="PLAN">
            <Button variant="primary" onClick={() => setPlanning(true)}>
              {t('ctl.planPeriod')}
            </Button>
          </Can>
        }
      />
      <div className="panel filters">
        <div className="filters__row">
          <SelectField filter label={t('work.state')} placeholder={t('risk.any')} options={STATUSES.map((s) => ({ value: s, label: t(`ctl.testStatus.${s}`) }))} value={status} onChange={(e) => setStatus(e.target.value)} />
          <TextField filter label={t('ctl.period')} placeholder={currentQuarter()} value={period} onChange={(e) => setPeriod(e.target.value.toUpperCase())} />
        </div>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : rows.length === 0 ? (
          <Empty title={t('ctl.noTestsAll')} body={t('ctl.noTestsAllBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('ctl.testing')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '40%' }}>{t('ctl.control')}</th>
                  <th scope="col">{t('ctl.period')}</th>
                  <th scope="col">{t('ctl.tester')}</th>
                  <th scope="col">{t('work.state')}</th>
                  <th scope="col">{t('risk.dueDate')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => {
                  const late = x.dueDate && x.status !== 'signed_off' && f.daysFromToday(x.dueDate) < 0;
                  return (
                    <tr key={x.id}>
                      <td>
                        <Link to={`/controls/tests/${x.id}`} style={{ fontWeight: 600 }}>
                          {x.controlTitle}
                        </Link>
                        <span className="t__sub num">
                          {x.testNo} · {x.controlNo}
                        </span>
                      </td>
                      <td className="num">{x.period}</td>
                      <td>{x.testerId === me.data?.user.id ? t('risk.you') : names(x.testerId)}</td>
                      <td>{x.status === 'signed_off' ? <Eff value={x.result} /> : t(`ctl.testStatus.${x.status}`)}</td>
                      <td className="num" style={late ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                        {x.dueDate ? (late ? t('risk.overdueSince', { date: f.shortDate(x.dueDate) }) : f.shortDate(x.dueDate)) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {planning && <PlanMany onClose={() => setPlanning(false)} />}
    </>
  );
}

type Sample = { reference: string; result: 'pass' | 'exception'; notes: string };
type Step = { description: string; result: '' | 'pass' | 'fail' | 'not_applicable'; notes: string };

/**
 * A test (UCT-02): the tester records the method, population, each sample and any exception, the steps and a
 * conclusion; submits when every sample is in. Someone else signs off or returns it with a comment.
 * The result is the API's: any exception makes the control ineffective.
 */
export function TestPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const perms = usePermissions();
  const test = useTest(id);
  const names = usePeopleNames([test.data?.testerId, test.data?.reviewerId, test.data?.controlOwnerId]);
  const [method, setMethod] = useState<string>('inspection');
  const [population, setPopulation] = useState('');
  const [sampleSize, setSampleSize] = useState('');
  const [samples, setSamples] = useState<Sample[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [conclusion, setConclusion] = useState('');
  const [loaded, setLoaded] = useState<number | null>(null);
  const [review, setReview] = useState<'sign_off' | 'return' | null>(null);
  const [comment, setComment] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const x = test.data;
    if (!x || loaded === x.version) return;
    setMethod(x.method);
    setPopulation(x.populationSize?.toString() ?? '');
    setSampleSize(String(x.sampleSize));
    const s = (x.samples ?? []).map((s) => ({ reference: s.reference, result: s.result, notes: s.notes ?? '' }));
    setSamples(s.length ? s : Array.from({ length: Math.min(x.sampleSize, 25) }, () => ({ reference: '', result: 'pass' as const, notes: '' })));
    setSteps((x.steps ?? []).map((s) => ({ description: s.description, result: s.result ?? '', notes: s.notes ?? '' })));
    setConclusion(x.conclusion ?? '');
    setLoaded(x.version);
  }, [test.data, loaded]);

  const body = () => ({
    method: method as 'inspection',
    populationSize: population === '' ? undefined : Number(population),
    sampleSize: Number(sampleSize),
    samples: samples.filter((s) => s.reference.trim()).map((s) => ({ reference: s.reference.trim(), result: s.result, notes: s.notes.trim() || undefined })),
    steps: steps.filter((s) => s.description.trim()).map((s) => ({ description: s.description.trim(), result: s.result || undefined, notes: s.notes.trim() || undefined })),
    conclusion: conclusion.trim() || undefined,
  });
  const save = useApiMutation({
    fn: async () => data<ControlTest>(await api.PATCH('/v1/control-tests/{id}', { params: { path: { id } }, body: body() })),
    invalidate: [ck.test(id), ck.tests],
    success: t('ctl.workSaved'),
  });
  const submit = useApiMutation({
    fn: async () => {
      data(await api.PATCH('/v1/control-tests/{id}', { params: { path: { id } }, body: body() }));
      return data<ControlTest>(await api.POST('/v1/control-tests/{id}/submit', { params: { path: { id } } }));
    },
    invalidate: [ck.test(id), ck.tests],
    success: (r) => (r.result === 'ineffective' ? t('ctl.submittedFail') : t('ctl.submittedPass')),
  });
  const decide = useApiMutation({
    fn: async () => data<{ issue: { id: string } | null }>(await api.POST('/v1/control-tests/{id}/review', { params: { path: { id } }, body: { decision: review!, comment: comment.trim() || undefined } })),
    invalidate: [ck.test(id), ck.tests, ck.controls],
    success: (r) => (review === 'return' ? t('ctl.returned') : r.issue ? t('ctl.signedOffIssue') : t('ctl.signedOff')),
    onDone: () => setReview(null),
  });

  if (test.isPending) return <Loading />;
  if (test.isError) return <ErrorState error={test.error} onRetry={() => void test.refetch()} />;
  const x = test.data;
  const isTester = x.testerId === me.data?.user.id;
  const editable = isTester && (x.status === 'planned' || x.status === 'in_progress');
  const canReview = x.status === 'in_review' && !isTester && perms.canAt('CONTROL_TEST', 'REVIEW', x.orgUnitId ?? null);
  const recorded = samples.filter((s) => s.reference.trim()).length;
  const needed = Number(sampleSize) || 0;
  const exceptions = samples.filter((s) => s.reference.trim() && s.result === 'exception').length;
  const setSample = (i: number, p: Partial<Sample>) => setSamples(samples.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const setStep = (i: number, p: Partial<Step>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const trySubmit = () => {
    const p = recorded < needed ? t('ctl.needSamples', { count: needed - recorded }) : !conclusion.trim() ? t('ctl.needConclusion') : '';
    setProblem(p);
    if (!p) submit.mutate(undefined);
  };
  const err = problem || save.formError || submit.formError;

  return (
    <>
      <PageHeader
        back={<Link to="/controls/tests">{t('ctl.testing')}</Link>}
        title={t('ctl.testTitle', { period: x.period })}
        intro={
          <>
            <Link to={`/controls/${x.controlId}`}>
              <span className="num">{x.controlNo}</span> {x.controlTitle}
            </Link>{' '}
            · <span className="num">{x.testNo}</span> · {t('ctl.testedBy', { name: isTester ? t('risk.you').toLowerCase() : names(x.testerId) })}
          </>
        }
        actions={
          canReview && (
            <>
              <Button onClick={() => setReview('return')}>{t('ctl.return')}</Button>
              <Button variant="primary" onClick={() => setReview('sign_off')}>
                {t('ctl.signOff')}
              </Button>
            </>
          )
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {x.status === 'in_review' && isTester && <Banner>{t('ctl.waitingReview')}</Banner>}
      {x.status === 'signed_off' && (
        <Banner tone={x.result === 'ineffective' ? 'critical' : undefined}>
          {t('ctl.signedOffBy', { name: names(x.reviewerId), date: f.date(x.signedOffAt!) })} {x.result === 'ineffective' ? t('ctl.failedNote', { count: x.exceptions }) : ''}
        </Banner>
      )}

      <div className="assess">
        <div className="stack">
          <Section title={t('ctl.approach')}>
            <div className="form-row">
              <SelectField label={t('ctl.method')} required disabled={!editable} options={['inspection', 'reperformance', 'observation', 'inquiry'].map((m) => ({ value: m, label: t(`ctl.methods.${m}`) }))} value={method} onChange={(e) => setMethod(e.target.value)} />
              <TextField label={t('ctl.population')} hint={t('ctl.populationHint')} disabled={!editable} inputMode="numeric" value={population} onChange={(e) => setPopulation(e.target.value.replace(/\D/g, ''))} />
              <TextField label={t('ctl.sampleSize')} required hint={t('ctl.sampleSizeHint')} disabled={!editable} inputMode="numeric" value={sampleSize} onChange={(e) => setSampleSize(e.target.value.replace(/\D/g, ''))} />
            </div>
          </Section>

          <Section title={t('ctl.samples')} actions={<span className="num muted">{t('ctl.samplesProgress', { done: recorded, total: needed, exceptions })}</span>}>
            <div className="table-wrap">
              <table className="t samples">
                <caption className="visually-hidden">{t('ctl.samples')}</caption>
                <thead>
                  <tr>
                    <th scope="col" style={{ width: 40 }}>#</th>
                    <th scope="col">{t('ctl.reference')}</th>
                    <th scope="col" style={{ width: 160 }}>{t('ctl.outcome')}</th>
                    <th scope="col">{t('ctl.notes')}</th>
                    {editable && <th scope="col" style={{ width: 40 }}><span className="visually-hidden">{t('risk.remove')}</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {samples.map((s, i) => (
                    <tr key={i} className={s.result === 'exception' ? 'is-exception' : undefined}>
                      <td className="num muted">{i + 1}</td>
                      <td>
                        <input className="cell-input" aria-label={t('ctl.referenceN', { n: i + 1 })} disabled={!editable} maxLength={200} value={s.reference} onChange={(e) => setSample(i, { reference: e.target.value })} placeholder={t('ctl.referenceHint')} />
                      </td>
                      <td>
                        <select className="cell-input" aria-label={t('ctl.outcomeN', { n: i + 1 })} disabled={!editable} value={s.result} onChange={(e) => setSample(i, { result: e.target.value as Sample['result'] })}>
                          <option value="pass">{t('ctl.pass')}</option>
                          <option value="exception">{t('ctl.exception')}</option>
                        </select>
                      </td>
                      <td>
                        <input className="cell-input" aria-label={t('ctl.notesN', { n: i + 1 })} disabled={!editable} maxLength={2000} value={s.notes} onChange={(e) => setSample(i, { notes: e.target.value })} placeholder={s.result === 'exception' ? t('ctl.exceptionHint') : ''} />
                      </td>
                      {editable && (
                        <td>
                          <button type="button" className="pill-x" aria-label={t('ctl.removeSample', { n: i + 1 })} onClick={() => setSamples(samples.filter((_, j) => j !== i))}>
                            ×
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {editable && samples.length < 1000 && (
              <Button size="small" onClick={() => setSamples([...samples, { reference: '', result: 'pass', notes: '' }])}>
                {t('ctl.addSample')}
              </Button>
            )}
          </Section>

          <Section title={t('ctl.steps')}>
            {steps.length === 0 && !editable && <p className="muted">{t('risk.noneYet')}</p>}
            {steps.map((s, i) => (
              <div key={i} className="lines__row">
                <TextField label={t('ctl.stepN', { n: i + 1 })} disabled={!editable} maxLength={2000} value={s.description} onChange={(e) => setStep(i, { description: e.target.value })} />
                <SelectField label={t('ctl.stepResult', { n: i + 1 })} disabled={!editable} placeholder="—" options={['pass', 'fail', 'not_applicable'].map((r) => ({ value: r, label: t(`ctl.stepResults.${r}`) }))} value={s.result} onChange={(e) => setStep(i, { result: e.target.value as Step['result'] })} />
                {editable && (
                  <Button size="small" variant="quiet" aria-label={t('ctl.removeStep', { n: i + 1 })} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>
                    {t('risk.remove')}
                  </Button>
                )}
              </div>
            ))}
            {editable && (
              <Button size="small" onClick={() => setSteps([...steps, { description: '', result: '', notes: '' }])}>
                {t('ctl.addStep')}
              </Button>
            )}
          </Section>

          <Section title={t('ctl.evidence')}>
            <EvidencePanel objectType="CONTROL_TEST" objectId={x.id} canUpload={isTester && x.status !== 'signed_off'} />
          </Section>
        </div>

        <aside className="assess__side panel" aria-labelledby="concl-h">
          <h2 id="concl-h" className="panel__title">
            {t('ctl.conclusion')}
          </h2>
          <Facts
            items={[
              [t('work.state'), t(`ctl.testStatus.${x.status}`)],
              [t('ctl.exceptions'), String(editable ? exceptions : x.exceptions)],
              [t('ctl.result'), x.result ? <Eff key="r" value={x.result} /> : editable && recorded > 0 ? (exceptions ? t('ctl.willFail') : t('ctl.willPass')) : '—'],
              [t('risk.dueDate'), x.dueDate ? f.date(x.dueDate) : '—'],
            ]}
          />
          <TextAreaField label={t('ctl.conclusion')} required={editable} rows={5} maxLength={8000} disabled={!editable} value={conclusion} onChange={(e) => setConclusion(e.target.value)} hint={editable ? t('ctl.conclusionHint') : undefined} />
          {editable && (
            <div className="stack" style={{ gap: 8 }}>
              <Button variant="primary" busy={submit.isPending} onClick={trySubmit}>
                {t('ctl.submitTest')}
              </Button>
              <Button busy={save.isPending} onClick={() => save.mutate(undefined)}>
                {t('risk.saveProgress')}
              </Button>
              <p className="field__hint">{t('ctl.submitHint')}</p>
            </div>
          )}
        </aside>
      </div>

      <FormDialog
        open={!!review}
        title={review === 'return' ? t('ctl.returnTitle') : t('ctl.signOffTitle')}
        description={review === 'sign_off' ? (x.result === 'ineffective' ? t('ctl.signOffFailIntro', { count: x.exceptions }) : t('ctl.signOffPassIntro')) : t('ctl.returnIntro')}
        submitLabel={review === 'return' ? t('ctl.return') : t('ctl.signOff')}
        busy={decide.isPending}
        error={decide.formError}
        onClose={() => setReview(null)}
        onSubmit={() => (review === 'sign_off' || comment.trim()) && decide.mutate(undefined)}
      >
        <TextAreaField label={t('risk.comment')} required={review === 'return'} rows={3} maxLength={4000} value={comment} onChange={(e) => setComment(e.target.value)} />
      </FormDialog>
    </>
  );
}
