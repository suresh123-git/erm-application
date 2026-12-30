import { useState } from 'react';
import { Link, Outlet, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api, data, ifMatch } from '../../api/client';
import { useOrgTree } from '../../api/admin-queries';
import { useControls } from '../../api/control-queries';
import {
  gk,
  useAuditEntity,
  useAuditFinding,
  useAuditPlan,
  useAuditPlans,
  useAuditReport,
  useEngagement,
  useEngagements,
  useGrantLog,
  useGrants,
  useUniverse,
  useWorkpaper,
} from '../../api/governance-queries';
import type {
  AccessGrant,
  AuditEntity,
  AuditEntityDetail,
  AuditFinding,
  AuditLinkType,
  AuditPlan,
  AuditPlanItem,
  AuditRating,
  Engagement,
  EngagementKind,
  EngagementStatus,
  EntityKind,
  ManagementResponse,
  Opinion,
  Workpaper,
  WorkpaperConclusion,
} from '../../api/models';
import { useMe } from '../../api/queries';
import { ObjectPicker, type Picked } from '../../forms/ObjectPicker';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Meter, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';
import { EvidencePanel } from '../evidence/EvidencePanel';
import { orgOptions } from '../admin/People';

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number, from = today()) => new Date(Date.parse(from) + n * 864e5).toISOString().slice(0, 10);
const KINDS: EntityKind[] = ['process', 'business_unit', 'application', 'vendor', 'regulation', 'project', 'other'];
const RATINGS: AuditRating[] = ['critical', 'high', 'medium', 'low'];
const OPINIONS: Opinion[] = ['satisfactory', 'needs_improvement', 'unsatisfactory'];
const CONCLUSIONS: WorkpaperConclusion[] = ['effective', 'exception', 'not_effective', 'not_tested'];
const LOCKED: EngagementStatus[] = ['issued', 'closed', 'cancelled'];
const LINK_TYPES: AuditLinkType[] = ['RISK', 'CONTROL', 'PROCESS', 'VENDOR', 'ASSET'];
const ENG_STATUSES: EngagementStatus[] = ['planning', 'fieldwork', 'reporting', 'issued', 'closed', 'cancelled'];

export function RatingChip({ rating }: { rating: AuditRating }) {
  const { t } = useTranslation();
  return <SeverityChip band={rating.toUpperCase()} label={t(`au.rating.${rating}`)} />;
}

export function OpinionChip({ opinion }: { opinion: Opinion | null }) {
  const { t } = useTranslation();
  if (!opinion) return <span className="muted">{t('au.noOpinion')}</span>;
  return <SeverityChip band={opinion === 'satisfactory' ? 'LOW' : opinion === 'needs_improvement' ? 'MEDIUM' : 'HIGH'} label={t(`au.opinion.${opinion}`)} />;
}

const linkTo = (type: AuditLinkType, id: string) =>
  ({ RISK: `/risks/${id}`, CONTROL: `/controls/${id}`, PROCESS: `/continuity/processes/${id}`, VENDOR: `/vendors/${id}`, ASSET: `/cyber/assets/${id}` })[type];

export function AuditLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/audit', label: t('au.nav.engagements'), end: true },
    ...(p.can('AUDIT', 'DISPLAY')
      ? [
          { to: '/audit/universe', label: t('au.nav.universe') },
          { to: '/audit/plans', label: t('au.nav.plans') },
        ]
      : []),
    ...(p.can('AUDIT', 'GRANT') ? [{ to: '/audit/access', label: t('au.nav.access') }] : []),
  ];
  return (
    <div className="area">
      <SubNav label={t('au.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- engagements

/** UAU-01: engagements, newest first, filtered by stage. */
export function EngagementsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const list = useEngagements({ status: status || undefined });
  const names = usePeopleNames((list.data ?? []).map((e) => e.leadId));
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title={t('au.engagementsTitle')}
        intro={t('au.engagementsIntro')}
        actions={
          perms.can('AUDIT', 'PLAN') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('au.newEngagement')}
            </Button>
          )
        }
      />
      <div className="pills" role="group" aria-label={t('au.stage')}>
        <button type="button" className="pill" aria-pressed={!status} onClick={() => setParams({}, { replace: true })}>
          {t('au.allStages')}
        </button>
        {ENG_STATUSES.map((s) => (
          <button key={s} type="button" className="pill" aria-pressed={status === s} onClick={() => setParams({ status: s }, { replace: true })}>
            {t(`au.status.${s}`)}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('au.noEngagements')} body={perms.can('AUDIT', 'PLAN') ? t('au.noEngagementsBody') : undefined} />
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('au.engagementsTitle')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '40%' }}>
                  {t('au.engagement')}
                </th>
                <th scope="col">{t('au.stage')}</th>
                <th scope="col">{t('au.dates')}</th>
                <th scope="col">{t('au.lead')}</th>
                <th scope="col">{t('au.opinionLabel')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link to={`/audit/engagements/${e.id}`} style={{ fontWeight: 600 }}>
                      {e.title}
                    </Link>
                    <span className="t__sub">
                      <span className="num">{e.engagementNo}</span> · {e.entityName} · {t(`au.kind.${e.kind}`)}
                    </span>
                  </td>
                  <td>{t(`au.status.${e.status}`)}</td>
                  <td className="num">{`${f.shortDate(e.plannedStart)} – ${f.shortDate(e.plannedEnd)}`}</td>
                  <td>{names(e.leadId)}</td>
                  <td>{e.status === 'issued' || e.status === 'closed' ? <OpinionChip opinion={e.opinion} /> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <EngagementDialog onClose={() => setCreating(false)} />}
    </>
  );
}

/** Plan an engagement for an entity, from the approved plan when there is one. */
function EngagementDialog({ entityId, planId, onClose }: { entityId?: string; planId?: string; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const universe = useUniverse();
  const plans = useAuditPlans();
  const approved = (plans.data ?? []).find((p) => p.status === 'approved' && (!planId || p.id === planId));
  const plan = useAuditPlan(approved?.id ?? '');
  const [v, setV] = useState({
    entityId: entityId ?? '',
    title: '',
    kind: 'assurance' as EngagementKind,
    scope: '',
    objectives: '',
    start: plusDays(14),
    end: plusDays(44),
    fromPlan: true,
  });
  const [lead, setLead] = useState<Person | null>(null);
  const [reviewer, setReviewer] = useState<Person | null>(null);
  const [problem, setProblem] = useState('');
  const inPlan = (plan.data?.items ?? []).some((i) => i.entityId === v.entityId);
  const entity = (universe.data ?? []).find((e) => e.id === v.entityId);
  const m = useApiMutation({
    fn: async () =>
      data<Engagement>(
        await api.POST('/v1/audit-engagements', {
          body: {
            title: v.title.trim() || `${entity?.name ?? ''} ${t('au.reviewSuffix')}`.trim(),
            kind: v.kind,
            entityId: v.entityId,
            planId: inPlan && v.fromPlan ? approved?.id : undefined,
            scope: v.scope.trim(),
            objectives: v.objectives.trim(),
            plannedStart: v.start,
            plannedEnd: v.end,
            leadId: lead!.id,
            reviewerId: reviewer!.id,
            team: [],
          },
        }),
      ),
    invalidate: [gk.engagements, gk.plans, gk.universe],
    success: t('au.engagementCreated'),
    onDone: (e) => {
      onClose();
      nav(`/audit/engagements/${e.id}`);
    },
  });
  const submit = () => {
    const p = !v.entityId
      ? t('field.required', { label: t('au.entity') })
      : v.scope.trim().length < 3
        ? t('field.required', { label: t('au.scope') })
        : v.objectives.trim().length < 3
          ? t('field.required', { label: t('au.objectives') })
          : !v.start || !v.end || v.end < v.start
            ? t('au.endBeforeStart')
            : !lead || !reviewer
              ? t('au.leadAndReviewer')
              : lead.id === reviewer.id
                ? t('au.leadNotReviewer')
                : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={t('au.newEngagement')}
      description={t('au.newEngagementIntro')}
      submitLabel={t('au.createEngagement')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <SelectField
        label={t('au.entity')}
        required
        placeholder={t('field.choose')}
        options={(universe.data ?? []).map((e) => ({ value: e.id, label: `${e.entityNo} ${e.name}` }))}
        value={v.entityId}
        onChange={(e) => setV({ ...v, entityId: e.target.value })}
      />
      {approved && v.entityId && (
        <CheckboxField
          label={inPlan ? t('au.partOfPlan', { plan: approved.periodLabel }) : t('au.notInPlan', { plan: approved.periodLabel })}
          checked={inPlan && v.fromPlan}
          disabled={!inPlan}
          onChange={(e) => setV({ ...v, fromPlan: e.target.checked })}
        />
      )}
      <TextField
        label={t('au.title')}
        value={v.title}
        maxLength={300}
        placeholder={entity ? `${entity.name} ${t('au.reviewSuffix')}` : undefined}
        onChange={(e) => setV({ ...v, title: e.target.value })}
      />
      <SelectField
        label={t('au.kindLabel')}
        required
        options={(['assurance', 'advisory', 'follow_up', 'regulatory'] as const).map((k) => ({ value: k, label: t(`au.kind.${k}`) }))}
        value={v.kind}
        onChange={(e) => setV({ ...v, kind: e.target.value as EngagementKind })}
      />
      <TextAreaField label={t('au.scope')} required rows={3} maxLength={10000} value={v.scope} onChange={(e) => setV({ ...v, scope: e.target.value })} />
      <TextAreaField label={t('au.objectives')} required rows={3} maxLength={10000} value={v.objectives} onChange={(e) => setV({ ...v, objectives: e.target.value })} />
      <div className="form-row">
        <TextField label={t('au.plannedStart')} type="date" required value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} />
        <TextField label={t('au.plannedEnd')} type="date" required value={v.end} min={v.start} onChange={(e) => setV({ ...v, end: e.target.value })} />
      </div>
      <PersonPicker label={t('au.lead')} required value={lead} onChange={setLead} hint={t('au.leadHint')} />
      <PersonPicker label={t('au.reviewer')} required value={reviewer} onChange={setReviewer} hint={t('au.reviewerHint')} exclude={lead ? [lead.id] : []} />
    </FormDialog>
  );
}

const NEXT: Partial<Record<EngagementStatus, 'fieldwork' | 'reporting'>> = { planning: 'fieldwork', fieldwork: 'reporting' };

/** UAU-01: one engagement: where it stands, what blocks the report, its workpapers and findings. */
export function EngagementPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const eq = useEngagement(id);
  const entityQ = useAuditEntity(perms.can('AUDIT', 'DISPLAY') ? (eq.data?.entityId ?? '') : '');
  const [dialog, setDialog] = useState<'workpaper' | 'finding' | 'issue' | 'cancel' | 'close' | null>(null);
  const [note, setNote] = useState('');
  const [issue, setIssue] = useState({ opinion: '' as Opinion | '', summary: '' });
  const inv = [gk.engagement(id), gk.engagements, gk.universe];
  const status = useApiMutation({
    fn: async (s: 'fieldwork' | 'reporting' | 'cancelled') =>
      data(await api.POST('/v1/audit-engagements/{id}/status', { params: { path: { id } }, body: { status: s, note: note.trim() || undefined } })),
    invalidate: inv,
    success: (_: unknown) => t('au.stageChanged'),
    onDone: () => setDialog(null),
  });
  const issueM = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/audit-engagements/{id}/issue', {
          params: { path: { id } },
          headers: ifMatch(eq.data!.version),
          body: { opinion: issue.opinion as Opinion, summary: issue.summary.trim() },
        }),
      ),
    invalidate: [...inv, gk.report(id), ['issues']],
    success: t('au.reportIssued'),
    onDone: () => setDialog(null),
  });
  const close = useApiMutation({
    fn: async () => data(await api.POST('/v1/audit-engagements/{id}/close', { params: { path: { id } } })),
    invalidate: [...inv, gk.grants],
    success: t('au.engagementClosed'),
    onDone: () => setDialog(null),
  });
  if (eq.isPending) return <Loading />;
  if (eq.isError) return <ErrorState error={eq.error} onRetry={() => void eq.refetch()} />;
  const e = eq.data;
  const myId = me.data?.user.id;
  const myRole = e.team.find((m) => m.userId === myId)?.role;
  const isLead = myId === e.leadId;
  const isReviewer = myId === e.reviewerId;
  const locked = LOCKED.includes(e.status);
  const canPlan = perms.canAt('AUDIT', 'PLAN', e.orgUnitId);
  const canExecute = !!myRole && perms.can('AUDIT', 'EXECUTE');
  const lead = e.team.find((m) => m.role === 'lead');
  const reviewer = e.team.find((m) => m.role === 'reviewer');
  const next = NEXT[e.status];
  const err = status.formError || close.formError;
  return (
    <>
      <PageHeader
        back={<Link to="/audit">{t('au.nav.engagements')}</Link>}
        title={e.title}
        intro={
          <>
            <span className="num">{e.engagementNo}</span> · {t(`au.kind.${e.kind}`)} · {t(`au.status.${e.status}`)} ·{' '}
            <Link to={`/audit/universe/${e.entityId}`}>{entityQ.data?.name ?? t('au.entityLink')}</Link>
          </>
        }
        actions={
          <>
            {isLead && next && (
              <Button variant="primary" busy={status.isPending} onClick={() => status.mutate(next)}>
                {t(`au.moveTo.${next}`)}
              </Button>
            )}
            {isLead && e.status === 'reporting' && (
              <Button busy={status.isPending} onClick={() => status.mutate('fieldwork')}>
                {t('au.backToFieldwork')}
              </Button>
            )}
            {isReviewer && e.status === 'reporting' && perms.can('AUDIT', 'REVIEW') && (
              <Button variant="primary" onClick={() => setDialog('issue')}>
                {t('au.issueReport')}
              </Button>
            )}
            {e.status === 'issued' && canPlan && (
              <Button variant="primary" onClick={() => setDialog('close')}>
                {t('au.closeEngagement')}
              </Button>
            )}
            <Link className="btn" to={`/audit/engagements/${e.id}/report`}>
              {e.issuedAt ? t('au.viewReport') : t('au.previewReport')}
            </Link>
            {!locked && canPlan && (
              <Button variant="quiet" onClick={() => setDialog('cancel')}>
                {t('au.cancelEngagement')}
              </Button>
            )}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {(e.status === 'fieldwork' || e.status === 'reporting') &&
        (e.readiness.ready ? (
          <Banner>{t('au.readyToIssue')}</Banner>
        ) : (
          <div className="panel readiness" role="region" aria-label={t('au.beforeReport')}>
            <h2 className="readiness__title">{t('au.beforeReport')}</h2>
            <ul>
              {e.readiness.blockers.map((b) => (
                <li key={b}>{blockerText(b, t)}</li>
              ))}
            </ul>
          </div>
        ))}
      <div className="assess">
        <Facts
          items={[
            [t('au.dates'), <span className="num">{`${f.date(e.plannedStart)} – ${f.date(e.plannedEnd)}`}</span>],
            [t('au.lead'), lead?.name ?? '—'],
            [t('au.reviewer'), reviewer?.name ?? '—'],
            [
              t('au.team'),
              e.team
                .filter((m) => m.role !== 'lead' && m.role !== 'reviewer')
                .map((m) => m.name)
                .join(', ') || t('au.noOtherMembers'),
            ],
            ...(e.issuedAt
              ? ([
                  [t('au.opinionLabel'), <OpinionChip opinion={e.opinion} />],
                  [t('au.issuedOn'), f.date(e.issuedAt)],
                ] as [string, React.ReactNode][])
              : []),
          ]}
        />
        <Section title={t('au.scope')}>
          <p className="prose">{e.scope}</p>
          <h3 className="sub-head">{t('au.objectives')}</h3>
          <p className="prose">{e.objectives}</p>
        </Section>
      </div>
      <Tabs
        label={e.title}
        tabs={[
          {
            id: 'workpapers',
            label: t('au.workpapersN', { count: e.workpapers.length }),
            content: (
              <Section
                title={t('au.workpapers')}
                actions={
                  canExecute &&
                  (e.status === 'planning' || e.status === 'fieldwork') && (
                    <Button size="small" onClick={() => setDialog('workpaper')}>
                      {t('au.addWorkpaper')}
                    </Button>
                  )
                }
              >
                {e.workpapers.length === 0 ? (
                  <p className="muted">{t('au.noWorkpapers')}</p>
                ) : (
                  <ul className="plain rows">
                    {e.workpapers.map((w) => (
                      <li key={w.id}>
                        <span>
                          <span className="num muted">{w.ref}</span> <Link to={`/audit/workpapers/${w.id}`}>{w.title}</Link>
                          <span className="t__sub">
                            {[t(`au.wpStatus.${w.status}`), w.conclusion && t(`au.conclusion.${w.conclusion}`), w.openNotes > 0 && t('au.openNotes', { count: w.openNotes })]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            ),
          },
          {
            id: 'findings',
            label: t('au.findingsN', { count: e.findings.filter((x) => x.status !== 'withdrawn').length }),
            content: (
              <Section
                title={t('au.findings')}
                actions={
                  canExecute &&
                  (e.status === 'fieldwork' || e.status === 'reporting') && (
                    <Button size="small" onClick={() => setDialog('finding')} disabled={e.workpapers.length === 0}>
                      {t('au.raiseFinding')}
                    </Button>
                  )
                }
              >
                {e.findings.length === 0 ? (
                  <p className="muted">{e.workpapers.length === 0 ? t('au.findingNeedsWorkpaper') : t('au.noFindings')}</p>
                ) : (
                  <ul className="plain rows">
                    {e.findings.map((x) => (
                      <li key={x.id}>
                        <span>
                          <span className="num muted">{x.findingNo}</span> <Link to={`/audit/findings/${x.id}`}>{x.title}</Link>
                          <span className="t__sub">
                            {[t(`au.findingStatus.${x.status}`), x.response && t(`au.response.${x.response}`), x.issueId && t('au.becameIssue')].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                        <RatingChip rating={x.rating} />
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            ),
          },
        ]}
      />
      {dialog === 'workpaper' && <WorkpaperDialog engagementId={e.id} onClose={() => setDialog(null)} />}
      {dialog === 'finding' && <FindingDialog engagement={e} onClose={() => setDialog(null)} />}
      {dialog === 'issue' && (
        <FormDialog
          open
          title={t('au.issueReport')}
          description={t('au.issueIntro')}
          submitLabel={t('au.issue')}
          busy={issueM.isPending}
          error={(!e.readiness.ready ? t('au.notReadyYet') : '') || issueM.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => e.readiness.ready && issue.opinion && issue.summary.trim().length >= 3 && issueM.mutate(undefined)}
        >
          <SelectField
            label={t('au.opinionLabel')}
            required
            placeholder={t('field.choose')}
            options={OPINIONS.map((o) => ({ value: o, label: t(`au.opinion.${o}`) }))}
            value={issue.opinion}
            onChange={(ev) => setIssue({ ...issue, opinion: ev.target.value as Opinion })}
          />
          <TextAreaField
            label={t('au.summary')}
            required
            rows={6}
            maxLength={20000}
            value={issue.summary}
            onChange={(ev) => setIssue({ ...issue, summary: ev.target.value })}
            hint={t('au.summaryHint')}
          />
        </FormDialog>
      )}
      {dialog === 'cancel' && (
        <FormDialog
          open
          danger
          title={t('au.cancelEngagement')}
          description={t('au.cancelIntro')}
          submitLabel={t('au.cancelEngagement')}
          busy={status.isPending}
          error={status.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => note.trim().length >= 5 && status.mutate('cancelled')}
        >
          <TextAreaField label={t('au.reason')} required rows={3} maxLength={2000} value={note} onChange={(ev) => setNote(ev.target.value)} />
        </FormDialog>
      )}
      {dialog === 'close' && (
        <FormDialog
          open
          title={t('au.closeEngagement')}
          description={t('au.closeIntro')}
          submitLabel={t('au.closeEngagement')}
          busy={close.isPending}
          error={close.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => close.mutate(undefined)}
        >
          <p className="muted">{t('au.closeAccess')}</p>
        </FormDialog>
      )}
    </>
  );
}

/** The API explains what blocks a report in English; these keep the screen in the person's language. */
function blockerText(b: string, t: TFunction) {
  const n = Number(b.match(/^(\d+)/)?.[1] ?? 0);
  if (b === 'No workpapers') return t('au.blocker.noWorkpapers');
  if (b.includes('not signed off')) return t('au.blocker.notReviewed', { count: n });
  if (b.includes('review note')) return t('au.blocker.openNotes', { count: n });
  if (b.includes('still in draft')) return t('au.blocker.drafts', { count: n });
  if (b.includes('awaiting management')) return t('au.blocker.awaiting', { count: n });
  return b;
}

// ---------------------------------------------------------------- workpapers

function WorkpaperDialog({ engagementId, onClose }: { engagementId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const controls = useControls();
  const [v, setV] = useState({ ref: '', title: '', procedure: '', controlId: '' });
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async () =>
      data<Workpaper>(
        await api.POST('/v1/audit-engagements/{id}/workpapers', {
          params: { path: { id: engagementId } },
          body: { ref: v.ref.trim(), title: v.title.trim(), procedure: v.procedure.trim(), controlId: v.controlId || undefined },
        }),
      ),
    invalidate: [gk.engagement(engagementId)],
    success: t('au.workpaperAdded'),
    onDone: (w) => {
      onClose();
      nav(`/audit/workpapers/${w.id}`);
    },
  });
  const submit = () => {
    const p = !/^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/.test(v.ref.trim())
      ? t('au.refFormat')
      : v.title.trim().length < 3
        ? t('field.required', { label: t('au.title') })
        : v.procedure.trim().length < 3
          ? t('field.required', { label: t('au.procedure') })
          : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={t('au.addWorkpaper')}
      description={t('au.addWorkpaperIntro')}
      submitLabel={t('au.addWorkpaper')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="form-row">
        <TextField label={t('au.ref')} required maxLength={20} value={v.ref} placeholder="WP-03" onChange={(e) => setV({ ...v, ref: e.target.value })} hint={t('au.refHint')} />
        <SelectField
          label={t('au.control')}
          placeholder={t('au.noControl')}
          options={(controls.data ?? []).map((c) => ({ value: c.id, label: `${c.controlNo} ${c.title}` }))}
          value={v.controlId}
          onChange={(e) => setV({ ...v, controlId: e.target.value })}
        />
      </div>
      <TextField label={t('au.title')} required maxLength={300} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
      <TextAreaField label={t('au.procedure')} required rows={4} maxLength={10000} value={v.procedure} onChange={(e) => setV({ ...v, procedure: e.target.value })} hint={t('au.procedureHint')} />
    </FormDialog>
  );
}

/** What a workpaper still needs before it can be signed as prepared: mirrors the API's checks. */
export function prepareProblems(w: Pick<Workpaper, 'results' | 'conclusion' | 'reviewNotes'>, t: TFunction) {
  const p: string[] = [];
  if (!w.results?.trim()) p.push(t('au.needResults'));
  if (!w.conclusion) p.push(t('au.needConclusion'));
  if (w.reviewNotes.some((n) => !n.response && !n.clearedAt)) p.push(t('au.needNoteAnswers'));
  return p;
}

/** UAU-02: a workpaper, with preparer and reviewer sign-offs and review notes. */
export function WorkpaperPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const wq = useWorkpaper(id);
  const eq = useEngagement(wq.data?.engagementId ?? '');
  const names = usePeopleNames([wq.data?.preparerId, wq.data?.reviewerId, ...(wq.data?.reviewNotes ?? []).map((n) => n.raisedBy)]);
  const [edit, setEdit] = useState<{ sampleSize: string; exceptions: string; results: string; conclusion: string } | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const inv = [gk.workpaper(id), gk.engagement(wq.data?.engagementId ?? '')];
  const save = useApiMutation({
    fn: async () =>
      data(
        await api.PATCH('/v1/audit-workpapers/{id}', {
          params: { path: { id } },
          headers: ifMatch(wq.data!.version),
          body: {
            sampleSize: edit!.sampleSize === '' ? undefined : Number(edit!.sampleSize),
            exceptions: edit!.exceptions === '' ? undefined : Number(edit!.exceptions),
            results: edit!.results.trim() || undefined,
            conclusion: (edit!.conclusion || undefined) as WorkpaperConclusion | undefined,
          },
        }),
      ),
    invalidate: inv,
    success: t('au.workpaperSaved'),
    onDone: () => setEdit(null),
  });
  const prepare = useApiMutation({ fn: async () => data(await api.POST('/v1/audit-workpapers/{id}/prepare', { params: { path: { id } } })), invalidate: inv, success: t('au.signedPrepared') });
  const signOff = useApiMutation({ fn: async () => data(await api.POST('/v1/audit-workpapers/{id}/sign-off', { params: { path: { id } } })), invalidate: inv, success: t('au.signedOff') });
  const raise = useApiMutation({
    fn: async () => data(await api.POST('/v1/audit-workpapers/{id}/review-notes', { params: { path: { id } }, body: { note: note.trim() } })),
    invalidate: inv,
    success: t('au.noteRaised'),
    onDone: () => {
      setNoteOpen(false);
      setNote('');
    },
  });
  const answer = useApiMutation({
    fn: async (noteId: string) => data(await api.POST('/v1/audit-workpapers/{id}/review-notes/{noteId}/response', { params: { path: { id, noteId } }, body: { response: answers[noteId]!.trim() } })),
    invalidate: inv,
    success: t('au.noteAnswered'),
  });
  if (wq.isPending) return <Loading />;
  if (wq.isError) return <ErrorState error={wq.error} onRetry={() => void wq.refetch()} />;
  const w = wq.data;
  const e = eq.data;
  const myId = me.data?.user.id;
  const locked = e ? LOCKED.includes(e.status) : false;
  const isPreparer = myId === w.preparerId;
  const myRole = e?.team.find((m) => m.userId === myId)?.role;
  const canReview = !isPreparer && (myRole === 'reviewer' || myRole === 'lead') && perms.can('AUDIT', 'REVIEW') && !locked;
  const canEdit = isPreparer && w.status === 'draft' && !locked;
  const open = w.reviewNotes.filter((n) => !n.clearedAt);
  const unanswered = open.filter((n) => !n.response);
  const err = prepare.formError || signOff.formError || answer.formError || problem;
  return (
    <>
      <PageHeader
        back={e ? <Link to={`/audit/engagements/${e.id}`}>{e.title}</Link> : <Link to="/audit">{t('au.nav.engagements')}</Link>}
        title={`${w.ref} ${w.title}`}
        intro={
          <>
            {t(`au.wpStatus.${w.status}`)} · {t('au.preparedByName', { name: names(w.preparerId) })}
            {w.reviewedAt && ` · ${t('au.reviewedByOn', { name: names(w.reviewerId), date: f.date(w.reviewedAt) })}`}
          </>
        }
        actions={
          <>
            {canEdit && !edit && (
              <>
                <Button
                  onClick={() =>
                    setEdit({
                      sampleSize: w.sampleSize === null ? '' : String(w.sampleSize),
                      exceptions: w.exceptions === null ? '' : String(w.exceptions),
                      results: w.results ?? '',
                      conclusion: w.conclusion ?? '',
                    })
                  }
                >
                  {t('au.recordResults')}
                </Button>
                <Button
                  variant="primary"
                  busy={prepare.isPending}
                  onClick={() => {
                    const p = prepareProblems(w, t);
                    setProblem(p.join(' '));
                    if (!p.length) prepare.mutate(undefined);
                  }}
                >
                  {t('au.signAsPrepared')}
                </Button>
              </>
            )}
            {canReview && w.status !== 'reviewed' && <Button onClick={() => setNoteOpen(true)}>{t('au.sendBackWithNote')}</Button>}
            {canReview && w.status === 'prepared' && (
              <Button variant="primary" busy={signOff.isPending} onClick={() => signOff.mutate(undefined)}>
                {t('au.signOff')}
              </Button>
            )}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {isPreparer && unanswered.length > 0 && !locked && <Banner>{t('au.answerNotesFirst', { count: unanswered.length })}</Banner>}
      {myId === w.preparerId && w.status === 'prepared' && <Banner>{t('au.waitingForReviewer')}</Banner>}
      <div className="assess">
        <Facts
          items={[
            [t('au.sample'), w.sampleSize === null ? '—' : <span className="num">{w.sampleSize}</span>],
            [t('au.exceptions'), w.exceptions === null ? '—' : <span className="num">{w.exceptions}</span>],
            [t('au.conclusionLabel'), w.conclusion ? t(`au.conclusion.${w.conclusion}`) : '—'],
            [t('au.preparedOn'), w.preparedAt ? f.date(w.preparedAt) : '—'],
            ...(w.controlId ? ([[t('au.control'), <Link to={`/controls/${w.controlId}`}>{t('au.openControl')}</Link>]] as [string, React.ReactNode][]) : []),
          ]}
        />
        <Section title={t('au.procedure')}>
          <p className="prose">{w.procedure}</p>
        </Section>
      </div>
      <Section title={t('au.results')}>
        {edit ? (
          <form
            noValidate
            className="stack"
            onSubmit={(ev) => {
              ev.preventDefault();
              const s = edit.sampleSize === '' ? null : Number(edit.sampleSize);
              const x = edit.exceptions === '' ? null : Number(edit.exceptions);
              const p = s !== null && x !== null && x > s ? t('au.exceptionsOverSample') : edit.results.trim() && edit.results.trim().length < 3 ? t('au.resultsShort') : '';
              setProblem(p);
              if (!p) save.mutate(undefined);
            }}
          >
            {save.formError && <Banner tone="critical">{save.formError}</Banner>}
            <div className="form-row">
              <TextField label={t('au.sample')} type="number" min={0} value={edit.sampleSize} onChange={(ev) => setEdit({ ...edit, sampleSize: ev.target.value })} hint={t('au.sampleHint')} />
              <TextField label={t('au.exceptions')} type="number" min={0} value={edit.exceptions} onChange={(ev) => setEdit({ ...edit, exceptions: ev.target.value })} />
            </div>
            <TextAreaField label={t('au.results')} rows={6} maxLength={20000} value={edit.results} onChange={(ev) => setEdit({ ...edit, results: ev.target.value })} hint={t('au.resultsHint')} />
            <SelectField
              label={t('au.conclusionLabel')}
              placeholder={t('field.choose')}
              options={CONCLUSIONS.map((c) => ({ value: c, label: t(`au.conclusion.${c}`) }))}
              value={edit.conclusion}
              onChange={(ev) => setEdit({ ...edit, conclusion: ev.target.value })}
            />
            <div className="form-actions">
              <Button type="submit" variant="primary" busy={save.isPending}>
                {t('au.saveResults')}
              </Button>
              <Button type="button" onClick={() => setEdit(null)}>
                {t('au.cancel')}
              </Button>
            </div>
          </form>
        ) : w.results ? (
          <p className="prose">{w.results}</p>
        ) : (
          <p className="muted">{t('au.noResults')}</p>
        )}
      </Section>
      <Section title={t('au.reviewNotes')}>
        {w.reviewNotes.length === 0 ? (
          <p className="muted">{t('au.noNotes')}</p>
        ) : (
          <ul className="plain notes">
            {w.reviewNotes.map((n) => (
              <li key={n.id} className="note">
                <p className="note__text">{n.note}</p>
                <p className="t__sub">
                  {t('au.raisedByOn', { name: names(n.raisedBy), date: f.date(n.raisedAt) })}
                  {n.clearedAt ? ` · ${t('au.cleared')}` : n.response ? ` · ${t('au.answered')}` : ` · ${t('au.waitingForAnswer')}`}
                </p>
                {n.response && <p className="note__answer">{n.response}</p>}
                {!n.response && !n.clearedAt && isPreparer && !locked && (
                  <form
                    noValidate
                    className="note__form"
                    onSubmit={(ev) => {
                      ev.preventDefault();
                      if ((answers[n.id] ?? '').trim().length >= 3) answer.mutate(n.id);
                    }}
                  >
                    <TextAreaField label={t('au.yourAnswer')} required rows={2} maxLength={4000} value={answers[n.id] ?? ''} onChange={(ev) => setAnswers({ ...answers, [n.id]: ev.target.value })} />
                    <Button type="submit" size="small" busy={answer.isPending && answer.variables === n.id}>
                      {t('au.answerNote')}
                    </Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <EvidencePanel objectType="AUDIT_WORKPAPER" objectId={w.id} canUpload={isPreparer && !locked} />
      {noteOpen && (
        <FormDialog
          open
          title={t('au.sendBackWithNote')}
          description={t('au.noteIntro')}
          submitLabel={t('au.sendBack')}
          busy={raise.isPending}
          error={raise.formError}
          onClose={() => setNoteOpen(false)}
          onSubmit={() => note.trim().length >= 3 && raise.mutate(undefined)}
        >
          <TextAreaField label={t('au.note')} required rows={4} maxLength={4000} value={note} onChange={(ev) => setNote(ev.target.value)} />
        </FormDialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- findings

function FindingDialog({ engagement, finding, onClose }: { engagement: Pick<Engagement, 'id' | 'workpapers'>; finding?: AuditFinding; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const names = usePeopleNames([finding?.responderId]);
  const [v, setV] = useState({
    title: finding?.title ?? '',
    rating: (finding?.rating ?? '') as AuditRating | '',
    condition: finding?.condition ?? '',
    criteria: finding?.criteria ?? '',
    cause: finding?.cause ?? '',
    effect: finding?.effect ?? '',
    recommendation: finding?.recommendation ?? '',
    workpaperIds: finding?.workpaperIds ?? [],
  });
  const [responder, setResponder] = useState<Person | null>(finding ? { id: finding.responderId, name: names(finding.responderId), email: '', status: 'active' } : null);
  const [problem, setProblem] = useState('');
  const body = {
    title: v.title.trim(),
    rating: v.rating as AuditRating,
    condition: v.condition.trim(),
    criteria: v.criteria.trim(),
    cause: v.cause.trim() || undefined,
    effect: v.effect.trim(),
    recommendation: v.recommendation.trim(),
    workpaperIds: v.workpaperIds,
    responderId: responder?.id,
  };
  const m = useApiMutation({
    fn: async () =>
      finding
        ? data<AuditFinding>(await api.PATCH('/v1/audit-findings/{id}', { params: { path: { id: finding.id } }, headers: ifMatch(finding.version), body }))
        : data<AuditFinding>(await api.POST('/v1/audit-engagements/{id}/findings', { params: { path: { id: engagement.id } }, body })),
    invalidate: [gk.engagement(engagement.id), ...(finding ? [gk.finding(finding.id)] : [])],
    success: finding ? t('au.findingSaved') : t('au.findingRaised'),
    onDone: (x) => {
      onClose();
      if (!finding) nav(`/audit/findings/${x.id}`);
    },
  });
  const submit = () => {
    const missing = (
      [
        ['title', t('au.title'), 5],
        ['condition', t('au.condition'), 3],
        ['criteria', t('au.criteria'), 3],
        ['effect', t('au.effect'), 3],
        ['recommendation', t('au.recommendation'), 3],
      ] as const
    ).find(([k, , min]) => v[k].trim().length < min);
    const p = missing
      ? t('field.required', { label: missing[1] })
      : !v.rating
        ? t('field.required', { label: t('au.ratingLabel') })
        : v.cause.trim() && v.cause.trim().length < 3
          ? t('au.causeShort')
          : v.workpaperIds.length === 0
            ? t('au.needWorkpaper')
            : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  const toggle = (wid: string, on: boolean) => setV({ ...v, workpaperIds: on ? [...v.workpaperIds, wid] : v.workpaperIds.filter((x) => x !== wid) });
  return (
    <FormDialog
      open
      title={finding ? t('au.editFinding') : t('au.raiseFinding')}
      description={finding ? undefined : t('au.raiseFindingIntro')}
      submitLabel={finding ? t('au.saveFinding') : t('au.raiseFinding')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('au.title')} required maxLength={300} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
      <SelectField
        label={t('au.ratingLabel')}
        required
        placeholder={t('field.choose')}
        options={RATINGS.map((r) => ({ value: r, label: t(`au.rating.${r}`) }))}
        value={v.rating}
        onChange={(e) => setV({ ...v, rating: e.target.value as AuditRating })}
      />
      <TextAreaField label={t('au.condition')} required rows={3} maxLength={10000} value={v.condition} onChange={(e) => setV({ ...v, condition: e.target.value })} hint={t('au.conditionHint')} />
      <TextAreaField label={t('au.criteria')} required rows={2} maxLength={10000} value={v.criteria} onChange={(e) => setV({ ...v, criteria: e.target.value })} hint={t('au.criteriaHint')} />
      <TextAreaField label={t('au.cause')} rows={2} maxLength={10000} value={v.cause} onChange={(e) => setV({ ...v, cause: e.target.value })} />
      <TextAreaField label={t('au.effect')} required rows={2} maxLength={10000} value={v.effect} onChange={(e) => setV({ ...v, effect: e.target.value })} />
      <TextAreaField label={t('au.recommendation')} required rows={2} maxLength={10000} value={v.recommendation} onChange={(e) => setV({ ...v, recommendation: e.target.value })} />
      <fieldset className="checks">
        <legend>{t('au.basedOn')}</legend>
        {engagement.workpapers.map((w) => (
          <CheckboxField key={w.id} label={`${w.ref} ${w.title}`} checked={v.workpaperIds.includes(w.id)} onChange={(e) => toggle(w.id, e.target.checked)} />
        ))}
      </fieldset>
      <PersonPicker label={t('au.responder')} value={responder} onChange={setResponder} hint={t('au.responderHint')} />
    </FormDialog>
  );
}

/** What a management response still needs: mirrors the API's rule that agreed findings need a plan, owner and date. */
export function responseProblems(r: { response: ManagementResponse | ''; text: string; actionPlan: string; ownerId: string | null; targetDate: string }, t: TFunction) {
  const p: string[] = [];
  if (!r.response) p.push(t('au.chooseResponse'));
  if (r.text.trim().length < 3) p.push(t('au.explainResponse'));
  if (r.response && r.response !== 'disagree') {
    if (r.actionPlan.trim().length < 3) p.push(t('au.needActionPlan'));
    if (!r.ownerId) p.push(t('au.needActionOwner'));
    if (!r.targetDate) p.push(t('au.needTargetDate'));
    else if (r.targetDate <= today()) p.push(t('au.targetInFuture'));
  }
  return p;
}

/** UAU-02: a finding, with management's response; the named responder answers it here. */
export function AuditFindingPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const perms = usePermissions();
  const fq = useAuditFinding(id);
  // The person asked to respond sees the finding but not the engagement, so only auditors load it.
  const eq = useEngagement(perms.can('AUDIT', 'DISPLAY') ? (fq.data?.engagementId ?? '') : '');
  const names = usePeopleNames([fq.data?.responderId, fq.data?.actionOwnerId, fq.data?.createdBy]);
  const [dialog, setDialog] = useState<'edit' | 'ask' | 'reopen' | 'withdraw' | null>(null);
  const [days, setDays] = useState('14');
  const [reason, setReason] = useState('');
  const [r, setR] = useState({ response: '' as ManagementResponse | '', text: '', actionPlan: '', targetDate: plusDays(60) });
  const [owner, setOwner] = useState<Person | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const inv = [gk.finding(id), gk.engagement(fq.data?.engagementId ?? ''), gk.myFindings];
  const ask = useApiMutation({
    fn: async () => data(await api.POST('/v1/audit-findings/{id}/request-response', { params: { path: { id } }, body: { respondInDays: Number(days) } })),
    invalidate: inv,
    success: t('au.responseRequested'),
    onDone: () => setDialog(null),
  });
  const reopen = useApiMutation({
    fn: async () => data(await api.POST('/v1/audit-findings/{id}/reopen-response', { params: { path: { id } }, body: { reason: reason.trim() } })),
    invalidate: inv,
    success: t('au.responseReopened'),
    onDone: () => setDialog(null),
  });
  const withdraw = useApiMutation({
    fn: async () => data(await api.POST('/v1/audit-findings/{id}/withdraw', { params: { path: { id } }, body: { reason: reason.trim() } })),
    invalidate: inv,
    success: t('au.findingWithdrawn'),
    onDone: () => setDialog(null),
  });
  const respond = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/audit-findings/{id}/response', {
          params: { path: { id } },
          headers: ifMatch(fq.data!.version),
          body: {
            response: r.response as ManagementResponse,
            text: r.text.trim(),
            ...(r.response !== 'disagree' ? { actionPlan: r.actionPlan.trim(), actionOwnerId: owner?.id, targetDate: r.targetDate } : {}),
          },
        }),
      ),
    invalidate: inv,
    success: t('au.responseSent'),
  });
  if (fq.isPending) return <Loading />;
  if (fq.isError) return <ErrorState error={fq.error} onRetry={() => void fq.refetch()} />;
  const x = fq.data;
  const e = eq.data;
  const myId = me.data?.user.id;
  const isResponder = myId === x.responderId;
  const team = !!e?.team.some((m) => m.userId === myId);
  const locked = e ? LOCKED.includes(e.status) : true;
  const err = ask.formError || reopen.formError || withdraw.formError;
  return (
    <>
      <PageHeader
        back={e ? <Link to={`/audit/engagements/${e.id}`}>{e.title}</Link> : isResponder ? <Link to="/work?tab=governance">{t('nav.myWork')}</Link> : undefined}
        title={x.title}
        intro={
          <>
            <span className="num">{x.findingNo}</span> · <RatingChip rating={x.rating} /> · {t(`au.findingStatus.${x.status}`)}
          </>
        }
        actions={
          team &&
          !locked &&
          x.status !== 'withdrawn' && (
            <>
              {x.status === 'draft' && (
                <>
                  <Button onClick={() => setDialog('edit')}>{t('au.editFinding')}</Button>
                  <Button variant="primary" onClick={() => setDialog('ask')}>
                    {t('au.askForResponse')}
                  </Button>
                </>
              )}
              {x.status === 'responded' && <Button onClick={() => setDialog('reopen')}>{t('au.reopenResponse')}</Button>}
              <Button variant="quiet" onClick={() => setDialog('withdraw')}>
                {t('au.withdraw')}
              </Button>
            </>
          )
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {x.status === 'withdrawn' && <Banner>{t('au.withdrawnNote')}</Banner>}
      {x.issueId && <Banner action={<Link to={`/events/issues/${x.issueId}`}>{t('au.openIssue')}</Link>}>{t('au.issueRaised')}</Banner>}
      <dl className="finding-5c">
        {(['condition', 'criteria', 'cause', 'effect', 'recommendation'] as const).map((k) =>
          x[k] ? (
            <div key={k}>
              <dt>{t(`au.${k}`)}</dt>
              <dd className="prose">{x[k]}</dd>
            </div>
          ) : null,
        )}
      </dl>
      {e && (
        <Section title={t('au.basedOn')}>
          <ul className="plain">
            {e.workpapers
              .filter((w) => x.workpaperIds.includes(w.id))
              .map((w) => (
                <li key={w.id}>
                  <span className="num muted">{w.ref}</span> <Link to={`/audit/workpapers/${w.id}`}>{w.title}</Link>
                </li>
              ))}
          </ul>
        </Section>
      )}
      <Section title={t('au.managementResponse')}>
        {x.status === 'responded' || x.respondedAt ? (
          <>
            <Facts
              items={[
                [t('au.responseLabel'), x.response ? t(`au.response.${x.response}`) : '—'],
                [t('au.respondedBy'), x.respondedAt ? t('au.nameOnDate', { name: names(x.responderId), date: f.date(x.respondedAt) }) : '—'],
                ...(x.response !== 'disagree'
                  ? ([
                      [t('au.actionOwner'), names(x.actionOwnerId)],
                      [t('au.targetDate'), x.targetDate ? f.date(x.targetDate) : '—'],
                    ] as [string, string][])
                  : []),
              ]}
            />
            {x.responseText && <p className="prose">{x.responseText}</p>}
            {x.actionPlan && (
              <>
                <h3 className="sub-head">{t('au.actionPlan')}</h3>
                <p className="prose">{x.actionPlan}</p>
              </>
            )}
            {x.response === 'disagree' && <p className="muted">{t('au.disagreeNote')}</p>}
            {x.status === 'awaiting_response' && <Banner>{t('au.reopenedForResponse')}</Banner>}
          </>
        ) : x.status === 'awaiting_response' && isResponder ? (
          <form
            noValidate
            className="stack"
            onSubmit={(ev) => {
              ev.preventDefault();
              const p = responseProblems({ ...r, ownerId: owner?.id ?? null }, t);
              setProblems(p);
              if (!p.length) respond.mutate(undefined);
            }}
          >
            <p className="muted">{t('au.respondIntro')}</p>
            {(problems.length > 0 || respond.formError) && <Banner tone="critical">{[...problems, respond.formError].filter(Boolean).join(' ')}</Banner>}
            <fieldset className="checks">
              <legend>{t('au.responseLabel')}</legend>
              {(['agree', 'partially_agree', 'disagree'] as const).map((k) => (
                <label key={k} className="radio">
                  <input type="radio" name="response" value={k} checked={r.response === k} onChange={() => setR({ ...r, response: k })} />
                  {t(`au.response.${k}`)}
                </label>
              ))}
            </fieldset>
            <TextAreaField label={t('au.responseText')} required rows={4} maxLength={10000} value={r.text} onChange={(ev) => setR({ ...r, text: ev.target.value })} />
            {r.response && r.response !== 'disagree' && (
              <>
                <TextAreaField
                  label={t('au.actionPlan')}
                  required
                  rows={3}
                  maxLength={10000}
                  value={r.actionPlan}
                  onChange={(ev) => setR({ ...r, actionPlan: ev.target.value })}
                  hint={t('au.actionPlanHint')}
                />
                <div className="form-row">
                  <PersonPicker label={t('au.actionOwner')} required value={owner} onChange={setOwner} />
                  <TextField label={t('au.targetDate')} type="date" required min={plusDays(1)} value={r.targetDate} onChange={(ev) => setR({ ...r, targetDate: ev.target.value })} />
                </div>
              </>
            )}
            {r.response === 'disagree' && <p className="muted">{t('au.disagreeHint')}</p>}
            <div className="form-actions">
              <Button type="submit" variant="primary" busy={respond.isPending}>
                {t('au.sendResponse')}
              </Button>
            </div>
          </form>
        ) : x.status === 'awaiting_response' ? (
          <p className="muted">{t('au.waitingForResponse', { name: names(x.responderId) })}</p>
        ) : (
          <p className="muted">{t('au.notAskedYet', { name: names(x.responderId) })}</p>
        )}
      </Section>
      {dialog === 'edit' && e && <FindingDialog engagement={e} finding={x} onClose={() => setDialog(null)} />}
      {dialog === 'ask' && (
        <FormDialog
          open
          title={t('au.askForResponse')}
          description={t('au.askIntro', { name: names(x.responderId) })}
          submitLabel={t('au.ask')}
          busy={ask.isPending}
          error={ask.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => ask.mutate(undefined)}
        >
          <TextField label={t('au.respondWithin')} type="number" min={1} max={60} required value={days} onChange={(ev) => setDays(ev.target.value)} hint={t('au.respondWithinHint')} />
        </FormDialog>
      )}
      {(dialog === 'reopen' || dialog === 'withdraw') && (
        <FormDialog
          open
          danger={dialog === 'withdraw'}
          title={dialog === 'reopen' ? t('au.reopenResponse') : t('au.withdraw')}
          description={dialog === 'reopen' ? t('au.reopenIntro') : t('au.withdrawIntro')}
          submitLabel={dialog === 'reopen' ? t('au.reopen') : t('au.withdraw')}
          busy={reopen.isPending || withdraw.isPending}
          error={(dialog === 'reopen' ? reopen : withdraw).formError}
          onClose={() => setDialog(null)}
          onSubmit={() => reason.trim().length >= 5 && (dialog === 'reopen' ? reopen : withdraw).mutate(undefined)}
        >
          <TextAreaField label={t('au.reason')} required rows={3} maxLength={2000} value={reason} onChange={(ev) => setReason(ev.target.value)} hint={t('au.reasonHint')} />
        </FormDialog>
      )}
    </>
  );
}

/** The report as it will read (or as it was issued), ready to print. */
export function AuditReportPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const rq = useAuditReport(id);
  const eq = useEngagement(id);
  if (rq.isPending) return <Loading />;
  if (rq.isError) return <ErrorState error={rq.error} onRetry={() => void rq.refetch()} />;
  const r = rq.data;
  return (
    <article className="report">
      <PageHeader
        back={<Link to={`/audit/engagements/${id}`}>{r.title}</Link>}
        title={t('au.reportTitle', { title: r.title })}
        intro={
          <>
            <span className="num">{r.engagementNo}</span> · {r.entity.name} · {r.issuedAt ? t('au.issuedOnDate', { date: f.date(r.issuedAt) }) : t('au.draftReport')}
          </>
        }
        actions={<Button onClick={() => window.print()}>{t('au.print')}</Button>}
      />
      {!r.issuedAt && <Banner>{t('au.draftReportNote')}</Banner>}
      <div className="stats">
        <Stat value={r.opinion ? t(`au.opinion.${r.opinion}`) : '—'} label={t('au.opinionLabel')} />
        {RATINGS.map((k) => (
          <Stat key={k} value={r.ratings[k]} label={t(`au.ratingFindings.${k}`)} tone={k === 'critical' && r.ratings[k] ? 'critical' : k === 'high' && r.ratings[k] ? 'high' : undefined} />
        ))}
      </div>
      {r.summary && (
        <Section title={t('au.summary')}>
          <p className="prose">{r.summary}</p>
        </Section>
      )}
      <Section title={t('au.findings')}>
        {r.findings.length === 0 ? (
          <p className="muted">{t('au.noReportFindings')}</p>
        ) : (
          r.findings.map((x) => (
            <section key={x.findingNo} className="report__finding">
              <h3>
                <span className="num muted">{x.findingNo}</span> {x.title} <RatingChip rating={x.rating} />
              </h3>
              <dl className="finding-5c">
                {(['condition', 'criteria', 'cause', 'effect', 'recommendation'] as const).map((k) =>
                  x[k] ? (
                    <div key={k}>
                      <dt>{t(`au.${k}`)}</dt>
                      <dd>{x[k]}</dd>
                    </div>
                  ) : null,
                )}
                <div>
                  <dt>{t('au.managementResponse')}</dt>
                  <dd>
                    {x.response ? (
                      <>
                        <b>{t(`au.response.${x.response}`)}.</b> {x.responseText}
                        {x.actionPlan && (
                          <>
                            <br />
                            {t('au.agreedAction', { plan: x.actionPlan, owner: x.actionOwner ?? '—', date: x.targetDate ? f.date(x.targetDate) : '—' })}
                          </>
                        )}
                        {x.issueNo && (
                          <>
                            <br />
                            <span className="muted">{t('au.trackedAs', { no: x.issueNo })}</span>
                          </>
                        )}
                      </>
                    ) : (
                      <span className="muted">{t('au.noResponseYet')}</span>
                    )}
                  </dd>
                </div>
              </dl>
            </section>
          ))
        )}
      </Section>
      {eq.data?.reportSha256 && (
        <p className="muted small">
          {t('au.reportHash')} <code className="num">{eq.data.reportSha256}</code>
        </p>
      )}
    </article>
  );
}

// ---------------------------------------------------------------- universe

/** UAU-04: the audit universe ranked by priority, with the reasons behind each score. */
export function UniversePage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const list = useUniverse();
  const names = usePeopleNames((list.data ?? []).map((e) => e.auditeeId));
  const [creating, setCreating] = useState(false);
  const due = (list.data ?? []).filter((e) => e.priority.due).length;
  return (
    <>
      <PageHeader
        title={t('au.universeTitle')}
        intro={t('au.universeIntro')}
        actions={
          perms.can('AUDIT', 'PLAN') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('au.addEntity')}
            </Button>
          )
        }
      />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('au.noEntities')} body={perms.can('AUDIT', 'PLAN') ? t('au.noEntitiesBody') : undefined} />
      ) : (
        <>
          <div className="stats">
            <Stat value={list.data.length} label={t('au.entitiesCount')} />
            <Stat value={due} label={t('au.dueCount')} tone={due ? 'high' : undefined} />
            <Stat value={list.data.filter((e) => !e.lastAuditedOn).length} label={t('au.neverAudited')} />
          </div>
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('au.universeTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '32%' }}>
                    {t('au.entity')}
                  </th>
                  <th scope="col" className="num">
                    {t('au.priority')}
                  </th>
                  <th scope="col">{t('au.mainReasons')}</th>
                  <th scope="col">{t('au.lastAudit')}</th>
                  <th scope="col">{t('au.auditee')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link to={`/audit/universe/${e.id}`} style={{ fontWeight: 600 }}>
                        {e.name}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{e.entityNo}</span> · {t(`au.entityKind.${e.kind}`)}
                        {e.regulatory && ` · ${t('au.regulatory')}`}
                      </span>
                    </td>
                    <td className="num">
                      <b>{e.priority.score}</b>
                      {e.priority.due && <span className="tag tag-late">{t('au.due')}</span>}
                    </td>
                    <td className="small">{topReasons(e).join('; ')}</td>
                    <td>
                      {e.lastAuditedOn ? f.date(e.lastAuditedOn) : t('au.never')}
                      {e.lastOpinion && <span className="t__sub">{t(`au.opinion.${e.lastOpinion}`)}</span>}
                    </td>
                    <td>{names(e.auditeeId)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {creating && <EntityDialog onClose={() => setCreating(false)} />}
    </>
  );
}

const topReasons = (e: AuditEntity) =>
  [...e.priority.basis]
    .sort((a, b) => b.points - a.points)
    .slice(0, 2)
    .map((b) => b.factor);

function EntityDialog({ entity, onClose }: { entity?: AuditEntityDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const names = usePeopleNames([entity?.auditeeId]);
  const [v, setV] = useState({
    name: entity?.name ?? '',
    kind: entity?.kind ?? ('process' as EntityKind),
    description: entity?.description ?? '',
    orgUnitId: entity?.orgUnitId ?? '',
    inherentRisk: String(entity?.inherentRisk ?? 3),
    controlEnvironment: String(entity?.controlEnvironment ?? 3),
    regulatory: entity?.regulatory ?? false,
    frequencyMonths: String(entity?.frequencyMonths ?? 36),
    lastAuditedOn: entity?.lastAuditedOn ?? '',
    lastOpinion: entity?.lastOpinion ?? '',
    status: entity?.status ?? 'active',
  });
  const [auditee, setAuditee] = useState<Person | null>(entity ? { id: entity.auditeeId, name: names(entity.auditeeId), email: '', status: 'active' } : null);
  const [problem, setProblem] = useState('');
  const body = {
    name: v.name.trim(),
    kind: v.kind,
    description: v.description.trim() || undefined,
    orgUnitId: v.orgUnitId,
    auditeeId: auditee?.id ?? '',
    inherentRisk: Number(v.inherentRisk),
    controlEnvironment: Number(v.controlEnvironment),
    regulatory: v.regulatory,
    frequencyMonths: Number(v.frequencyMonths),
    lastAuditedOn: v.lastAuditedOn || null,
    lastOpinion: (v.lastOpinion || null) as Opinion | null,
  };
  const m = useApiMutation({
    fn: async () =>
      entity
        ? data<AuditEntityDetail>(
            await api.PATCH('/v1/audit-universe/{id}', { params: { path: { id: entity.id } }, headers: ifMatch(entity.version), body: { ...body, status: v.status as 'active' } }),
          )
        : data<AuditEntityDetail>(await api.POST('/v1/audit-universe', { body })),
    invalidate: [gk.universe, ...(entity ? [gk.entity(entity.id)] : [])],
    success: entity ? t('au.entitySaved') : t('au.entityAdded'),
    onDone: (x) => {
      onClose();
      if (!entity) nav(`/audit/universe/${x.id}`);
    },
  });
  const submit = () => {
    const freq = Number(v.frequencyMonths);
    const p =
      v.name.trim().length < 3
        ? t('field.required', { label: t('au.name') })
        : !v.orgUnitId
          ? t('field.required', { label: t('au.unit') })
          : !auditee
            ? t('field.required', { label: t('au.auditee') })
            : !Number.isInteger(freq) || freq < 6 || freq > 120
              ? t('au.frequencyRange')
              : v.lastAuditedOn && v.lastAuditedOn > today()
                ? t('au.lastAuditFuture')
                : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  const scale = (labelKey: string) => [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: t(`au.${labelKey}.${n}`) }));
  return (
    <FormDialog
      open
      title={entity ? t('au.editEntity') : t('au.addEntity')}
      description={entity ? undefined : t('au.addEntityIntro')}
      submitLabel={entity ? t('au.saveEntity') : t('au.addEntity')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('au.name')} required maxLength={200} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <div className="form-row">
        <SelectField
          label={t('au.kindLabel')}
          required
          options={KINDS.map((k) => ({ value: k, label: t(`au.entityKind.${k}`) }))}
          value={v.kind}
          onChange={(e) => setV({ ...v, kind: e.target.value as EntityKind })}
        />
        <SelectField label={t('au.unit')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} />
      </div>
      <TextAreaField label={t('au.description')} rows={2} maxLength={4000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
      <PersonPicker label={t('au.auditee')} required value={auditee} onChange={setAuditee} hint={t('au.auditeeHint')} />
      <div className="form-row">
        <SelectField
          label={t('au.inherentRisk')}
          required
          options={scale('inherentScale')}
          value={v.inherentRisk}
          onChange={(e) => setV({ ...v, inherentRisk: e.target.value })}
          hint={t('au.inherentHint')}
        />
        <SelectField label={t('au.controlEnvironment')} required options={scale('controlScale')} value={v.controlEnvironment} onChange={(e) => setV({ ...v, controlEnvironment: e.target.value })} />
      </div>
      <div className="form-row">
        <TextField
          label={t('au.frequency')}
          type="number"
          min={6}
          max={120}
          required
          value={v.frequencyMonths}
          onChange={(e) => setV({ ...v, frequencyMonths: e.target.value })}
          hint={t('au.frequencyHint')}
        />
        <TextField label={t('au.lastAudited')} type="date" max={today()} value={v.lastAuditedOn} onChange={(e) => setV({ ...v, lastAuditedOn: e.target.value })} />
      </div>
      <SelectField
        label={t('au.lastOpinion')}
        placeholder={t('au.noneYet')}
        options={OPINIONS.map((o) => ({ value: o, label: t(`au.opinion.${o}`) }))}
        value={v.lastOpinion}
        onChange={(e) => setV({ ...v, lastOpinion: e.target.value as Opinion })}
      />
      <CheckboxField label={t('au.regulatoryLabel')} checked={v.regulatory} onChange={(e) => setV({ ...v, regulatory: e.target.checked })} />
      {entity && (
        <SelectField
          label={t('au.state')}
          required
          options={(['active', 'retired'] as const).map((s) => ({ value: s, label: t(`au.entityStatus.${s}`) }))}
          value={v.status}
          onChange={(e) => setV({ ...v, status: e.target.value as 'active' })}
        />
      )}
    </FormDialog>
  );
}

/** UAU-04: one auditable entity: why it ranks where it does, what it covers, its audits. */
export function EntityPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const eq = useAuditEntity(id);
  const names = usePeopleNames([eq.data?.auditeeId]);
  const [dialog, setDialog] = useState<'edit' | 'link' | 'engagement' | null>(null);
  const [pick, setPick] = useState<Picked>({ type: 'RISK', id: '' });
  const link = useApiMutation({
    fn: async (v: { objectType: AuditLinkType; objectId: string; linked: boolean }) => data(await api.PUT('/v1/audit-universe/{id}/links', { params: { path: { id } }, body: v })),
    invalidate: [gk.entity(id), gk.universe],
    success: (_: unknown) => t('au.linksSaved'),
    onDone: () => {
      setDialog(null);
      setPick({ type: 'RISK', id: '' });
    },
  });
  if (eq.isPending) return <Loading />;
  if (eq.isError) return <ErrorState error={eq.error} onRetry={() => void eq.refetch()} />;
  const e = eq.data;
  const canPlan = perms.canAt('AUDIT', 'PLAN', e.orgUnitId);
  const max = Math.max(...e.priority.basis.map((b) => b.points), 1);
  return (
    <>
      <PageHeader
        back={<Link to="/audit/universe">{t('au.nav.universe')}</Link>}
        title={e.name}
        intro={
          <>
            <span className="num">{e.entityNo}</span> · {t(`au.entityKind.${e.kind}`)} · {t(`au.entityStatus.${e.status}`)}
          </>
        }
        actions={
          canPlan && (
            <>
              <Button onClick={() => setDialog('edit')}>{t('au.editEntity')}</Button>
              {e.status === 'active' && (
                <Button variant="primary" onClick={() => setDialog('engagement')}>
                  {t('au.planEngagement')}
                </Button>
              )}
            </>
          )
        }
      />
      {link.formError && <Banner tone="critical">{link.formError}</Banner>}
      <div className="assess">
        <Facts
          items={[
            [t('au.priority'), <span className="num">{e.priority.score} / 100</span>],
            [t('au.dueLabel'), e.priority.due ? t('au.dueYes') : t('au.dueNo')],
            [t('au.auditee'), names(e.auditeeId)],
            [t('au.frequency'), t('au.everyMonths', { count: e.frequencyMonths })],
            [t('au.lastAudit'), e.lastAuditedOn ? `${f.date(e.lastAuditedOn)}${e.lastOpinion ? ` · ${t(`au.opinion.${e.lastOpinion}`)}` : ''}` : t('au.never')],
          ]}
        />
        <Section title={t('au.description')}>{e.description ? <p className="prose">{e.description}</p> : <p className="muted">{t('au.noDescription')}</p>}</Section>
      </div>
      <Section title={t('au.whyRanked')}>
        <ul className="plain basis">
          {[...e.priority.basis]
            .sort((a, b) => b.points - a.points)
            .map((b) => (
              <li key={b.factor}>
                <span>{b.factor}</span>
                <span className="basis__bar" aria-hidden="true">
                  <span style={{ width: `${(b.points / max) * 100}%` }} />
                </span>
                <span className="num">{t('au.points', { count: b.points })}</span>
              </li>
            ))}
        </ul>
      </Section>
      <Section
        title={t('au.coverage')}
        actions={
          canPlan && (
            <Button size="small" onClick={() => setDialog('link')}>
              {t('au.addLink')}
            </Button>
          )
        }
      >
        {e.links.length === 0 ? (
          <p className="muted">{t('au.noLinks')}</p>
        ) : (
          <ul className="plain rows">
            {e.links.map((l) => (
              <li key={`${l.objectType}-${l.objectId}`}>
                <span>
                  <span className="muted">{t(`pick.type.${l.objectType}`)}</span> <span className="num muted">{l.ref}</span> <Link to={linkTo(l.objectType, l.objectId)}>{l.title ?? l.objectId}</Link>
                </span>
                {canPlan && (
                  <Button
                    size="small"
                    variant="quiet"
                    aria-label={t('au.unlinkNamed', { ref: l.ref ?? '' })}
                    onClick={() => link.mutate({ objectType: l.objectType, objectId: l.objectId, linked: false })}
                  >
                    {t('au.unlink')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('au.nav.engagements')}>
        {e.engagements.length === 0 ? (
          <p className="muted">{t('au.noEntityEngagements')}</p>
        ) : (
          <ul className="plain rows">
            {e.engagements.map((x) => (
              <li key={x.id}>
                <span>
                  <Link to={`/audit/engagements/${x.id}`}>{x.title}</Link>
                  <span className="t__sub">
                    <span className="num">{x.engagementNo}</span> · {t(`au.status.${x.status}`)}
                    {x.issuedAt && ` · ${t('au.issuedOnDate', { date: f.date(x.issuedAt) })}`}
                  </span>
                </span>
                {x.opinion && <OpinionChip opinion={x.opinion} />}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === 'edit' && <EntityDialog entity={e} onClose={() => setDialog(null)} />}
      {dialog === 'engagement' && <EngagementDialog entityId={e.id} onClose={() => setDialog(null)} />}
      {dialog === 'link' && (
        <FormDialog
          open
          title={t('au.addLink')}
          description={t('au.addLinkIntro')}
          submitLabel={t('au.link')}
          busy={link.isPending}
          error={link.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => pick.id && link.mutate({ objectType: pick.type as AuditLinkType, objectId: pick.id, linked: true })}
        >
          <ObjectPicker types={LINK_TYPES} value={pick} onChange={setPick} />
        </FormDialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- annual plan

/** UAU-04: annual plans, one version per change, approved by someone who didn't prepare them. */
export function PlansPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const list = useAuditPlans();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title={t('au.plansTitle')}
        intro={t('au.plansIntro')}
        actions={
          perms.canAt('AUDIT', 'PLAN', null) && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('au.newPlan')}
            </Button>
          )
        }
      />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('au.noPlans')} body={t('au.noPlansBody')} />
      ) : (
        <ul className="plain rows panel">
          {list.data.map((p) => (
            <li key={p.id}>
              <span>
                <Link to={`/audit/plans/${p.id}`} style={{ fontWeight: 600 }}>
                  {t('au.planName', { period: p.periodLabel, version: p.version })}
                </Link>
                <span className="t__sub">
                  {t(`au.planStatus.${p.status}`)} · {t('au.capacityDays', { count: p.capacityDays })}
                  {p.approvedAt && ` · ${t('au.approvedOn', { date: f.date(p.approvedAt) })}`}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {creating && <PlanDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function PlanDialog({ from, onClose }: { from?: AuditPlan; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const y = new Date().getUTCFullYear() + (new Date().getUTCMonth() >= 3 ? 1 : 0);
  const [v, setV] = useState({
    periodLabel: from?.periodLabel ?? `FY ${y}-${String(y + 1).slice(2)}`,
    periodStart: from?.periodStart ?? `${y}-04-01`,
    periodEnd: from?.periodEnd ?? `${y + 1}-03-31`,
    capacityDays: String(from?.capacityDays ?? 200),
    notes: from?.notes ?? '',
  });
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async () =>
      data<AuditPlan>(
        await api.POST('/v1/audit-plans', {
          body: { periodLabel: v.periodLabel.trim(), periodStart: v.periodStart, periodEnd: v.periodEnd, capacityDays: Number(v.capacityDays), notes: v.notes.trim() || undefined },
        }),
      ),
    invalidate: [gk.plans],
    success: t('au.planProposed'),
    onDone: (p) => {
      onClose();
      nav(`/audit/plans/${p.id}`, { state: { notPlanned: p.notPlanned ?? [] } });
    },
  });
  const submit = () => {
    const cap = Number(v.capacityDays);
    const p =
      v.periodLabel.trim().length < 2
        ? t('field.required', { label: t('au.period') })
        : !v.periodStart || !v.periodEnd || v.periodEnd <= v.periodStart
          ? t('au.endBeforeStart')
          : !(cap > 0)
            ? t('au.capacityPositive')
            : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={from ? t('au.revisePlan') : t('au.newPlan')}
      description={t('au.newPlanIntro')}
      submitLabel={t('au.proposePlan')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('au.period')} required maxLength={40} value={v.periodLabel} disabled={!!from} onChange={(e) => setV({ ...v, periodLabel: e.target.value })} />
      <div className="form-row">
        <TextField label={t('au.periodStart')} type="date" required value={v.periodStart} onChange={(e) => setV({ ...v, periodStart: e.target.value })} />
        <TextField label={t('au.periodEnd')} type="date" required value={v.periodEnd} onChange={(e) => setV({ ...v, periodEnd: e.target.value })} />
      </div>
      <TextField label={t('au.capacity')} type="number" min={1} required value={v.capacityDays} onChange={(e) => setV({ ...v, capacityDays: e.target.value })} hint={t('au.capacityHint')} />
      <TextAreaField label={t('au.notes')} rows={2} maxLength={4000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />
    </FormDialog>
  );
}

type ItemDraft = { entityId: string; entityNo: string; name: string; quarter: string; plannedDays: string; rationale: string; priorityScore: number; engagementId: string | null };
const toDraft = (i: AuditPlanItem): ItemDraft => ({ ...i, quarter: String(i.quarter), plannedDays: String(i.plannedDays) });

/** What a plan's items still need before they can be saved: mirrors the API's checks. */
export function planItemProblems(items: ItemDraft[], t: TFunction) {
  const p: string[] = [];
  for (const i of items) {
    const d = Number(i.plannedDays);
    if (!(d > 0) || d > 1000) p.push(t('au.itemDays', { name: i.name }));
    if (i.rationale.trim().length < 5) p.push(t('au.itemRationale', { name: i.name }));
  }
  return p;
}

/** UAU-04: one plan version: what's in it per quarter, against capacity, and its approval. */
export function PlanPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const loc = useLocation();
  const pq = useAuditPlan(id);
  const universe = useUniverse();
  const names = usePeopleNames([pq.data?.createdBy, pq.data?.approvedBy]);
  const [items, setItems] = useState<ItemDraft[] | null>(null);
  const [adding, setAdding] = useState('');
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'revise' | 'engagement' | null>(null);
  const [engFor, setEngFor] = useState('');
  const [comment, setComment] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const notPlanned = ((loc.state as { notPlanned?: { entityId: string; score: number; due: boolean }[] } | null)?.notPlanned ?? []).filter(
    (n) => !(pq.data?.items ?? []).some((i) => i.entityId === n.entityId),
  );
  const inv = [gk.plan(id), gk.plans];
  const save = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/audit-plans/{id}/items', {
          params: { path: { id } },
          body: { items: items!.map((i) => ({ entityId: i.entityId, quarter: Number(i.quarter), plannedDays: Number(i.plannedDays), rationale: i.rationale.trim() })) },
        }),
      ),
    invalidate: inv,
    success: t('au.planSaved'),
    onDone: () => setItems(null),
  });
  const submit = useApiMutation({ fn: async () => data(await api.POST('/v1/audit-plans/{id}/submit', { params: { path: { id } } })), invalidate: inv, success: t('au.planSubmitted') });
  const decide = useApiMutation({
    fn: async () => data(await api.POST('/v1/audit-plans/{id}/decision', { params: { path: { id } }, body: { decision: dialog as 'approve', comment: comment.trim() || undefined } })),
    invalidate: inv,
    success: dialog === 'approve' ? t('au.planApproved') : t('au.planRejected'),
    onDone: () => setDialog(null),
  });
  if (pq.isPending) return <Loading />;
  if (pq.isError) return <ErrorState error={pq.error} onRetry={() => void pq.refetch()} />;
  const p = pq.data;
  const canPlan = perms.canAt('AUDIT', 'PLAN', null);
  const canApprove = perms.canAt('AUDIT', 'APPROVE', null);
  const mine = me.data?.user.id === p.createdBy;
  const editing = items !== null;
  const rows = items ?? p.items.map(toDraft);
  const used = rows.reduce((a, i) => a + (Number(i.plannedDays) || 0), 0);
  const available = (universe.data ?? []).filter((e) => !rows.some((i) => i.entityId === e.id));
  const set = (entityId: string, patch: Partial<ItemDraft>) => setItems(rows.map((i) => (i.entityId === entityId ? { ...i, ...patch } : i)));
  const err = submit.formError || save.formError;
  return (
    <>
      <PageHeader
        back={<Link to="/audit/plans">{t('au.nav.plans')}</Link>}
        title={t('au.planName', { period: p.periodLabel, version: p.version })}
        intro={
          <>
            {t(`au.planStatus.${p.status}`)} · <span className="num">{`${f.date(p.periodStart)} – ${f.date(p.periodEnd)}`}</span> · {t('au.preparedByName', { name: names(p.createdBy) })}
            {p.approvedAt && ` · ${t('au.approvedByOn', { name: names(p.approvedBy), date: f.date(p.approvedAt) })}`}
          </>
        }
        actions={
          <>
            {p.status === 'draft' && canPlan && !editing && (
              <>
                <Button onClick={() => setItems(p.items.map(toDraft))}>{t('au.changeItems')}</Button>
                <Button variant="primary" busy={submit.isPending} onClick={() => submit.mutate(undefined)}>
                  {t('au.sendForApproval')}
                </Button>
              </>
            )}
            {p.status === 'in_review' && canApprove && !mine && (
              <>
                <Button onClick={() => setDialog('reject')}>{t('au.reject')}</Button>
                <Button variant="primary" onClick={() => setDialog('approve')}>
                  {t('au.approve')}
                </Button>
              </>
            )}
            {(p.status === 'approved' || p.status === 'rejected') && canPlan && <Button onClick={() => setDialog('revise')}>{t('au.revisePlan')}</Button>}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {problems.length > 0 && <Banner tone="critical">{problems.join(' ')}</Banner>}
      {p.status === 'in_review' && mine && <Banner>{t('au.preparerCannotApprove')}</Banner>}
      {p.status === 'superseded' && <Banner>{t('au.planSuperseded')}</Banner>}
      {used > p.capacityDays && <Banner tone="critical">{t('au.overCapacity', { count: used - p.capacityDays })}</Banner>}
      {notPlanned.length > 0 && (
        <Banner>
          {t('au.notPlanned', {
            names: notPlanned.map((n) => (universe.data ?? []).find((e) => e.id === n.entityId)?.name ?? n.entityId).join(', '),
          })}
        </Banner>
      )}
      <div className="stats">
        <Stat value={t('au.daysValue', { count: used })} label={t('au.plannedEffort')} tone={used > p.capacityDays ? 'critical' : undefined} />
        <Stat value={t('au.daysValue', { count: p.capacityDays })} label={t('au.capacity')} />
        <Stat value={rows.length} label={t('au.auditsPlanned')} />
      </div>
      <div className="panel" style={{ marginBottom: 16 }}>
        <Meter value={used} limit={p.capacityDays} max={Math.max(used, p.capacityDays) * 1.1} label={t('au.capacityUsed', { used, cap: p.capacityDays })} />
      </div>
      {p.notes && <p className="prose plan-notes">{p.notes}</p>}
      {[1, 2, 3, 4].map((q) => {
        const inQ = rows.filter((i) => Number(i.quarter) === q);
        return (
          <Section key={q} title={t('au.quarter', { q })}>
            {inQ.length === 0 ? (
              <p className="muted">{t('au.nothingThisQuarter')}</p>
            ) : (
              <ul className="plain rows">
                {inQ.map((i) => (
                  <li key={i.entityId} className={editing ? 'plan-item plan-item--edit' : 'plan-item'}>
                    <span>
                      <Link to={`/audit/universe/${i.entityId}`}>{i.name}</Link>
                      <span className="t__sub">
                        <span className="num">{i.entityNo}</span> · {t('au.priorityValue', { score: i.priorityScore })}
                        {!editing && ` · ${i.rationale}`}
                      </span>
                      {editing && (
                        <span className="plan-item__fields">
                          <SelectField
                            label={t('au.quarterLabel')}
                            required
                            options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: t('au.quarter', { q: n }) }))}
                            value={i.quarter}
                            onChange={(e) => set(i.entityId, { quarter: e.target.value })}
                          />
                          <TextField label={t('au.days')} required type="number" min={1} value={i.plannedDays} onChange={(e) => set(i.entityId, { plannedDays: e.target.value })} />
                          <TextField label={t('au.rationale')} required value={i.rationale} maxLength={2000} onChange={(e) => set(i.entityId, { rationale: e.target.value })} />
                        </span>
                      )}
                    </span>
                    <span className="form-actions">
                      {!editing && <span className="num">{t('au.daysValue', { count: Number(i.plannedDays) })}</span>}
                      {editing && (
                        <Button size="small" variant="quiet" aria-label={t('au.removeNamed', { name: i.name })} onClick={() => setItems(rows.filter((x) => x.entityId !== i.entityId))}>
                          {t('au.remove')}
                        </Button>
                      )}
                      {!editing &&
                        p.status === 'approved' &&
                        (i.engagementId ? (
                          <Link to={`/audit/engagements/${i.engagementId}`}>{t('au.openEngagement')}</Link>
                        ) : (
                          canPlan && (
                            <Button
                              size="small"
                              onClick={() => {
                                setEngFor(i.entityId);
                                setDialog('engagement');
                              }}
                            >
                              {t('au.planEngagement')}
                            </Button>
                          )
                        ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        );
      })}
      {editing && (
        <div className="panel stack">
          <div className="form-row">
            <SelectField
              label={t('au.addToPlan')}
              placeholder={available.length ? t('field.choose') : t('au.allInPlan')}
              options={available.map((e) => ({ value: e.id, label: `${e.name} (${t('au.priorityValue', { score: e.priority.score })})` }))}
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
            />
            <Button
              disabled={!adding}
              onClick={() => {
                const e = available.find((x) => x.id === adding);
                if (!e) return;
                setItems([
                  ...rows,
                  {
                    entityId: e.id,
                    entityNo: e.entityNo,
                    name: e.name,
                    quarter: '4',
                    plannedDays: '15',
                    rationale: topReasons(e).join('; ') || t('au.addedByHand'),
                    priorityScore: e.priority.score,
                    engagementId: null,
                  },
                ]);
                setAdding('');
              }}
            >
              {t('au.add')}
            </Button>
          </div>
          <div className="form-actions">
            <Button
              variant="primary"
              busy={save.isPending}
              onClick={() => {
                const pr = planItemProblems(rows, t);
                setProblems(pr);
                if (!pr.length) save.mutate(undefined);
              }}
            >
              {t('au.savePlan')}
            </Button>
            <Button
              onClick={() => {
                setItems(null);
                setProblems([]);
              }}
            >
              {t('au.cancel')}
            </Button>
          </div>
        </div>
      )}
      {(dialog === 'approve' || dialog === 'reject') && (
        <FormDialog
          open
          title={dialog === 'approve' ? t('au.approvePlan') : t('au.rejectPlan')}
          description={dialog === 'approve' ? t('au.approvePlanIntro') : undefined}
          submitLabel={dialog === 'approve' ? t('au.approve') : t('au.reject')}
          danger={dialog === 'reject'}
          busy={decide.isPending}
          error={decide.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => (dialog === 'reject' && !comment.trim() ? undefined : decide.mutate(undefined))}
        >
          <TextAreaField label={t('au.comment')} required={dialog === 'reject'} rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </FormDialog>
      )}
      {dialog === 'revise' && <PlanDialog from={p} onClose={() => setDialog(null)} />}
      {dialog === 'engagement' && <EngagementDialog entityId={engFor} planId={p.id} onClose={() => setDialog(null)} />}
    </>
  );
}

// ---------------------------------------------------------------- auditor access

const grantState = (g: AccessGrant) => (g.revokedAt ? 'ended' : g.active ? 'active' : g.validFrom > today() ? 'planned' : 'ended');

/** UAU-05: time-boxed access for auditors, and exactly what each of them opened. */
export function AccessPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useGrants();
  const units = useOrgTree();
  const [creating, setCreating] = useState(false);
  const [log, setLog] = useState<AccessGrant | null>(null);
  const [revoking, setRevoking] = useState<AccessGrant | null>(null);
  const revoke = useApiMutation({
    fn: async (g: AccessGrant) => data(await api.DELETE('/v1/audit-access-grants/{id}', { params: { path: { id: g.id } } })),
    invalidate: [gk.grants],
    success: (_: unknown) => t('au.accessEnded'),
    onDone: () => setRevoking(null),
  });
  const unitName = (id: string) => (units.data ?? []).find((u) => u.id === id)?.name ?? '—';
  return (
    <>
      <PageHeader
        title={t('au.accessTitle')}
        intro={t('au.accessIntro')}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            {t('au.giveAccess')}
          </Button>
        }
      />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('au.noGrants')} body={t('au.noGrantsBody')} />
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('au.accessTitle')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '30%' }}>
                  {t('au.person')}
                </th>
                <th scope="col">{t('au.unit')}</th>
                <th scope="col">{t('au.period')}</th>
                <th scope="col">{t('au.state')}</th>
                <th scope="col" className="num">
                  {t('au.requests')}
                </th>
                <th scope="col">
                  <span className="visually-hidden">{t('au.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((g) => {
                const s = grantState(g);
                return (
                  <tr key={g.id}>
                    <td>
                      <b>{g.userName}</b>
                      <span className="t__sub">{g.reason}</span>
                    </td>
                    <td>{unitName(g.orgUnitId)}</td>
                    <td className="num">{`${f.shortDate(g.validFrom)} – ${f.shortDate(g.validTo)}`}</td>
                    <td>{s === 'active' ? <SeverityChip status band="LOW" label={t('au.grantState.active')} /> : t(`au.grantState.${s}`)}</td>
                    <td className="num">{g.requests}</td>
                    <td>
                      <span className="form-actions">
                        <Button size="small" onClick={() => setLog(g)} aria-label={t('au.viewLogFor', { name: g.userName })}>
                          {t('au.viewLog')}
                        </Button>
                        {!g.revokedAt && (
                          <Button size="small" variant="quiet" onClick={() => setRevoking(g)} aria-label={t('au.endAccessFor', { name: g.userName })}>
                            {t('au.endAccess')}
                          </Button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {creating && <GrantDialog onClose={() => setCreating(false)} />}
      {log && <LogDialog grant={log} onClose={() => setLog(null)} />}
      {revoking && (
        <FormDialog
          open
          danger
          title={t('au.endAccess')}
          description={t('au.endAccessIntro', { name: revoking.userName })}
          submitLabel={t('au.endAccess')}
          busy={revoke.isPending}
          error={revoke.formError}
          onClose={() => setRevoking(null)}
          onSubmit={() => revoke.mutate(revoking)}
        >
          <p className="muted">{t('au.endAccessNote')}</p>
        </FormDialog>
      )}
    </>
  );
}

/** Rules for a grant, the same as the API's: an end date within 180 days of the start, not passed. */
export function grantProblems(g: { from: string; to: string; reason: string; userId: string | null; orgUnitId: string }, t: TFunction) {
  const p: string[] = [];
  if (!g.userId) p.push(t('field.required', { label: t('au.person') }));
  if (!g.orgUnitId) p.push(t('field.required', { label: t('au.unit') }));
  if (!g.to) p.push(t('field.required', { label: t('au.until') }));
  else {
    const days = (Date.parse(g.to) - Date.parse(g.from || today())) / 864e5;
    if (days < 0 || days > 180) p.push(t('au.within180'));
    else if (g.to < today()) p.push(t('au.endPassed'));
  }
  if (g.reason.trim().length < 10) p.push(t('au.reasonTen'));
  return p;
}

function GrantDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const units = useOrgTree();
  const engs = useEngagements();
  const [person, setPerson] = useState<Person | null>(null);
  const [v, setV] = useState({ roleCode: 'AUDITOR' as 'AUDITOR' | 'INTERNAL_AUDITOR', orgUnitId: '', includeChildren: true, from: today(), to: plusDays(90), reason: '', engagementId: '' });
  const [problems, setProblems] = useState<string[]>([]);
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/audit-access-grants', {
          body: {
            userId: person!.id,
            roleCode: v.roleCode,
            orgUnitId: v.orgUnitId,
            includeChildren: v.includeChildren,
            validFrom: v.from || undefined,
            validTo: v.to,
            reason: v.reason.trim(),
            engagementId: v.engagementId || undefined,
          },
        }),
      ),
    invalidate: [gk.grants],
    success: t('au.accessGiven'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('au.giveAccess')}
      description={t('au.giveAccessIntro')}
      submitLabel={t('au.giveAccess')}
      busy={m.isPending}
      error={problems.join(' ') || m.formError}
      onClose={onClose}
      onSubmit={() => {
        const p = grantProblems({ ...v, userId: person?.id ?? null }, t);
        setProblems(p);
        if (!p.length) m.mutate(undefined);
      }}
    >
      <PersonPicker label={t('au.person')} required value={person} onChange={setPerson} hint={t('au.personHint')} />
      <SelectField
        label={t('au.accessKind')}
        required
        options={[
          { value: 'AUDITOR', label: t('au.accessReadOnly') },
          { value: 'INTERNAL_AUDITOR', label: t('au.accessInternal') },
        ]}
        value={v.roleCode}
        onChange={(e) => setV({ ...v, roleCode: e.target.value as 'AUDITOR' })}
      />
      <SelectField label={t('au.unit')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} />
      <CheckboxField label={t('au.includeChildren')} checked={v.includeChildren} onChange={(e) => setV({ ...v, includeChildren: e.target.checked })} />
      <div className="form-row">
        <TextField label={t('au.from')} type="date" min={today()} value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} />
        <TextField
          label={t('au.until')}
          type="date"
          required
          min={v.from || today()}
          max={plusDays(180, v.from || today())}
          value={v.to}
          onChange={(e) => setV({ ...v, to: e.target.value })}
          hint={t('au.untilHint')}
        />
      </div>
      <SelectField
        label={t('au.forEngagement')}
        placeholder={t('au.noEngagement')}
        options={(engs.data ?? []).filter((e) => !['closed', 'cancelled'].includes(e.status)).map((e) => ({ value: e.id, label: `${e.engagementNo} ${e.title}` }))}
        value={v.engagementId}
        onChange={(e) => setV({ ...v, engagementId: e.target.value })}
        hint={t('au.forEngagementHint')}
      />
      <TextAreaField label={t('au.reason')} required rows={3} maxLength={2000} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />
    </FormDialog>
  );
}

function LogDialog({ grant, onClose }: { grant: AccessGrant; onClose: () => void }) {
  const { t } = useTranslation();
  const f = useFormat();
  const q = useGrantLog(grant.id);
  return (
    <Dialog
      open
      title={t('au.logTitle', { name: grant.userName })}
      description={t('au.logIntro')}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('au.done')}
        </Button>
      }
    >
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.requests.length === 0 ? (
        <p className="muted">{t('au.noRequests')}</p>
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('au.logTitle', { name: grant.userName })}</caption>
            <thead>
              <tr>
                <th scope="col">{t('au.when')}</th>
                <th scope="col">{t('au.what')}</th>
                <th scope="col" className="num">
                  {t('au.answer')}
                </th>
              </tr>
            </thead>
            <tbody>
              {q.data.requests.map((r, i) => (
                <tr key={`${r.at}-${i}`}>
                  <td className="num">{f.dateTime(r.at)}</td>
                  <td>
                    <code>
                      {r.method} {r.path}
                    </code>
                  </td>
                  <td className="num">{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}
