import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, Outlet, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useOrgTree } from '../../api/admin-queries';
import { useControls } from '../../api/control-queries';
import { clockText, ek, localToIso, nowLocal, useAgeing, useIncident, useIncidents, useIssue, useIssues, useLossRegister, useMyIncidents, useRegulatorRules } from '../../api/event-queries';
import type { Incident, Issue, RegClock, Severity4 } from '../../api/models';
import { useMe } from '../../api/queries';
import { fetchRisks, rk } from '../../api/risk-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';

const SEV: Severity4[] = ['low', 'medium', 'high', 'critical'];
const sevBand = (s: string) => s.toUpperCase();

export function EventsLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/events/report', label: t('ev.nav.report'), show: p.can('INCIDENT', 'CREATE') },
    { to: '/events/mine', label: t('ev.nav.mine'), show: p.can('INCIDENT', 'CREATE') },
    { to: '/events/incidents', label: t('ev.nav.incidents'), show: p.can('INCIDENT', 'DISPLAY') },
    { to: '/events/issues', label: t('ev.nav.issues'), show: true },
    { to: '/events/losses', label: t('ev.nav.losses'), show: p.can('INCIDENT', 'DISPLAY') },
    { to: '/events/regulator-rules', label: t('ev.nav.rules'), show: p.can('CONFIG', 'CHANGE') },
  ].filter((i) => i.show);
  return (
    <div className="area">
      <SubNav label={t('ev.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

export function EventsHome() {
  const p = usePermissions();
  return <Navigate to={p.can('INCIDENT', 'DISPLAY') ? '/events/incidents' : p.can('INCIDENT', 'CREATE') ? '/events/report' : '/events/issues'} replace />;
}

/** A regulator clock as a countdown that ticks while the page is open. Colour is never the only signal. */
export function ClockBadge({ c }: { c: Pick<RegClock, 'dueAt' | 'status' | 'regulator'> }) {
  const { t } = useTranslation();
  const [, tick] = useState(0);
  useEffect(() => {
    const h = setInterval(() => tick((x) => x + 1), 30_000);
    return () => clearInterval(h);
  }, []);
  if (c.status === 'submitted' || c.status === 'not_required') return <span className="clock clock--done">{t(`ev.clockStatus.${c.status}`)}</span>;
  const { late, span } = clockText((Date.parse(c.dueAt) - Date.now()) / 3_600_000);
  const urgent = !late && Date.parse(c.dueAt) - Date.now() < 2 * 3_600_000;
  return (
    <span className={`clock${late ? ' clock--late' : urgent ? ' clock--urgent' : ''}`} role="timer" aria-live="off">
      {late ? t('ev.clockLate', { span }) : t('ev.clockLeft', { span })}
    </span>
  );
}

/** Anyone can report an incident (UEV-01). Times are kept as said; awareness starts the regulator clocks. */
export function ReportPage() {
  const { t } = useTranslation();
  const me = useMe();
  const units = useOrgTree();
  const [v, setV] = useState({ title: '', description: '', occurredAt: '', detectedAt: nowLocal(), orgUnitId: '', cyber: false, personalDataInvolved: false });
  const [done, setDone] = useState<{ incidentNo: string; regulatoryClocks: { regulator: string; dueAt: string }[] } | null>(null);
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async () =>
      data<{ id: string; incidentNo: string; regulatoryClocks: { regulator: string; dueAt: string }[] }>(
        await api.POST('/v1/incidents/intake', {
          body: {
            title: v.title.trim(),
            description: v.description.trim() || undefined,
            orgUnitId: v.orgUnitId || undefined,
            occurredAt: localToIso(v.occurredAt),
            detectedAt: localToIso(v.detectedAt),
            cyber: v.cyber,
            personalDataInvolved: v.personalDataInvolved,
          } as never,
        }),
      ),
    invalidate: [ek.incidents],
    success: '',
    onDone: (r) => setDone(r),
  });
  const submit = () => {
    const now = Date.now();
    const p =
      v.title.trim().length < 3
        ? t('ev.titleShort')
        : [v.occurredAt, v.detectedAt].some((x) => x && Date.parse(x) > now + 60_000)
          ? t('ev.noFuture')
          : v.occurredAt && v.detectedAt && v.occurredAt > v.detectedAt
            ? t('ev.occurredAfterDetected')
            : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };

  if (done)
    return (
      <>
        <PageHeader title={t('ev.thanks')} intro={t('ev.thanksIntro', { no: done.incidentNo })} />
        {done.regulatoryClocks.length > 0 && <Banner tone="critical">{t('ev.clocksStarted', { list: done.regulatoryClocks.map((c) => c.regulator).join(', ') })}</Banner>}
        <div className="form-actions" style={{ marginTop: 16 }}>
          <Link to="/events/mine" className="btn">
            {t('ev.nav.mine')}
          </Link>
          <Button
            variant="quiet"
            onClick={() => {
              setDone(null);
              setV({ ...v, title: '', description: '', occurredAt: '', detectedAt: nowLocal(), cyber: false, personalDataInvolved: false });
            }}
          >
            {t('ev.reportAnother')}
          </Button>
        </div>
      </>
    );

  return (
    <>
      <PageHeader title={t('ev.reportTitle')} intro={t('ev.reportIntro')} />
      <form
        className="stack form-page"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {(problem || m.formError) && <Banner tone="critical">{problem || m.formError}</Banner>}
        <TextField label={t('ev.what')} required maxLength={300} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} hint={t('ev.whatHint')} error={m.fieldErrors.title} />
        <TextAreaField label={t('ev.details')} rows={5} maxLength={8000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} hint={t('ev.detailsHint')} />
        <div className="form-row">
          <TextField label={t('ev.noticed')} type="datetime-local" max={nowLocal()} value={v.detectedAt} onChange={(e) => setV({ ...v, detectedAt: e.target.value })} hint={t('ev.noticedHint')} error={m.fieldErrors.detectedAt} />
          <TextField label={t('ev.happened')} type="datetime-local" max={nowLocal()} value={v.occurredAt} onChange={(e) => setV({ ...v, occurredAt: e.target.value })} hint={t('ev.happenedHint')} error={m.fieldErrors.occurredAt} />
        </div>
        <SelectField label={t('ev.where')} placeholder={t('ev.myUnit')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} hint={me.data ? t('ev.whereHint') : undefined} />
        <fieldset className="checks">
          <legend>{t('ev.involves')}</legend>
          <CheckboxField label={t('ev.cyber')} checked={v.cyber} onChange={(e) => setV({ ...v, cyber: e.target.checked })} />
          <CheckboxField label={t('ev.personal')} checked={v.personalDataInvolved} onChange={(e) => setV({ ...v, personalDataInvolved: e.target.checked })} />
        </fieldset>
        <p className="field__hint">{t('ev.unsureHint')}</p>
        <div className="form-actions">
          <Button type="submit" variant="primary" busy={m.isPending}>
            {t('ev.send')}
          </Button>
        </div>
      </form>
    </>
  );
}

export function MyReportsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useMyIncidents();
  return (
    <>
      <PageHeader title={t('ev.nav.mine')} intro={t('ev.mineIntro')} actions={<Link to="/events/report" className="btn btn--primary">{t('ev.nav.report')}</Link>} />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('ev.noneMine')} body={t('ev.noneMineBody')} />
      ) : (
        <ul className="plain rows">
          {list.data.map((i) => (
            <li key={i.id}>
              <span>
                <b>{i.title}</b>
                <span className="t__sub">
                  <span className="num">{i.incidentNo}</span> · {t('ev.reportedOn', { date: f.dateTime(i.awareAt) })}
                </span>
              </span>
              <span>{t(`ev.status.${i.status}`)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Triage (UEV-02): open incidents, earliest regulator deadline first. */
export function IncidentsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [show, setShow] = useState<'open' | 'all'>('open');
  const list = useIncidents(show === 'open' ? { open: 'true' } : {});
  const names = usePeopleNames(list.data?.map((i) => i.handlerId) ?? []);
  const rows = [...(list.data ?? [])].sort((a, b) => (a.nextDueAt ?? '9') .localeCompare(b.nextDueAt ?? '9') || b.awareAt.localeCompare(a.awareAt));
  const pending = rows.filter((r) => r.nextDueAt).length;
  return (
    <>
      <PageHeader title={t('ev.triage')} intro={list.data ? t('ev.triageIntro', { count: rows.length, pending }) : undefined} actions={<Link to="/events/report" className="btn">{t('ev.nav.report')}</Link>} />
      <div className="pills" role="group" aria-label={t('risk.show')}>
        {(['open', 'all'] as const).map((s) => (
          <button key={s} type="button" className="pill" aria-pressed={show === s} onClick={() => setShow(s)}>
            {t(`ev.show.${s}`)}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : rows.length === 0 ? (
        <Empty title={t('ev.noIncidents')} />
      ) : (
        <div className="table-wrap panel" style={{ padding: '0 16px' }}>
          <table className="t">
            <caption className="visually-hidden">{t('ev.triage')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '40%' }}>{t('ev.incident')}</th>
                <th scope="col">{t('ev.severity')}</th>
                <th scope="col">{t('ev.nextDeadline')}</th>
                <th scope="col">{t('ev.handler')}</th>
                <th scope="col">{t('work.state')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id}>
                  <td>
                    <Link to={`/events/incidents/${i.id}`} style={{ fontWeight: 600 }}>
                      {i.title}
                    </Link>
                    <span className="t__sub">
                      <span className="num">{i.incidentNo}</span> · {f.dateTime(i.awareAt)}
                      {i.cyber && ` · ${t('ev.cyberShort')}`}
                      {i.personalDataInvolved && ` · ${t('ev.personalShort')}`}
                    </span>
                  </td>
                  <td>
                    <SeverityChip band={sevBand(i.severity)} label={t(`ev.sev.${i.severity}`)} />
                  </td>
                  <td>{i.nextDueAt ? <ClockBadge c={{ dueAt: i.nextDueAt, status: 'pending', regulator: '' }} /> : <span className="muted">—</span>}</td>
                  <td>{i.handlerId ? names(i.handlerId) : <span className="muted">{t('ev.unassigned')}</span>}</td>
                  <td>{t(`ev.status.${i.status}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Triage({ inc, onClose }: { inc: Incident; onClose: () => void }) {
  const { t } = useTranslation();
  const names = usePeopleNames([inc.handlerId]);
  const [v, setV] = useState({ severity: inc.severity, status: inc.status === 'reported' ? 'triaged' : inc.status, cyber: inc.cyber, personalDataInvolved: inc.personalDataInvolved, rootCause: inc.rootCause ?? '', rootCauseCategory: inc.rootCauseCategory ?? '' });
  const [handler, setHandler] = useState<Person | null>(inc.handlerId ? { id: inc.handlerId, name: names(inc.handlerId), email: '', status: 'active' } : null);
  const m = useApiMutation({
    fn: async () =>
      data<{ newClocks?: { ruleCode: string }[] }>(
        await api.PATCH('/v1/incidents/{id}', {
          params: { path: { id: inc.id } },
          headers: ifMatch(inc.version),
          body: {
            severity: v.severity,
            status: v.status as 'triaged',
            cyber: v.cyber,
            personalDataInvolved: v.personalDataInvolved,
            handlerId: handler?.id,
            rootCause: v.rootCause.trim() || undefined,
            rootCauseCategory: (v.rootCauseCategory || undefined) as 'people',
          },
        }),
      ),
    invalidate: [ek.incidents],
    success: (r) => (r.newClocks?.length ? t('ev.triagedClocks', { list: r.newClocks.map((c) => c.ruleCode).join(', ') }) : t('ev.triaged')),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('ev.triageTitle', { no: inc.incidentNo })} description={t('ev.triageIntroDialog')} submitLabel={t('risk.saveChanges')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <div className="form-row">
        <SelectField label={t('ev.severity')} required options={SEV.map((s) => ({ value: s, label: t(`ev.sev.${s}`) }))} value={v.severity} onChange={(e) => setV({ ...v, severity: e.target.value as Severity4 })} />
        <SelectField label={t('work.state')} required options={['triaged', 'investigating'].map((s) => ({ value: s, label: t(`ev.status.${s}`) }))} value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as 'triaged' })} />
      </div>
      <PersonPicker label={t('ev.handler')} value={handler} onChange={setHandler} />
      <fieldset className="checks">
        <legend>{t('ev.involves')}</legend>
        <CheckboxField label={t('ev.cyber')} checked={v.cyber} onChange={(e) => setV({ ...v, cyber: e.target.checked })} />
        <CheckboxField label={t('ev.personal')} checked={v.personalDataInvolved} onChange={(e) => setV({ ...v, personalDataInvolved: e.target.checked })} />
      </fieldset>
      <p className="field__hint">{t('ev.factsStartClocks')}</p>
      <SelectField label={t('ev.rootCauseCategory')} placeholder={t('ev.notKnownYet')} options={['people', 'process', 'systems', 'external'].map((c) => ({ value: c, label: t(`ev.rcc.${c}`) }))} value={v.rootCauseCategory} onChange={(e) => setV({ ...v, rootCauseCategory: e.target.value })} />
      <TextAreaField label={t('ev.rootCause')} rows={3} maxLength={8000} value={v.rootCause} onChange={(e) => setV({ ...v, rootCause: e.target.value })} hint={t('ev.rootCauseHint')} />
    </FormDialog>
  );
}

function ClockAction({ c, kind, incidentId, onClose }: { c: RegClock; kind: 'submit' | 'skip'; incidentId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [ref, setRef] = useState('');
  const [at, setAt] = useState(nowLocal());
  const [reason, setReason] = useState('');
  const m = useApiMutation({
    fn: async () =>
      kind === 'submit'
        ? data<{ late?: boolean }>(await api.POST('/v1/regulatory-clocks/{id}/submission', { params: { path: { id: c.id } }, body: { submissionRef: ref.trim(), submittedAt: localToIso(at) } }))
        : data<{ late?: boolean }>(await api.POST('/v1/regulatory-clocks/{id}/not-required', { params: { path: { id: c.id } }, body: { reason: reason.trim() } })),
    invalidate: [ek.incident(incidentId), ek.incidents],
    success: (r) => (kind === 'skip' ? t('ev.clockSkipped') : r.late ? t('ev.clockSubmittedLate') : t('ev.clockSubmitted')),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={kind === 'submit' ? t('ev.recordSubmission', { regulator: c.regulator }) : t('ev.notRequiredTitle', { regulator: c.regulator })}
      description={c.description}
      submitLabel={kind === 'submit' ? t('ev.recordSubmissionShort') : t('ev.markNotRequired')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => (kind === 'submit' ? ref.trim() : reason.trim().length >= 10) && m.mutate(undefined)}
    >
      {kind === 'submit' ? (
        <>
          <TextField label={t('ev.submissionRef')} required maxLength={200} value={ref} onChange={(e) => setRef(e.target.value)} hint={t('ev.submissionRefHint')} />
          <TextField label={t('ev.submittedAt')} type="datetime-local" max={nowLocal()} value={at} onChange={(e) => setAt(e.target.value)} />
        </>
      ) : (
        <TextAreaField label={t('ev.whyNotRequired')} required rows={3} minLength={10} maxLength={2000} hint={t('ev.whyNotRequiredHint')} value={reason} onChange={(e) => setReason(e.target.value)} />
      )}
    </FormDialog>
  );
}

const LOSS_TYPES = ['gross_loss', 'recovery', 'insurance_recovery', 'provision', 'provision_release'] as const;

function BookLoss({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const f = useFormat();
  const [v, setV] = useState({ entryType: 'gross_loss', amount: '', currency: 'INR', bookedOn: new Date().toISOString().slice(0, 10), glRef: '', note: '' });
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/incidents/{id}/losses', { params: { path: { id } }, body: { ...v, entryType: v.entryType as 'gross_loss', amount: Number(v.amount), glRef: v.glRef || undefined, note: v.note || undefined } })),
    invalidate: [ek.incident(id), ['loss-register']],
    success: t('ev.lossBooked'),
    onDone: onClose,
  });
  const n = Number(v.amount);
  return (
    <FormDialog open title={t('ev.bookLoss')} description={t('ev.bookLossIntro')} submitLabel={t('ev.book')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => n > 0 && /^[A-Z]{3}$/.test(v.currency) && v.bookedOn && m.mutate(undefined)}>
      <SelectField label={t('ev.entryType')} required options={LOSS_TYPES.map((x) => ({ value: x, label: t(`ev.loss.${x}`) }))} value={v.entryType} onChange={(e) => setV({ ...v, entryType: e.target.value })} />
      <div className="form-row">
        <TextField label={t('ev.amount')} required inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value.replace(/[^\d.]/g, '') })} hint={n > 0 && v.currency === 'INR' ? f.inr(n) : undefined} />
        <TextField label={t('ev.currency')} required maxLength={3} value={v.currency} onChange={(e) => setV({ ...v, currency: e.target.value.toUpperCase() })} />
      </div>
      <div className="form-row">
        <TextField label={t('ev.bookedOn')} type="date" required value={v.bookedOn} onChange={(e) => setV({ ...v, bookedOn: e.target.value })} />
        <TextField label={t('ev.glRef')} maxLength={100} value={v.glRef} onChange={(e) => setV({ ...v, glRef: e.target.value })} />
      </div>
      <TextAreaField label={t('risk.comment')} rows={2} maxLength={2000} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />
      <p className="field__hint">{t('ev.ledgerNote')}</p>
    </FormDialog>
  );
}

function LinkDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [type, setType] = useState<'risk' | 'control'>('risk');
  const [q, setQ] = useState('');
  const [linkedId, setLinked] = useState('');
  const [role, setRole] = useState(type === 'risk' ? 'realised' : 'failed');
  const risks = useQuery({ queryKey: ['risks', 'pick', q], enabled: type === 'risk' && q.trim().length >= 2, queryFn: () => fetchRisks({ q: q.trim(), sort: 'riskNo', order: 'asc' }, undefined, 20) });
  const controls = useControls({ q: q.trim() || undefined }, type === 'control' && q.trim().length >= 2);
  const options = type === 'risk' ? (risks.data?.items ?? []).map((r) => ({ value: r.id, label: `${r.riskNo} ${r.title}` })) : (controls.data ?? []).map((c) => ({ value: c.id, label: `${c.controlNo} ${c.title}` }));
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/incidents/{id}/links', { params: { path: { id } }, body: { linkedType: type, linkedId, role: role as 'realised' } })),
    invalidate: [ek.incident(id), rk.risks],
    success: t('ev.linked'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('ev.linkTitle')} description={t('ev.linkIntro')} submitLabel={t('ctl.link')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => linkedId && m.mutate(undefined)}>
      <SelectField label={t('ev.linkType')} options={[{ value: 'risk', label: t('risk.risk') }, { value: 'control', label: t('ctl.control') }]} value={type} onChange={(e) => { setType(e.target.value as 'risk'); setLinked(''); setRole(e.target.value === 'risk' ? 'realised' : 'failed'); }} />
      <TextField label={t('ev.find')} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      <SelectField label={type === 'risk' ? t('risk.risk') : t('ctl.control')} required placeholder={q.trim().length < 2 ? t('ctl.typeToFind') : options.length ? t('field.choose') : t('ctl.noRiskFound')} options={options} value={linkedId} onChange={(e) => setLinked(e.target.value)} />
      <SelectField label={t('ev.linkRole')} options={(type === 'risk' ? ['realised', 'related'] : ['failed', 'related']).map((r) => ({ value: r, label: t(`ev.role.${r}`) }))} value={role} onChange={(e) => setRole(e.target.value)} />
    </FormDialog>
  );
}

function RaiseIssue({ inc, onClose }: { inc: Incident; onClose: () => void }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [severity, setSeverity] = useState<Severity4>(inc.severity);
  const [owner, setOwner] = useState<Person | null>(null);
  const m = useApiMutation({
    fn: async () => data<{ id: string }>(await api.POST('/v1/incidents/{id}/issues', { params: { path: { id: inc.id } }, body: { title: title.trim(), severity, ownerId: owner!.id } })),
    invalidate: [ek.issues],
    success: t('ev.issueRaised'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('ev.raiseIssue')} description={t('ev.raiseIssueIntro')} submitLabel={t('ev.raise')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => title.trim().length >= 3 && owner && m.mutate(undefined)}>
      <TextField label={t('ev.issueTitle')} required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('ev.issueTitleHint')} />
      <SelectField label={t('ev.severity')} required options={SEV.map((s) => ({ value: s, label: t(`ev.sev.${s}`) }))} value={severity} onChange={(e) => setSeverity(e.target.value as Severity4)} />
      <PersonPicker label={t('risk.owner')} required value={owner} onChange={setOwner} />
    </FormDialog>
  );
}

export function IncidentPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const d = useIncident(id);
  const units = useOrgTree();
  const names = usePeopleNames([d.data?.incident.reportedBy, d.data?.incident.handlerId, ...(d.data?.losses.map((l) => l.createdBy) ?? [])]);
  const [dialog, setDialog] = useState<'triage' | 'loss' | 'link' | 'issue' | null>(null);
  const [clock, setClock] = useState<{ c: RegClock; kind: 'submit' | 'skip' } | null>(null);
  const close = useApiMutation({
    fn: async () => data(await api.POST('/v1/incidents/{id}/close', { params: { path: { id } } })),
    invalidate: [ek.incidents],
    success: t('ev.closed'),
  });
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const { incident: i, clocks, losses, totals, links } = d.data;
  const unit = i.orgUnitId;
  const canChange = i.status !== 'closed' && perms.canAt('INCIDENT', 'CHANGE', unit);
  const canReg = perms.canAt('INCIDENT', 'REGULATORY', unit);
  const pending = clocks.filter((c) => c.status === 'pending' || c.status === 'overdue');

  return (
    <>
      <PageHeader
        back={<Link to="/events/incidents">{t('ev.triage')}</Link>}
        title={i.title}
        intro={
          <>
            <span className="num">{i.incidentNo}</span> · {byId(units.data).get(unit)?.name ?? ''} · {t('ev.reportedBy', { name: names(i.reportedBy), date: f.dateTime(i.awareAt) })} · {t(`ev.status.${i.status}`)}
          </>
        }
        actions={
          canChange && (
            <>
              <Button onClick={() => setDialog('triage')}>{i.status === 'reported' ? t('ev.triageAction') : t('ev.update')}</Button>
              <Button variant="primary" busy={close.isPending} onClick={() => close.mutate(undefined)}>
                {t('ev.close')}
              </Button>
            </>
          )
        }
      />
      {close.formError && <Banner tone="critical">{close.formError}</Banner>}

      {clocks.length > 0 && (
        <section className="panel" aria-labelledby="clocks-h" style={{ marginBottom: 20 }}>
          <h2 id="clocks-h" className="panel__title">
            {t('ev.clocks')}
          </h2>
          <ul className="plain rows">
            {clocks.map((c) => (
              <li key={c.id}>
                <span>
                  <b>{c.regulator}</b> <span className="num muted">{c.ruleCode}</span>
                  <span className="t__sub">
                    {c.description} · {t('ev.dueAt', { date: f.dateTime(c.dueAt) })}
                    {c.submissionRef && ` · ${t('ev.ref', { ref: c.submissionRef })}`}
                    {c.reason && ` · ${c.reason}`}
                  </span>
                </span>
                <ClockBadge c={c} />
                {canReg && (c.status === 'pending' || c.status === 'overdue') && (
                  <span style={{ display: 'flex', gap: 8 }}>
                    <Button size="small" variant="quiet" onClick={() => setClock({ c, kind: 'skip' })}>
                      {t('ev.notRequired')}
                    </Button>
                    <Button size="small" variant="primary" onClick={() => setClock({ c, kind: 'submit' })}>
                      {t('ev.recordSubmissionShort')}
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {pending.length > 0 && !canReg && <p className="field__hint">{t('ev.regulatoryRole')}</p>}
        </section>
      )}

      <div className="assess">
        <div className="stack">
          {i.description && <p className="prose">{i.description}</p>}
          <Section title={t('ev.losses')} actions={canChange || perms.canAt('INCIDENT', 'LOSS', unit) ? <Can object="INCIDENT" activity="LOSS" orgUnitId={unit}><Button size="small" onClick={() => setDialog('loss')}>{t('ev.bookLoss')}</Button></Can> : undefined}>
            {losses.length === 0 ? (
              <p className="muted">{t('ev.noLosses')}</p>
            ) : (
              <>
                <div className="table-wrap">
                  <table className="t">
                    <caption className="visually-hidden">{t('ev.losses')}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{t('ev.bookedOn')}</th>
                        <th scope="col">{t('ev.entryType')}</th>
                        <th scope="col" className="t__num">{t('ev.amount')}</th>
                        <th scope="col">{t('ev.glRef')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {losses.map((l) => (
                        <tr key={l.id}>
                          <td className="num">{f.date(l.bookedOn)}</td>
                          <td>
                            {t(`ev.loss.${l.entryType}`)}
                            {l.note && <span className="t__sub">{l.note}</span>}
                          </td>
                          <td className="t__num num">{l.currency === 'INR' ? f.inr(Number(l.amount)) : `${l.currency} ${Number(l.amount).toLocaleString()}`}</td>
                          <td className="muted">{l.glRef ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {totals.map((x) => (
                  <p key={x.currency} className="num">
                    {t('ev.totals', { currency: x.currency, gross: Number(x.gross ?? 0).toLocaleString('en-IN'), recovered: Number(x.recovered ?? 0).toLocaleString('en-IN'), net: Number(x.net).toLocaleString('en-IN'), provision: Number(x.openProvision).toLocaleString('en-IN') })}
                  </p>
                ))}
              </>
            )}
          </Section>
          <Section title={t('ev.links')} actions={canChange ? <Button size="small" onClick={() => setDialog('link')}>{t('ev.linkAction')}</Button> : undefined}>
            {links.length === 0 ? (
              <p className="muted">{t('ev.noLinks')}</p>
            ) : (
              <ul className="plain rows">
                {links.map((l) => (
                  <li key={`${l.linkedType}-${l.linkedId}`}>
                    <Link to={l.linkedType === 'risk' ? `/risks/${l.linkedId}` : `/controls/${l.linkedId}`}>{l.linkedType === 'risk' ? t('ev.openRisk') : t('ev.openControl')}</Link>
                    <span className="muted">{t(`ev.role.${l.linkRole}`, { defaultValue: l.linkRole })}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        <aside className="assess__side panel" aria-labelledby="facts-h">
          <h2 id="facts-h" className="panel__title">
            {t('ev.facts')}
          </h2>
          <Facts
            items={[
              [t('ev.severity'), <SeverityChip key="s" band={sevBand(i.severity)} label={t(`ev.sev.${i.severity}`)} />],
              [t('ev.handler'), i.handlerId ? names(i.handlerId) : t('ev.unassigned')],
              [t('ev.noticed'), i.detectedAt ? f.dateTime(i.detectedAt) : '—'],
              [t('ev.happened'), i.occurredAt ? f.dateTime(i.occurredAt) : t('ev.notKnown')],
              [t('ev.involves'), [i.cyber && t('ev.cyberShort'), i.personalDataInvolved && t('ev.personalShort')].filter(Boolean).join(', ') || t('ev.neither')],
              [t('ev.rootCause'), i.rootCause ? `${i.rootCauseCategory ? `${t(`ev.rcc.${i.rootCauseCategory}`)}: ` : ''}${i.rootCause}` : t('ev.notKnownYet')],
            ]}
          />
          {canChange && (
            <Button size="small" onClick={() => setDialog('issue')}>
              {t('ev.raiseIssue')}
            </Button>
          )}
        </aside>
      </div>

      {dialog === 'triage' && <Triage inc={i} onClose={() => setDialog(null)} />}
      {dialog === 'loss' && <BookLoss id={i.id} onClose={() => setDialog(null)} />}
      {dialog === 'link' && <LinkDialog id={i.id} onClose={() => setDialog(null)} />}
      {dialog === 'issue' && <RaiseIssue inc={i} onClose={() => setDialog(null)} />}
      {clock && (
        <ClockAction
          c={clock.c}
          kind={clock.kind}
          incidentId={i.id}
          onClose={() => {
            setClock(null);
            close.reset();
          }}
        />
      )}
    </>
  );
}

/* ---------- Issues (UEV-03) ---------- */

export function IssuesPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const [status, setStatus] = useState('');
  const [mine, setMine] = useState(false);
  const list = useIssues({ status: status || undefined });
  const ageing = useAgeing();
  const names = usePeopleNames(list.data?.map((i) => i.ownerId) ?? []);
  const rows = (list.data ?? []).filter((i) => (status ? true : i.status !== 'closed') && (!mine || i.ownerId === me.data?.user.id));
  const overdue = (i: Issue) => i.dueDate && i.status !== 'closed' && f.daysFromToday(i.dueDate) < 0;
  return (
    <>
      <PageHeader title={t('ev.issues')} intro={t('ev.issuesIntro')} />
      {ageing.data && (
        <section className="ageing" aria-label={t('ev.ageing')}>
          {ageing.data.buckets.map((b) => (
            <div key={b.bucket} className="ageing__b">
              <span className="muted">{t('ev.daysOld', { bucket: b.bucket })}</span>
              <b className="num">{b.total}</b>
              <span className={b.overdue ? 'late' : 'muted'}>{t('ev.overdueN', { count: b.overdue })}</span>
            </div>
          ))}
        </section>
      )}
      <div className="panel filters">
        <div className="filters__row">
          <SelectField filter label={t('work.state')} placeholder={t('ev.allOpen')} options={['open', 'in_progress', 'pending_validation', 'closed'].map((s) => ({ value: s, label: t(`ev.istatus.${s}`) }))} value={status} onChange={(e) => setStatus(e.target.value)} />
          <CheckboxField label={t('ev.onlyMine')} checked={mine} onChange={(e) => setMine(e.target.checked)} />
        </div>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : rows.length === 0 ? (
          <Empty title={t('ev.noIssues')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('ev.issues')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '44%' }}>{t('ev.issue')}</th>
                  <th scope="col">{t('ev.severity')}</th>
                  <th scope="col">{t('risk.owner')}</th>
                  <th scope="col">{t('work.state')}</th>
                  <th scope="col">{t('risk.dueDate')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <Link to={`/events/issues/${i.id}`} style={{ fontWeight: 600 }}>
                        {i.title}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{i.issueNo}</span> · {t(`ev.source.${i.sourceType}`, { defaultValue: i.sourceType })}
                      </span>
                    </td>
                    <td>
                      <SeverityChip band={sevBand(i.severity)} label={t(`ev.sev.${i.severity}`)} />
                    </td>
                    <td>{i.ownerId === me.data?.user.id ? t('risk.you') : names(i.ownerId)}</td>
                    <td>{t(`ev.istatus.${i.status}`)}</td>
                    <td className="num" style={overdue(i) ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>
                      {i.dueDate ? (overdue(i) ? t('risk.overdueSince', { date: f.shortDate(i.dueDate) }) : f.shortDate(i.dueDate)) : '—'}
                    </td>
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

function AddRemediation({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState<Person | null>(null);
  const [due, setDue] = useState('');
  const [evidence, setEvidence] = useState(true);
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/issues/{id}/remediation', { params: { path: { id } }, body: { title: title.trim(), ownerId: owner!.id, dueDate: due, evidenceRequired: evidence } })),
    invalidate: [ek.issue(id), rk.actions],
    success: t('risk.actionAdded'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('ev.addRemediation')} submitLabel={t('risk.addAction')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => title.trim().length >= 3 && owner && due && m.mutate(undefined)}>
      <TextField label={t('risk.actionTitle')} required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} />
      <PersonPicker label={t('risk.owner')} required value={owner} onChange={setOwner} />
      <TextField label={t('risk.dueDate')} type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
      <CheckboxField label={t('risk.evidenceRequired')} checked={evidence} onChange={(e) => setEvidence(e.target.checked)} />
    </FormDialog>
  );
}

function NoteDialog({ title, description, label, submitLabel, min, busy, error, onClose, onSubmit, children }: { title: string; description?: string; label: string; submitLabel: string; min: number; busy: boolean; error?: string; onClose: () => void; onSubmit: (note: string) => void; children?: React.ReactNode }) {
  const [note, setNote] = useState('');
  return (
    <FormDialog open title={title} description={description} submitLabel={submitLabel} busy={busy} error={error} onClose={onClose} onSubmit={() => note.trim().length >= min && onSubmit(note.trim())}>
      {children}
      <TextAreaField label={label} required rows={3} minLength={min} maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} />
    </FormDialog>
  );
}

export function IssuePage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const perms = usePermissions();
  const d = useIssue(id);
  const units = useOrgTree();
  const names = usePeopleNames([d.data?.issue.ownerId, d.data?.issue.validatedBy, d.data?.issue.validationRequestedBy, ...(d.data?.actions.map((a) => a.ownerId) ?? []), ...(d.data?.extensions.map((e) => e.requestedBy) ?? [])]);
  const [dialog, setDialog] = useState<'action' | 'validate-ask' | 'close' | 'reopen' | 'extend' | null>(null);
  const [newDue, setNewDue] = useState('');
  const inv = [ek.issue(id), ek.issues];
  const ask = useApiMutation({ fn: async (note: string) => data(await api.POST('/v1/issues/{id}/validation-request', { params: { path: { id } }, body: { note } })), invalidate: inv, success: t('ev.validationAsked'), onDone: () => setDialog(null) });
  const validate = useApiMutation({
    fn: async (v: { decision: 'close' | 'reopen'; note: string }) => data(await api.POST('/v1/issues/{id}/validation', { params: { path: { id } }, body: v })),
    invalidate: inv,
    success: (_r) => (dialog === 'close' ? t('ev.issueClosed') : t('ev.issueReopened')),
    onDone: () => setDialog(null),
  });
  const extend = useApiMutation({ fn: async (reason: string) => data(await api.POST('/v1/issues/{id}/extensions', { params: { path: { id } }, body: { newDue, reason } })), invalidate: inv, success: t('ev.extensionAsked'), onDone: () => setDialog(null) });
  const decideExt = useApiMutation({
    fn: async (v: { extId: string; decision: 'approve' | 'reject' }) => data(await api.POST('/v1/issues/{id}/extensions/{extId}/decision', { params: { path: { id, extId: v.extId } }, body: { decision: v.decision } })),
    invalidate: inv,
    success: t('ev.extensionDecided'),
  });
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const { issue: i, actions, extensions } = d.data;
  const isOwner = i.ownerId === me.data?.user.id;
  const canManage = (isOwner || perms.canAt('ISSUE', 'CHANGE', i.orgUnitId)) && (i.status === 'open' || i.status === 'in_progress');
  const canValidate = i.status === 'pending_validation' && !isOwner && i.validationRequestedBy !== me.data?.user.id && perms.canAt('ISSUE', 'VALIDATE', i.orgUnitId);
  const openActions = actions.filter((a) => a.status !== 'done' && a.status !== 'cancelled').length;
  const doneActions = actions.filter((a) => a.status === 'done').length;
  const late = i.dueDate && i.status !== 'closed' && f.daysFromToday(i.dueDate) < 0;
  const pendingExt = extensions.find((e) => e.status === 'pending');

  return (
    <>
      <PageHeader
        back={<Link to="/events/issues">{t('ev.issues')}</Link>}
        title={i.title}
        intro={
          <>
            <span className="num">{i.issueNo}</span> · {byId(units.data).get(i.orgUnitId)?.name ?? ''} · {t('risk.ownedBy', { name: isOwner ? t('risk.you').toLowerCase() : names(i.ownerId) })} · {t(`ev.source.${i.sourceType}`, { defaultValue: i.sourceType })}
          </>
        }
        actions={
          <>
            {canManage && (
              <Button variant="primary" onClick={() => setDialog('validate-ask')}>
                {t('ev.askValidation')}
              </Button>
            )}
            {canValidate && (
              <>
                <Button onClick={() => setDialog('reopen')}>{t('ev.reopen')}</Button>
                <Button variant="primary" onClick={() => setDialog('close')}>
                  {t('ev.validateClose')}
                </Button>
              </>
            )}
          </>
        }
      />
      {i.status === 'pending_validation' && !canValidate && <Banner>{t('ev.awaitingValidation')}</Banner>}
      {i.status === 'closed' && <Banner>{t('ev.closedBy', { name: names(i.validatedBy), date: f.date(i.closedAt!), note: i.closureNote ?? '' })}</Banner>}

      <div className="assess">
        <div className="stack">
          {i.description && <p className="prose">{i.description}</p>}
          <Section title={t('ev.remediation')} actions={canManage ? <Button size="small" onClick={() => setDialog('action')}>{t('ev.addRemediation')}</Button> : undefined}>
            {actions.length === 0 ? (
              <Empty title={t('ev.noRemediation')} body={t('ev.noRemediationBody')} />
            ) : (
              <ul className="plain rows">
                {actions.map((a) => (
                  <li key={a.id}>
                    <span>
                      <span className="num muted">{a.actionNo}</span> <b>{a.title}</b>
                      <span className="t__sub">
                        {names(a.ownerId)} · {t('risk.dueOn', { date: f.shortDate(a.dueDate) })}
                        {a.evidenceRequired && ` · ${t('ev.needsEvidence')}`}
                      </span>
                    </span>
                    <span className="progress" role="progressbar" aria-valuenow={a.pctDone} aria-valuemin={0} aria-valuemax={100} aria-label={t('risk.progressOf', { title: a.title })}>
                      <span style={{ width: `${a.pctDone}%` }} />
                    </span>
                    <span className="muted">{t(`risk.actStatus.${a.status}`, { defaultValue: a.status })}</span>
                  </li>
                ))}
              </ul>
            )}
            {canManage && <p className="field__hint">{t('ev.validationRule', { open: openActions, done: doneActions })}</p>}
            <p>
              <Link to="/risks/actions">{t('ev.updateOnBoard')}</Link>
            </p>
          </Section>
          {extensions.length > 0 && (
            <Section title={t('ev.extensions')}>
              <ul className="plain rows">
                {extensions.map((e) => (
                  <li key={e.id}>
                    <span>
                      {t('ev.extensionTo', { date: f.date(e.newDue) })}
                      <span className="t__sub">
                        {e.reason} · {names(e.requestedBy)}
                      </span>
                    </span>
                    <span>{t(`ev.extStatus.${e.status}`)}</span>
                    {e.status === 'pending' && perms.canAt('ISSUE', 'VALIDATE', i.orgUnitId) && e.requestedBy !== me.data?.user.id && (
                      <span style={{ display: 'flex', gap: 8 }}>
                        <Button size="small" variant="quiet" onClick={() => decideExt.mutate({ extId: e.id, decision: 'reject' })}>
                          {t('ev.reject')}
                        </Button>
                        <Button size="small" onClick={() => decideExt.mutate({ extId: e.id, decision: 'approve' })}>
                          {t('ev.approve')}
                        </Button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
        <aside className="assess__side panel" aria-labelledby="ifacts-h">
          <h2 id="ifacts-h" className="panel__title">
            {t('ev.facts')}
          </h2>
          <Facts
            items={[
              [t('ev.severity'), <SeverityChip key="s" band={sevBand(i.severity)} label={t(`ev.sev.${i.severity}`)} />],
              [t('work.state'), t(`ev.istatus.${i.status}`)],
              [t('risk.dueDate'), i.dueDate ? <span key="d" style={late ? { color: 'var(--danger)', fontWeight: 600 } : undefined}>{late ? t('risk.overdueSince', { date: f.date(i.dueDate) }) : f.date(i.dueDate)}</span> : '—'],
              [t('ev.raisedOn'), f.date(i.createdAt)],
            ]}
          />
          {canManage && !pendingExt && i.dueDate && (
            <Button size="small" onClick={() => setDialog('extend')}>
              {t('ev.askExtension')}
            </Button>
          )}
        </aside>
      </div>

      {dialog === 'action' && <AddRemediation id={i.id} onClose={() => setDialog(null)} />}
      {dialog === 'validate-ask' && (
        <NoteDialog title={t('ev.askValidation')} description={t('ev.askValidationIntro')} label={t('ev.whatWasDone')} submitLabel={t('ev.sendForValidation')} min={3} busy={ask.isPending} error={ask.formError} onClose={() => setDialog(null)} onSubmit={(n) => ask.mutate(n)} />
      )}
      {(dialog === 'close' || dialog === 'reopen') && (
        <NoteDialog
          title={dialog === 'close' ? t('ev.validateCloseTitle') : t('ev.reopenTitle')}
          description={dialog === 'close' ? t('ev.validateCloseIntro') : t('ev.reopenIntro')}
          label={dialog === 'close' ? t('ev.validationNote') : t('ev.reopenNote')}
          submitLabel={dialog === 'close' ? t('ev.validateClose') : t('ev.reopen')}
          min={3}
          busy={validate.isPending}
          error={validate.formError}
          onClose={() => setDialog(null)}
          onSubmit={(note) => validate.mutate({ decision: dialog, note })}
        />
      )}
      {dialog === 'extend' && (
        <NoteDialog title={t('ev.askExtension')} description={t('ev.askExtensionIntro')} label={t('risk.reason')} submitLabel={t('ev.sendRequest')} min={10} busy={extend.isPending} error={extend.formError} onClose={() => setDialog(null)} onSubmit={(r) => newDue && extend.mutate(r)}>
          <TextField label={t('ev.newDue')} type="date" required min={i.dueDate ?? undefined} value={newDue} onChange={(e) => setNewDue(e.target.value)} />
        </NoteDialog>
      )}
    </>
  );
}

/* ---------- Loss register and regulator clock settings (UEV-04) ---------- */

export function LossesPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const list = useLossRegister({ from: from || undefined, to: to || undefined });
  const rows = list.data ?? [];
  const totals = new Map<string, { gross: number; recovered: number; net: number; provision: number }>();
  for (const r of rows) {
    const x = totals.get(r.currency) ?? { gross: 0, recovered: 0, net: 0, provision: 0 };
    x.gross += Number(r.gross);
    x.recovered += Number(r.recovered);
    x.net += Number(r.net);
    x.provision += Number(r.openProvision);
    totals.set(r.currency, x);
  }
  const money = (c: string, n: number) => (c === 'INR' ? f.inr(n) : `${c} ${n.toLocaleString()}`);
  return (
    <>
      <PageHeader title={t('ev.lossRegister')} intro={t('ev.lossIntro')} />
      {[...totals].map(([c, x]) => (
        <section key={c} className="ageing" aria-label={t('ev.totalsIn', { currency: c })}>
          <div className="ageing__b"><span className="muted">{t('ev.gross')}</span><b className="num">{money(c, x.gross)}</b></div>
          <div className="ageing__b"><span className="muted">{t('ev.recovered')}</span><b className="num">{money(c, x.recovered)}</b></div>
          <div className="ageing__b"><span className="muted">{t('ev.net')}</span><b className="num">{money(c, x.net)}</b></div>
          <div className="ageing__b"><span className="muted">{t('ev.openProvision')}</span><b className="num">{money(c, x.provision)}</b></div>
        </section>
      ))}
      <div className="panel filters">
        <div className="filters__row">
          <TextField filter label={t('ev.detectedFrom')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField filter label={t('ev.detectedTo')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : rows.length === 0 ? (
          <Empty title={t('ev.noLossEvents')} body={t('ev.noLossEventsBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('ev.lossRegister')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '38%' }}>{t('ev.incident')}</th>
                  <th scope="col" className="t__num">{t('ev.gross')}</th>
                  <th scope="col" className="t__num">{t('ev.recovered')}</th>
                  <th scope="col" className="t__num">{t('ev.net')}</th>
                  <th scope="col" className="t__num">{t('ev.openProvision')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.id}-${r.currency}`}>
                    <td>
                      <Link to={`/events/incidents/${r.id}`}>{r.title}</Link>
                      <span className="t__sub">
                        <span className="num">{r.incidentNo}</span> · {r.detectedAt ? f.date(r.detectedAt) : ''} · {t(`ev.status.${r.status}`)}
                      </span>
                    </td>
                    <td className="t__num num">{money(r.currency, Number(r.gross))}</td>
                    <td className="t__num num">{money(r.currency, Number(r.recovered))}</td>
                    <td className="t__num num">
                      <b>{money(r.currency, Number(r.net))}</b>
                    </td>
                    <td className="t__num num">{money(r.currency, Number(r.openProvision))}</td>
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

function RuleDialog({ rule, onClose }: { rule: { id: string; code: string; regulator: string; hours: number; active: boolean; entityTypes: string[]; description: string }; onClose: () => void }) {
  const { t } = useTranslation();
  const [hours, setHours] = useState(String(rule.hours));
  const [active, setActive] = useState(rule.active);
  const [types, setTypes] = useState(rule.entityTypes.join(', '));
  const list = types.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
  const badType = list.find((x) => !/^[a-z_]{2,40}$/.test(x));
  const m = useApiMutation({
    fn: async () => data(await api.PATCH('/v1/regulator-rules/{id}', { params: { path: { id: rule.id } }, body: { hours: Number(hours), active, entityTypes: list } })),
    invalidate: [ek.rules],
    success: t('ev.ruleSaved'),
    onDone: onClose,
  });
  const h = Number(hours);
  return (
    <FormDialog open title={t('ev.editRule', { code: rule.code })} description={rule.description} submitLabel={t('risk.saveChanges')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => h >= 1 && h <= 2160 && !badType && m.mutate(undefined)}>
      <TextField label={t('ev.hours')} required inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} hint={t('ev.hoursHint')} error={h >= 1 && h <= 2160 ? undefined : t('ev.hoursBad')} />
      <TextField label={t('ev.entityTypes')} value={types} onChange={(e) => setTypes(e.target.value)} hint={t('ev.entityTypesHint')} error={badType ? t('ev.entityTypeBad', { type: badType }) : undefined} />
      <CheckboxField label={t('ev.ruleActive')} checked={active} onChange={(e) => setActive(e.target.checked)} />
      <p className="field__hint">{t('ev.ruleChangeNote')}</p>
    </FormDialog>
  );
}

export function RulesPage() {
  const { t } = useTranslation();
  const rules = useRegulatorRules();
  const [editing, setEditing] = useState<NonNullable<typeof rules.data>[number] | null>(null);
  return (
    <>
      <PageHeader title={t('ev.rulesTitle')} intro={t('ev.rulesIntro')} />
      {rules.isPending ? (
        <Loading />
      ) : rules.isError ? (
        <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />
      ) : (
        <div className="table-wrap panel" style={{ padding: '0 16px' }}>
          <table className="t">
            <caption className="visually-hidden">{t('ev.rulesTitle')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '44%' }}>{t('ev.rule')}</th>
                <th scope="col">{t('ev.hours')}</th>
                <th scope="col">{t('ev.startsWhen')}</th>
                <th scope="col">{t('ev.entityTypes')}</th>
                <th scope="col"><span className="visually-hidden">{t('risk.edit')}</span></th>
              </tr>
            </thead>
            <tbody>
              {rules.data.map((r) => (
                <tr key={r.id} className={r.active ? undefined : 'is-off'}>
                  <td>
                    <b>{r.regulator}</b> <span className="num muted">{r.code}</span>
                    <span className="t__sub">{r.description}</span>
                  </td>
                  <td className="num">{r.hours} h</td>
                  <td>{[r.whenCyber && t('ev.cyberShort'), r.whenPersonal && t('ev.personalShort'), r.minSeverity && t('ev.atLeast', { sev: t(`ev.sev.${r.minSeverity}`) })].filter(Boolean).join(', ') || t('ev.always')}{!r.active && <span className="t__sub">{t('ev.ruleOff')}</span>}</td>
                  <td className="num muted">{r.entityTypes.join(', ') || t('ev.anyEntity')}</td>
                  <td>
                    <Button size="small" variant="quiet" aria-label={t('ev.editRule', { code: r.code })} onClick={() => setEditing(r)}>
                      {t('risk.edit')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <RuleDialog rule={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
