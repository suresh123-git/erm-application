import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { aik, useAiCall, useAiCalls, useAiEvaluations, useAiMonitoring, useAiSettings } from '../../api/ai-queries';
import { api, data } from '../../api/client';
import type { AiSettings, AiTask } from '../../api/models';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextField } from '../../ui/Field';
import { Banner, Meter, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';

export const AI_TASKS: AiTask[] = ['risk_category', 'duplicate_risks', 'control_requirements', 'evidence_extraction', 'narrative', 'reg_summary', 'reg_impact', 'signal_tags'];
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);

/** AIA-05, AIA-06: the workspace's AI switch, budget and tasks, and how the model is doing. */
export function AiSettingsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const s = useAiSettings();
  const canConfigure = p.canAt('AI', 'CONFIGURE', null);
  const canLogs = p.can('AI', 'LOGS');
  const [editing, setEditing] = useState(false);
  const [confirmOn, setConfirmOn] = useState(false);
  const save = useApiMutation({
    fn: async (body: Partial<Pick<AiSettings, 'enabled' | 'monthlyTokenLimit' | 'disabledTasks'>>) => data<AiSettings>(await api.PUT('/v1/ai/settings', { body: body as never })),
    invalidate: [aik.settings, ['ai-systems']],
    success: t('aiadm.saved'),
    onDone: () => {
      setEditing(false);
      setConfirmOn(false);
    },
  });
  if (s.isPending) return <Loading />;
  if (s.isError) return <ErrorState error={s.error} onRetry={() => void s.refetch()} />;
  const x = s.data;
  const noModel = !x.platform.provider;
  return (
    <>
      <PageHeader
        title={t('aiadm.title')}
        intro={t('aiadm.intro')}
        actions={
          canConfigure &&
          !noModel && (
            <>
              {x.enabled ? (
                <Button busy={save.isPending && save.variables?.enabled === false} onClick={() => save.mutate({ enabled: false })}>
                  {t('aiadm.turnOff')}
                </Button>
              ) : (
                <Button variant="primary" onClick={() => setConfirmOn(true)}>
                  {t('aiadm.turnOn')}
                </Button>
              )}
              <Button onClick={() => setEditing(true)}>{t('aiadm.change')}</Button>
            </>
          )
        }
      />
      {noModel ? <Banner>{t('aiadm.noModel')}</Banner> : !x.enabled && <Banner>{t('aiadm.offBanner')}</Banner>}
      {save.formError && <Banner tone="critical">{save.formError}</Banner>}
      <Facts
        items={[
          [t('aiadm.state'), x.enabled ? t('aiadm.on') : t('aiadm.off')],
          [t('aiadm.provider'), noModel ? t('aiadm.none') : t(`aiadm.providerOf.${x.platform.provider}`, { defaultValue: x.platform.provider })],
          [t('aiadm.region'), t('aiadm.regionText', { region: x.platform.region, allowed: x.platform.allowedRegions.join(', ') })],
          [t('aiadm.models'), x.platform.models ? `${x.platform.models.standard} · ${x.platform.models.fast}` : '—'],
        ]}
      />
      <Section title={t('aiadm.budget')}>
        <Meter
          value={x.tokensUsedThisMonth}
          limit={x.monthlyTokenLimit}
          max={Math.max(1, x.monthlyTokenLimit)}
          label={t('aiadm.budgetLabel', { used: f.number(x.tokensUsedThisMonth), limit: f.number(x.monthlyTokenLimit) })}
        />
        <p style={{ margin: 'var(--space-2) 0 0' }}>
          <b>{t('aiadm.budgetLabel', { used: f.number(x.tokensUsedThisMonth), limit: f.number(x.monthlyTokenLimit) })}</b>
        </p>
        <p className="small muted">{t('aiadm.budgetHint')}</p>
      </Section>
      <Section title={t('aiadm.tasks')}>
        <ul className="plain rows">
          {AI_TASKS.map((k) => (
            <li key={k}>
              <span>
                {t(`ai.kind.${k}`)}
                <span className="t__sub">{t(`aiadm.taskHint.${k}`)}</span>
              </span>
              <span>{x.disabledTasks.includes(k) ? t('aiadm.taskOff') : t('aiadm.taskOn')}</span>
            </li>
          ))}
        </ul>
      </Section>
      {canLogs && <Monitoring canConfigure={canConfigure} />}
      {editing && <SettingsDialog s={x} busy={save.isPending} error={save.formError} onClose={() => setEditing(false)} onSave={(b) => save.mutate(b)} />}
      <FormDialog
        open={confirmOn}
        title={t('aiadm.turnOnTitle')}
        description={t('aiadm.turnOnIntro', { region: x.platform.region })}
        submitLabel={t('aiadm.turnOn')}
        busy={save.isPending}
        error={save.formError}
        onClose={() => setConfirmOn(false)}
        onSubmit={() => save.mutate({ enabled: true })}
      >
        <ul className="prose small">
          <li>{t('aiadm.promise.redact')}</li>
          <li>{t('aiadm.promise.region')}</li>
          <li>{t('aiadm.promise.person')}</li>
          <li>{t('aiadm.promise.log')}</li>
        </ul>
      </FormDialog>
    </>
  );
}

function SettingsDialog({ s, busy, error, onClose, onSave }: { s: AiSettings; busy: boolean; error?: string; onClose: () => void; onSave: (b: Partial<AiSettings>) => void }) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(String(s.monthlyTokenLimit));
  const [off, setOff] = useState<AiTask[]>(s.disabledTasks);
  const [shown, setShown] = useState(false);
  const n = Number(limit.replace(/,/g, ''));
  const err = !Number.isInteger(n) || n < 0 || n > 1_000_000_000 ? t('aiadm.err.limit') : undefined;
  return (
    <FormDialog
      open
      title={t('aiadm.changeTitle')}
      submitLabel={t('aiadm.save')}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) onSave({ monthlyTokenLimit: n, disabledTasks: off });
      }}
    >
      <TextField label={t('aiadm.limit')} required inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} error={shown ? err : undefined} hint={t('aiadm.limitHint')} />
      <fieldset className="checks">
        <legend>{t('aiadm.tasksOn')}</legend>
        {AI_TASKS.map((k) => (
          <CheckboxField key={k} label={t(`ai.kind.${k}`)} checked={!off.includes(k)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== k) : [...off, k])} />
        ))}
      </fieldset>
    </FormDialog>
  );
}

function Monitoring({ canConfigure }: { canConfigure: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const m = useAiMonitoring();
  const evals = useAiEvaluations();
  const names = usePeopleNames((evals.data ?? []).map((e) => e.createdBy));
  const run = useApiMutation({ fn: async () => data(await api.POST('/v1/ai/evaluations')), invalidate: [aik.evaluations, aik.monitoring], success: t('aiadm.evalDone') });
  if (m.isPending) return <Loading lines={3} />;
  if (m.isError) return <ErrorState error={m.error} onRetry={() => void m.refetch()} />;
  const c = m.data.calls;
  return (
    <>
      <Section
        title={t('aiadm.howItsDoing')}
        actions={
          <Link className="btn btn--small" to="/admin/ai/calls">
            {t('aiadm.openLog')}
          </Link>
        }
      >
        {m.data.alerts.length > 0 ? (
          m.data.alerts.map((a, i) => (
            <Banner key={i} tone="critical">
              {a.message}
            </Banner>
          ))
        ) : (
          <p className="small muted">{t('aiadm.noAlerts')}</p>
        )}
        <div className="stats">
          <Stat value={f.number(c.calls7d)} label={t('aiadm.calls7d')} />
          <Stat value={f.number(c.invalid7d)} label={t('aiadm.invalid7d')} tone={c.invalid7d ? 'high' : undefined} note={t('aiadm.invalidNote')} />
          <Stat value={f.number(c.errors7d)} label={t('aiadm.errors7d')} tone={c.errors7d ? 'high' : undefined} />
          <Stat value={t('aiadm.ms', { n: f.number(c.p95Latency7d) })} label={t('aiadm.latency')} note={t('aiadm.latencyNote', { prior: f.number(c.p95LatencyPrior) })} />
        </div>
        <h3 className="sub-head">{t('aiadm.acceptance')}</h3>
        {m.data.acceptance.length === 0 ? (
          <p className="muted">{t('aiadm.noDecisions')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('aiadm.acceptance')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('aiadm.kind')}</th>
                  <th scope="col" className="num">
                    {t('aiadm.recent')}
                  </th>
                  <th scope="col" className="num">
                    {t('aiadm.baseline')}
                  </th>
                  <th scope="col" className="num">
                    {t('aiadm.decidedCount')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {m.data.acceptance.map((a) => (
                  <tr key={a.kind}>
                    <td>{t(`ai.kind.${a.kind}`, { defaultValue: a.kind })}</td>
                    <td className="num">{pct(a.recentAcceptance)}</td>
                    <td className="num">{pct(a.baselineAcceptance)}</td>
                    <td className="num">{a.recentDecided}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section
        title={t('aiadm.evaluations')}
        actions={
          canConfigure && (
            <Button size="small" busy={run.isPending} onClick={() => run.mutate(undefined)}>
              {t('aiadm.runEval')}
            </Button>
          )
        }
      >
        <p className="small muted">{t('aiadm.evalHint')}</p>
        {run.formError && (
          <p className="form-error" role="alert">
            {run.formError}
          </p>
        )}
        {evals.isPending ? (
          <Loading lines={2} />
        ) : !evals.data?.length ? (
          <p className="muted">{t('aiadm.noEvals')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('aiadm.evaluations')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('aiadm.ran')}</th>
                  <th scope="col">{t('aiadm.result')}</th>
                  <th scope="col" className="num">
                    {t('aiadm.accuracy')}
                  </th>
                  <th scope="col" className="num">
                    {t('aiadm.grounding')}
                  </th>
                  <th scope="col">{t('aiadm.byTask')}</th>
                </tr>
              </thead>
              <tbody>
                {evals.data.map((e) => (
                  <tr key={e.id}>
                    <td>
                      {f.dateTime(e.createdAt)}
                      <span className="t__sub">
                        {e.model} · {names(e.createdBy)}
                      </span>
                    </td>
                    <td>{e.passed ? t('aiadm.passed') : <span className="tag tag-late">{t('aiadm.failed')}</span>}</td>
                    <td className="num">
                      {pct(e.metrics.accuracy)}
                      <span className="t__sub">{t('aiadm.atLeast', { pct: pct(e.metrics.thresholds.accuracy) })}</span>
                    </td>
                    <td className="num">{e.metrics.groundingViolations}</td>
                    <td className="small">
                      {Object.entries(e.metrics.byTask)
                        .map(([k, v]) => `${t(`ai.kind.${k}`, { defaultValue: k })} ${v.passed}/${v.cases}`)
                        .join(' · ')}
                    </td>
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

/** Every call to the model, with the prompt exactly as sent (personal data already replaced). */
export function AiCallsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [task, setTask] = useState('');
  const [status, setStatus] = useState('');
  const calls = useAiCalls({ ...(task ? { task } : {}), ...(status ? { status } : {}) });
  const names = usePeopleNames((calls.data ?? []).map((c) => c.userId ?? '').filter(Boolean));
  return (
    <>
      <PageHeader back={<Link to="/admin/ai">{t('aiadm.title')}</Link>} title={t('aiadm.logTitle')} intro={t('aiadm.logIntro')} />
      <div className="panel filters">
        <div className="filters__row">
          <SelectField
            label={t('aiadm.kind')}
            filter
            placeholder={t('aiadm.allTasks')}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            options={AI_TASKS.map((k) => ({ value: k, label: t(`ai.kind.${k}`) }))}
          />
          <SelectField
            label={t('aiadm.result')}
            filter
            placeholder={t('aiadm.allResults')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={['ok', 'invalid_output', 'refused', 'error'].map((k) => ({ value: k, label: t(`aiadm.callStatus.${k}`) }))}
          />
        </div>
      </div>
      <div className="panel">
        {calls.isPending ? (
          <Loading />
        ) : calls.isError ? (
          <ErrorState error={calls.error} onRetry={() => void calls.refetch()} />
        ) : calls.data.length === 0 ? (
          <Empty title={t('aiadm.noCalls')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('aiadm.logTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('aiadm.when')}</th>
                  <th scope="col">{t('aiadm.kind')}</th>
                  <th scope="col">{t('aiadm.result')}</th>
                  <th scope="col" className="num">
                    {t('aiadm.replaced')}
                  </th>
                  <th scope="col" className="num">
                    {t('aiadm.tokens')}
                  </th>
                  <th scope="col">{t('aiadm.by')}</th>
                </tr>
              </thead>
              <tbody>
                {calls.data.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/admin/ai/calls/${c.id}`}>{f.dateTime(c.createdAt)}</Link>
                      <span className="t__sub">
                        {c.model} · {c.region}
                      </span>
                    </td>
                    <td>
                      {t(`ai.kind.${c.task}`, { defaultValue: c.task })}
                      {c.purposeType === 'EVAL' && <span className="t__sub">{t('aiadm.evaluationCall')}</span>}
                    </td>
                    <td>{c.status === 'ok' ? t('aiadm.callStatus.ok') : <span className="tag tag-late">{t(`aiadm.callStatus.${c.status}`)}</span>}</td>
                    <td className="num">{c.redactions}</td>
                    <td className="num">{f.number(c.inputTokens + c.outputTokens)}</td>
                    <td>{c.userId ? names(c.userId) : '—'}</td>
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

export function AiCallPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const c = useAiCall(id);
  const names = usePeopleNames(c.data?.userId ? [c.data.userId] : []);
  if (c.isPending) return <Loading />;
  if (c.isError) return <ErrorState error={c.error} onRetry={() => void c.refetch()} />;
  const x = c.data;
  return (
    <>
      <PageHeader
        back={<Link to="/admin/ai/calls">{t('aiadm.logTitle')}</Link>}
        title={t('aiadm.callTitle', { task: t(`ai.kind.${x.task}`, { defaultValue: x.task }) })}
        intro={f.dateTime(x.createdAt)}
      />
      <Facts
        items={[
          [t('aiadm.result'), t(`aiadm.callStatus.${x.status}`)],
          [t('aiadm.provider'), `${x.provider} · ${x.model}`],
          [t('aiadm.region'), x.region],
          [t('aiadm.replaced'), t('aiadm.replacedText', { count: x.redactions })],
          [t('aiadm.tokens'), t('aiadm.tokensText', { input: f.number(x.inputTokens), output: f.number(x.outputTokens) })],
          [t('aiadm.latency'), t('aiadm.ms', { n: f.number(x.latencyMs) })],
          [t('aiadm.by'), x.userId ? names(x.userId) : '—'],
        ]}
      />
      {x.error && <Banner tone="critical">{x.error}</Banner>}
      <Section title={t('aiadm.prompt')}>
        <p className="small muted">{t('aiadm.promptHint')}</p>
        <pre className="ai-pre" tabIndex={0}>
          {x.promptRedacted}
        </pre>
      </Section>
      <Section title={t('aiadm.response')}>
        <pre className="ai-pre" tabIndex={0}>
          {x.response ?? '—'}
        </pre>
      </Section>
    </>
  );
}
