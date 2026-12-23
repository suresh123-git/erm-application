import { useMemo, useState } from 'react';
import { Link, Outlet, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { byId, useOrgTree } from '../../api/admin-queries';
import { ck, useCoverage, useEvidenceRequests, useFrameworks, useRequirements } from '../../api/control-queries';
import type { Coverage, CoverageStatus, EvidenceRequest, Requirement } from '../../api/models';
import { useMe } from '../../api/queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';
import { DocumentViewer, UploadButton } from '../evidence/EvidencePanel';

export function ComplianceLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/compliance', label: t('cmp.nav.frameworks'), end: true, show: p.can('COMPLIANCE', 'DISPLAY') },
    { to: '/compliance/evidence', label: t('cmp.nav.evidence'), show: true },
  ].filter((i) => i.show);
  return (
    <div className="area">
      <SubNav label={t('cmp.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

/** Frameworks in the catalog, with what each is and whether it is still in force (UCM-01). */
export function FrameworksPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const fw = useFrameworks();
  const [q, setQ] = useState('');
  const rows = (fw.data ?? []).filter((x) => `${x.code} ${x.name} ${x.jurisdiction ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const inForce = rows.filter((x) => x.status !== 'superseded');
  const repealed = rows.filter((x) => x.status === 'superseded');
  const card = (x: (typeof rows)[number]) => (
    <li key={x.id} className="fw">
      <Link to={`/compliance/frameworks/${x.id}`} className="fw__link">
        <span className="num muted">{x.code}</span>
        <b>{x.name}</b>
      </Link>
      <span className="t__sub">
        {[x.jurisdiction, t(`cmp.obligation.${x.obligationType.toLowerCase()}`, { defaultValue: x.obligationType }), t('cmp.requirementsN', { count: x.requirements })].filter(Boolean).join(' · ')}
      </span>
      {x.status === 'superseded' ? (
        <span className="fw__note">{t('cmp.superseded')}</span>
      ) : x.effectiveFrom && f.daysFromToday(x.effectiveFrom) > 0 ? (
        <span className="fw__note">{t('cmp.appliesFrom', { date: f.date(x.effectiveFrom) })}</span>
      ) : null}
      {x.checkedOn && <span className="t__sub">{t('cmp.checkedOn', { date: f.date(x.checkedOn) })}{x.reviewStatus === 'unreviewed' ? ` · ${t('cmp.notLegallyReviewed')}` : ''}</span>}
    </li>
  );
  return (
    <>
      <PageHeader title={t('cmp.frameworks')} intro={t('cmp.frameworksIntro')} />
      <div className="filters__row" style={{ padding: 0, border: 0, marginBottom: 16 }}>
        <TextField filter label={t('risk.search')} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('cmp.searchHint')} />
      </div>
      {fw.isPending ? (
        <Loading />
      ) : fw.isError ? (
        <ErrorState error={fw.error} onRetry={() => void fw.refetch()} />
      ) : rows.length === 0 ? (
        <Empty title={t('cmp.noFrameworks')} />
      ) : (
        <>
          <ul className="fws">{inForce.map(card)}</ul>
          {repealed.length > 0 && (
            <Section title={t('cmp.repealed')}>
              <ul className="fws">{repealed.map(card)}</ul>
            </Section>
          )}
        </>
      )}
    </>
  );
}

const STATUS_ORDER: CoverageStatus[] = ['gap', 'partial', 'covered_untested', 'covered', 'not_applicable'];

export function CoverageBar({ summary }: { summary: Coverage['summary'] }) {
  const { t } = useTranslation();
  const applicable = STATUS_ORDER.filter((s) => s !== 'not_applicable').reduce((n, s) => n + summary[s], 0);
  return (
    <div className="covbar">
      <div className="covbar__track" aria-hidden="true">
        {STATUS_ORDER.filter((s) => s !== 'not_applicable' && summary[s] > 0).map((s) => (
          <span key={s} className={`covbar__seg cov--${s}`} style={{ flexGrow: summary[s] }} />
        ))}
      </div>
      <ul className="covbar__legend">
        {STATUS_ORDER.map((s) => (
          <li key={s}>
            <span className={`dot cov--${s}`} aria-hidden="true" /> {t(`cmp.cov.${s}`)} <b className="num">{summary[s]}</b>
          </li>
        ))}
      </ul>
      <p className="visually-hidden">{t('cmp.coverageSummary', { covered: summary.covered, applicable, gaps: summary.gap })}</p>
    </div>
  );
}

function Applicability({ item, orgUnitId, onClose }: { item: Coverage['items'][number]; orgUnitId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [applicable, setApplicable] = useState(!item.applicable);
  const [rationale, setRationale] = useState('');
  const m = useApiMutation({
    fn: async () => data(await api.PUT('/v1/applicability', { body: { requirementId: item.requirementId, orgUnitId, applicable, rationale: rationale.trim() } })),
    invalidate: [ck.coverage],
    success: t('cmp.decided'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('cmp.applicabilityTitle', { ref: item.ref })} description={item.title} submitLabel={t('cmp.recordDecision')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => rationale.trim().length >= 10 && m.mutate(undefined)}>
      <fieldset className="checks">
        <legend>{t('cmp.appliesHere')}</legend>
        {[true, false].map((v) => (
          <label key={String(v)} className="check">
            <input type="radio" name="appl" checked={applicable === v} onChange={() => setApplicable(v)} />
            <span>{v ? t('cmp.applies') : t('cmp.doesNotApply')}</span>
          </label>
        ))}
      </fieldset>
      <TextAreaField label={t('risk.rationale')} required rows={3} minLength={10} maxLength={4000} hint={t('cmp.rationaleHint')} value={rationale} onChange={(e) => setRationale(e.target.value)} />
    </FormDialog>
  );
}

/** Builds a requirement outline: headings with their children, in catalog order. */
function outline(reqs: Requirement[]) {
  const kids = new Map<string | null, Requirement[]>();
  for (const r of reqs) kids.set(r.parentId, [...(kids.get(r.parentId) ?? []), r]);
  const out: { r: Requirement; depth: number; heading: boolean }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const r of kids.get(parent) ?? []) {
      out.push({ r, depth, heading: kids.has(r.id) });
      walk(r.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/**
 * One framework (UCM-01): its requirements in our own words, and coverage for a unit: which requirements apply
 * (by entity type or by a recorded decision), which controls meet them, and where the gaps are.
 */
export function FrameworkPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const me = useMe();
  const perms = usePermissions();
  const fws = useFrameworks();
  const reqs = useRequirements(id);
  const units = useOrgTree();
  const [params, setParams] = useSearchParams();
  const root = units.data?.find((u) => !u.parentId)?.id;
  const orgUnitId = params.get('unit') ?? me.data?.user.orgUnitId ?? root ?? '';
  const view = params.get('view') ?? 'coverage';
  const only = params.get('only') ?? 'applicable';
  const cov = useCoverage(id, orgUnitId || undefined);
  const [deciding, setDeciding] = useState<Coverage['items'][number] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const fw = fws.data?.find((x) => x.id === id);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const items = (cov.data?.items ?? []).filter((i) => only === 'all' || (only === 'applicable' ? i.status !== 'not_applicable' : i.status === only));
  const reqMap = useMemo(() => new Map((reqs.data ?? []).map((r) => [r.id, r])), [reqs.data]);
  const canDecide = perms.canAt('COMPLIANCE', 'CHANGE', orgUnitId);

  return (
    <>
      <PageHeader
        back={<Link to="/compliance">{t('cmp.frameworks')}</Link>}
        title={fw?.name ?? t('cmp.framework')}
        intro={
          fw && (
            <>
              <span className="num">{fw.code}</span>
              {fw.jurisdiction && ` · ${fw.jurisdiction}`}
              {fw.sourceUrl && (
                <>
                  {' · '}
                  <a href={fw.sourceUrl} target="_blank" rel="noreferrer noopener">
                    {t('cmp.source')}
                  </a>
                </>
              )}
            </>
          )
        }
      />
      {fw?.status === 'superseded' && <Banner tone="critical">{t('cmp.supersededBanner')}</Banner>}
      {fw?.notes && <p className="prose muted" style={{ marginBottom: 16 }}>{fw.notes}</p>}

      <div className="pills" role="group" aria-label={t('cmp.views')}>
        {['coverage', 'requirements'].map((v) => (
          <button key={v} type="button" className="pill" aria-pressed={view === v} onClick={() => set('view', v === 'coverage' ? '' : v)}>
            {t(`cmp.view.${v}`)}
          </button>
        ))}
      </div>

      {view === 'requirements' ? (
        reqs.isPending ? (
          <Loading />
        ) : reqs.isError ? (
          <ErrorState error={reqs.error} />
        ) : (
          <ol className="reqs">
            {outline(reqs.data).map(({ r, depth, heading }) => (
              <li key={r.id} className={heading ? 'reqs__heading' : undefined} style={{ paddingLeft: depth * 20 }}>
                <span className="num muted">{r.ref}</span> {heading ? <b>{r.title}</b> : r.title}
                {r.detail && !heading && <p className="reqs__detail">{r.detail}</p>}
                {r.licensedText && (
                  <details className="reqs__licensed">
                    <summary>{t('cmp.licensedText')}</summary>
                    <p>{r.licensedText}</p>
                    {r.licensedTextSource && <span className="t__sub">{r.licensedTextSource}</span>}
                  </details>
                )}
                {r.citation && <span className="t__sub">{r.citation}</span>}
              </li>
            ))}
          </ol>
        )
      ) : (
        <div className="panel filters">
          <div className="filters__row">
            <SelectField filter label={t('cmp.forUnit')} options={orgOptions(units.data)} value={orgUnitId} onChange={(e) => set('unit', e.target.value)} />
            <SelectField
              filter
              label={t('cmp.show')}
              options={[{ value: 'applicable', label: t('cmp.applicableOnly') }, ...STATUS_ORDER.map((s) => ({ value: s, label: t(`cmp.cov.${s}`) })), { value: 'all', label: t('cmp.everything') }]}
              value={only}
              onChange={(e) => set('only', e.target.value === 'applicable' ? '' : e.target.value)}
            />
          </div>
          {cov.isPending ? (
            <Loading />
          ) : cov.isError ? (
            <ErrorState error={cov.error} onRetry={() => void cov.refetch()} />
          ) : (
            <div style={{ padding: '16px' }}>
              <CoverageBar summary={cov.data.summary} />
              {items.length === 0 ? (
                only === 'applicable' && cov.data.summary.not_applicable > 0 ? (
                  <Empty title={t('cmp.noneApply')} body={t('cmp.noneApplyBody', { count: cov.data.summary.not_applicable })} />
                ) : (
                  <Empty title={t('cmp.nothingHere')} />
                )
              ) : (
                <ul className="plain cov-list">
                  {items.map((i) => {
                    const req = reqMap.get(i.requirementId);
                    return (
                      <li key={i.requirementId} className={`cov-item cov-item--${i.status}`}>
                        <div className="cov-item__head">
                          <span>
                            <span className="num muted">{i.ref}</span> <b>{i.title}</b>
                          </span>
                          <span className={`covtag cov--${i.status}`}>{t(`cmp.cov.${i.status}`)}</span>
                        </div>
                        <span className="t__sub">
                          {i.applicabilitySource === 'decision' ? t('cmp.byDecision', { rationale: i.rationale ?? '' }) : i.applicable ? t('cmp.byEntityType') : t('cmp.notMatched')}
                        </span>
                        {i.controls.length > 0 && (
                          <ul className="plain cov-controls">
                            {i.controls.map((c) => (
                              <li key={c.controlId}>
                                <Link to={`/controls/${c.controlId}`}>
                                  <span className="num muted">{c.controlNo}</span> {c.title}
                                </Link>{' '}
                                <span className="muted">
                                  ({t(`ctl.cov.${c.coverage}`).toLowerCase()}, {t(`ctl.eff.${c.effectiveness}`, { defaultValue: c.effectiveness }).toLowerCase()})
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="cov-item__actions">
                          {req?.detail && (
                            <button type="button" className="linkish" aria-expanded={open === i.requirementId} onClick={() => setOpen(open === i.requirementId ? null : i.requirementId)}>
                              {open === i.requirementId ? t('cmp.hideDetail') : t('cmp.showDetail')}
                            </button>
                          )}
                          {canDecide && (
                            <button type="button" className="linkish" onClick={() => setDeciding(i)}>
                              {i.applicable ? t('cmp.markNotApplicable') : t('cmp.markApplicable')}
                            </button>
                          )}
                        </div>
                        {open === i.requirementId && req?.detail && <p className="reqs__detail">{req.detail}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
      {deciding && <Applicability item={deciding} orgUnitId={orgUnitId} onClose={() => setDeciding(null)} />}
    </>
  );
}

/** Ask someone for evidence on a record by a date. They can't be asked by themselves; the API checks that too. */
export function RequestEvidence({ objectType, objectId, defaultAssignee, onClose }: { objectType: string; objectId: string; defaultAssignee?: string; onClose: () => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const names = usePeopleNames([defaultAssignee]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState<Person | null>(defaultAssignee && defaultAssignee !== me.data?.user.id ? { id: defaultAssignee, name: names(defaultAssignee), email: '', status: 'active' } : null);
  const [due, setDue] = useState('');
  const self = assignee?.id === me.data?.user.id;
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/evidence-requests', { body: { objectType: objectType as 'CONTROL', objectId, title: title.trim(), description: description.trim() || undefined, assigneeId: assignee!.id, dueDate: due } })),
    invalidate: [ck.requests],
    success: t('evidence.requested'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('evidence.requestTitle')} description={t('evidence.requestIntro')} submitLabel={t('evidence.sendRequest')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => title.trim().length >= 3 && assignee && !self && due && m.mutate(undefined)}>
      <TextField label={t('evidence.whatNeeded')} required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('evidence.whatNeededHint')} />
      <TextAreaField label={t('risk.description')} rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />
      <PersonPicker label={t('evidence.from')} required value={assignee} onChange={setAssignee} error={self ? t('evidence.notYourself') : undefined} />
      <TextField label={t('risk.dueDate')} type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
    </FormDialog>
  );
}

const objectLink = (type: string, id: string) => (type === 'CONTROL' ? `/controls/${id}` : type === 'CONTROL_TEST' ? `/controls/tests/${id}` : type === 'RISK' ? `/risks/${id}` : null);

function RequestRow({ r, mine }: { r: EvidenceRequest; mine: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const names = usePeopleNames([r.requestedBy, r.assigneeId]);
  const [viewing, setViewing] = useState(false);
  const [deciding, setDeciding] = useState<'accept' | 'reject' | null>(null);
  const [comment, setComment] = useState('');
  const [response, setResponse] = useState('');
  const submit = useApiMutation({
    fn: async (documentId: string) => data(await api.POST('/v1/evidence-requests/{id}/submit', { params: { path: { id: r.id } }, body: { documentId, response: response.trim() || undefined } })),
    invalidate: [ck.requests],
    success: t('evidence.submitted'),
  });
  const decide = useApiMutation({
    fn: async () => data(await api.POST('/v1/evidence-requests/{id}/decision', { params: { path: { id: r.id } }, body: { decision: deciding!, comment: comment.trim() || undefined } })),
    invalidate: [ck.requests],
    success: deciding === 'accept' ? t('evidence.accepted') : t('evidence.rejected'),
    onDone: () => setDeciding(null),
  });
  const link = objectLink(r.objectType, r.objectId);
  const waiting = r.status === 'open' || r.status === 'rejected';
  return (
    <li className={`req${r.overdue ? ' is-late' : ''}`}>
      <div className="req__head">
        <b>{r.title}</b>
        <span className={`reqstatus reqstatus--${r.status}`}>{t(`evidence.status.${r.status}`)}</span>
      </div>
      <span className="t__sub">
        {mine ? t('evidence.askedBy', { name: names(r.requestedBy) }) : t('evidence.askedOf', { name: names(r.assigneeId) })} ·{' '}
        {r.overdue ? <span className="late">{t('risk.overdueSince', { date: f.shortDate(r.dueDate) })}</span> : t('risk.dueOn', { date: f.shortDate(r.dueDate) })}
        {link && (
          <>
            {' · '}
            <Link to={link}>{t(`evidence.object.${r.objectType}`, { defaultValue: r.objectType })}</Link>
          </>
        )}
      </span>
      {r.description && <p className="req__text">{r.description}</p>}
      {r.response && <p className="req__text">“{r.response}”</p>}
      {submit.formError && <p className="field__error" role="alert">{submit.formError}</p>}
      <div className="req__actions">
        {r.documentId && (
          <Button size="small" variant="quiet" onClick={() => setViewing(true)}>
            {t('evidence.view')}
          </Button>
        )}
        {mine && waiting && (
          <>
            <TextField filter label={t('evidence.note')} value={response} onChange={(e) => setResponse(e.target.value)} maxLength={4000} />
            <UploadButton target={{ objectType: r.objectType, objectId: r.objectId }} label={t('evidence.uploadAndSubmit')} askTitle={false} onDone={(d) => submit.mutate(d.id)} />
          </>
        )}
        {!mine && r.status === 'submitted' && (
          <>
            <Button size="small" onClick={() => setDeciding('reject')}>
              {t('evidence.reject')}
            </Button>
            <Button size="small" variant="primary" onClick={() => setDeciding('accept')}>
              {t('evidence.accept')}
            </Button>
          </>
        )}
      </div>
      {viewing && r.documentId && <DocumentViewer id={r.documentId} onClose={() => setViewing(false)} />}
      <FormDialog
        open={!!deciding}
        title={deciding === 'accept' ? t('evidence.acceptTitle') : t('evidence.rejectTitle')}
        description={r.title}
        submitLabel={deciding === 'accept' ? t('evidence.accept') : t('evidence.reject')}
        busy={decide.isPending}
        error={decide.formError}
        onClose={() => setDeciding(null)}
        onSubmit={() => (deciding === 'accept' || comment.trim()) && decide.mutate(undefined)}
      >
        <TextAreaField label={t('risk.comment')} required={deciding === 'reject'} rows={3} maxLength={4000} hint={deciding === 'reject' ? t('evidence.rejectHint') : undefined} value={comment} onChange={(e) => setComment(e.target.value)} />
      </FormDialog>
    </li>
  );
}

/** Evidence requests (UCM-02): what I've been asked for, and what I asked others for. */
export function EvidenceRequestsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const list = useEvidenceRequests();
  const [show, setShow] = useState<'open' | 'all'>('open');
  const rows = (list.data ?? []).filter((r) => show === 'all' || r.status === 'open' || r.status === 'rejected' || r.status === 'submitted');
  const toMe = rows.filter((r) => r.assigneeId === me.data?.user.id);
  const byMe = rows.filter((r) => r.requestedBy === me.data?.user.id);
  const waiting = toMe.filter((r) => r.status === 'open' || r.status === 'rejected').length;
  const toCheck = byMe.filter((r) => r.status === 'submitted').length;
  return (
    <>
      <PageHeader title={t('evidence.requests')} intro={list.data ? t('evidence.requestsIntro', { waiting, check: toCheck }) : undefined} />
      <div className="pills" role="group" aria-label={t('risk.show')}>
        {(['open', 'all'] as const).map((s) => (
          <button key={s} type="button" className="pill" aria-pressed={show === s} onClick={() => setShow(s)}>
            {t(`evidence.show.${s}`)}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <>
          <Section title={t('evidence.askedOfMe')}>
            {toMe.length === 0 ? <Empty title={t('evidence.nothingAsked')} /> : <ul className="plain stack" style={{ gap: 12 }}>{toMe.map((r) => <RequestRow key={r.id} r={r} mine />)}</ul>}
          </Section>
          <Section title={t('evidence.iAsked')}>
            {byMe.length === 0 ? <Empty title={t('evidence.nothingRequested')} body={t('evidence.nothingRequestedBody')} /> : <ul className="plain stack" style={{ gap: 12 }}>{byMe.map((r) => <RequestRow key={r.id} r={r} mine={false} />)}</ul>}
          </Section>
        </>
      )}
    </>
  );
}


