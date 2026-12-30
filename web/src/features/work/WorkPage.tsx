import { useState } from 'react';
import { MySuggestions } from '../ai/Assist';
import { MyEsgData } from '../esg/Esg';
import { MyProjects } from '../projects/Projects';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { keys, useDelegations, useRoles } from '../../api/admin-queries';
import type { Delegation, Inbox } from '../../api/models';
import { useInbox, useMe, useMyWork } from '../../api/queries';
import { useFindingsToAnswer, useMyAttestations } from '../../api/governance-queries';
import { usePermissions } from '../../perm/permissions';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { SelectField, TextAreaField, TextField } from '../../ui/Field';
import { FormDialog, PageHeader, Section } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';

type Approval = Inbox['approvals'][number];
export const pretty = (code: string) => code.replace(/[._]/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/** Where a workflow's object opens, for the types that have a screen. */
export const objectLink = (type: string, id: string) => (type === 'RISK' ? `/risks/${id}` : type === 'BOARD_PACK' ? `/reports/board-packs/${id}` : null);

function DecisionDialog({ step, onClose }: { step: Approval; onClose: () => void }) {
  const { t } = useTranslation();
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [comment, setComment] = useState('');
  const [missing, setMissing] = useState(false);
  const m = useApiMutation({
    fn: async (body: { decision: 'approve' | 'reject'; comment?: string }) => data(await api.POST('/v1/approvals/{id}/decision', { params: { path: { id: step.stepId } }, body })),
    invalidate: [keys.inbox, ['dashboards'], keys.notifications],
    success: decision === 'approve' ? t('work.approved') : t('work.rejected'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('work.decideTitle', { step: pretty(step.stepCode) })}
      description={t('work.decideIntro', { object: step.objectTitle ? `${pretty(step.objectType).toLowerCase()} “${step.objectTitle}”` : pretty(step.objectType).toLowerCase() })}
      submitLabel={decision === 'approve' ? t('work.approve') : t('work.reject')}
      danger={decision === 'reject'}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        if (decision === 'reject' && !comment.trim()) return setMissing(true);
        m.mutate({ decision, comment: comment.trim() || undefined });
      }}
    >
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', gap: 24 }}>
        <legend className="field__label" style={{ marginBottom: 8 }}>
          {t('work.decision')}
        </legend>
        {(['approve', 'reject'] as const).map((d) => (
          <label key={d} className="check">
            <input type="radio" name="decision" value={d} checked={decision === d} onChange={() => setDecision(d)} />
            {t(`work.${d}`)}
          </label>
        ))}
      </fieldset>
      <TextAreaField
        label={t('work.comment')}
        hint={decision === 'reject' ? t('work.commentRejectHint') : t('work.commentHint')}
        required={decision === 'reject'}
        maxLength={2000}
        value={comment}
        error={missing && !comment.trim() ? t('work.commentNeeded') : m.fieldErrors.comment}
        onChange={(e) => setComment(e.target.value)}
      />
    </FormDialog>
  );
}

function Approvals() {
  const { t } = useTranslation();
  const f = useFormat();
  const inbox = useInbox();
  const name = usePeopleNames([...(inbox.data?.approvals ?? []).flatMap((a) => [a.startedBy, a.onBehalfOf])]);
  const [open, setOpen] = useState<Approval | null>(null);
  if (inbox.isError) return <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />;
  return (
    <>
      <DataTable
        caption={t('work.approvals')}
        loading={inbox.isPending}
        rows={inbox.data?.approvals ?? []}
        rowKey={(a) => a.stepId}
        empty={<Empty title={t('work.noApprovals')} body={t('work.noApprovalsBody')} />}
        columns={[
          {
            key: 'what',
            header: t('work.request'),
            width: '40%',
            render: (a) => {
              const to = a.subjectRiskId ? `/risks/${a.subjectRiskId}` : objectLink(a.objectType, a.objectId);
              const label = a.objectTitle ? `${pretty(a.objectType)}: ${a.objectTitle}` : pretty(a.objectType);
              return (
                <>
                  <span style={{ fontWeight: 600 }}>{pretty(a.stepCode)}</span>
                  <span className="t__sub">
                    {to ? <Link to={to}>{label}</Link> : label}
                    {a.onBehalfOf ? ` · ${t('work.coveringFor', { name: name(a.onBehalfOf) })}` : ''}
                  </span>
                </>
              );
            },
          },
          { key: 'by', header: t('work.requestedBy'), sortValue: (a) => name(a.startedBy), render: (a) => name(a.startedBy) },
          {
            key: 'due',
            header: t('work.due'),
            sortValue: (a) => a.slaDueAt,
            render: (a) =>
              a.escalatedAt ? (
                <SeverityChip status band="HIGH" label={t('work.escalated')} />
              ) : a.slaDueAt ? (
                <span className="num">
                  {f.shortDate(a.slaDueAt)} {f.time(a.slaDueAt)}
                </span>
              ) : (
                '—'
              ),
          },
          {
            key: 'act',
            header: t('home.action'),
            hideHeader: true,
            align: 'end',
            render: (a) => (
              <Button size="small" variant="primary" onClick={() => setOpen(a)} aria-label={`${t('work.decide')}: ${pretty(a.stepCode)}`}>
                {t('work.decide')}
              </Button>
            ),
          },
        ]}
      />
      {open && <DecisionDialog step={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function MyRequests() {
  const { t } = useTranslation();
  const inbox = useInbox();
  const rows = (inbox.data?.myRequests ?? []) as { id: string; objectType: string; objectId: string; state: string; startedAt?: string }[];
  const f = useFormat();
  return (
    <DataTable
      caption={t('work.myRequests')}
      loading={inbox.isPending}
      rows={rows}
      rowKey={(r) => r.id}
      empty={<Empty title={t('work.noRequests')} body={t('work.noRequestsBody')} />}
      columns={[
        { key: 'obj', header: t('work.record'), render: (r) => pretty(r.objectType) },
        { key: 'state', header: t('work.state'), render: (r) => pretty(r.state) },
        { key: 'started', header: t('work.started'), render: (r) => (r.startedAt ? f.shortDate(r.startedAt) : '—') },
      ]}
    />
  );
}

function Held() {
  const { t } = useTranslation();
  const work = useMyWork();
  if (work.isPending) return <Loading />;
  if (work.isError) return <ErrorState error={work.error} onRetry={() => void work.refetch()} />;
  const types = Object.entries(work.data.counts).filter(([, n]) => n > 0);
  if (!types.length) return <Empty title={t('work.holdNothing')} body={t('work.holdNothingBody')} />;
  return (
    <>
      <p className="muted" style={{ marginBottom: 16 }}>
        {t('work.holdIntro', { count: work.data.total })}
      </p>
      <DataTable
        caption={t('work.held')}
        rows={work.data.items}
        rowKey={(i) => `${i.type}:${i.id}`}
        columns={[
          { key: 'type', header: t('work.kind'), sortValue: (i) => i.type, render: (i) => t(`objects.${i.type}`, { defaultValue: pretty(i.type) }) },
          { key: 'no', header: t('work.number'), sortValue: (i) => i.no, render: (i) => <span className="num">{i.no}</span> },
          { key: 'title', header: t('work.title'), width: '55%', sortValue: (i) => i.title, render: (i) => (objectLink(i.type, i.id) ? <Link to={objectLink(i.type, i.id)!}>{i.title}</Link> : i.title) },
        ]}
      />
    </>
  );
}

function Away() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const list = useDelegations();
  // Only people who may list roles can narrow cover to one role; everyone else covers all their approvals.
  const roles = useRoles(usePermissions().can('IAM_ROLE', 'DISPLAY'));
  const name = usePeopleNames((list.data ?? []).flatMap((d) => [d.delegatorId, d.delegateId]));
  const [adding, setAdding] = useState(false);
  const [delegate, setDelegate] = useState<Person | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [roleId, setRoleId] = useState('');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const myId = me.data?.user.id;

  const create = useApiMutation({
    fn: async () =>
      data<Delegation>(
        await api.POST('/v1/delegations', {
          body: { delegateId: delegate!.id, validFrom: from ? new Date(`${from}T00:00:00`).toISOString() : undefined, validTo: new Date(`${to}T23:59:59`).toISOString(), roleId: roleId || undefined, reason: reason.trim() } as never,
        }),
      ),
    invalidate: [keys.delegations, keys.inbox],
    success: t('work.awaySaved'),
    onDone: () => setAdding(false),
  });
  const revoke = useApiMutation({
    fn: async (id: string) => data(await api.DELETE('/v1/delegations/{id}', { params: { path: { id } } })),
    invalidate: [keys.delegations, keys.inbox],
    success: t('work.awayEnded'),
  });

  // Roles can't be listed by everyone; the list falls back to "all my approvals".
  const myRoles = roles.data ?? [];
  const errors = tried
    ? { delegate: !delegate ? t('work.pickDelegate') : undefined, to: !to ? t('work.pickUntil') : undefined, reason: reason.trim().length < 3 ? t('work.giveReason') : undefined }
    : {};

  return (
    <Section
      title={t('work.awayTitle')}
      actions={
        <Button variant="primary" onClick={() => { setAdding(true); setTried(false); setDelegate(null); setTo(''); setFrom(''); setReason(''); setRoleId(''); }}>
          {t('work.awayNew')}
        </Button>
      }
    >
      <p className="muted" style={{ marginBottom: 16, maxWidth: '70ch' }}>
        {t('work.awayIntro')}
      </p>
      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <DataTable
          caption={t('work.awayTitle')}
          loading={list.isPending}
          rows={list.data ?? []}
          rowKey={(d) => d.id}
          empty={<Empty title={t('work.awayNone')} body={t('work.awayNoneBody')} />}
          columns={[
            { key: 'who', header: t('work.awayWho'), render: (d) => (d.delegatorId === myId ? t('work.awayYouTo', { name: name(d.delegateId) }) : t('work.awayToYou', { name: name(d.delegatorId) })) },
            { key: 'when', header: t('work.awayWhen'), render: (d) => <span className="num">{`${f.shortDate(d.validFrom)} – ${f.shortDate(d.validTo)}`}</span> },
            { key: 'reason', header: t('work.awayReason'), render: (d) => d.reason },
            { key: 'status', header: t('work.state'), render: (d) => (d.revokedAt ? t('work.awayStatusEnded') : d.active ? <SeverityChip status band="LOW" label={t('work.awayStatusActive')} /> : t('work.awayStatusPlanned')) },
            {
              key: 'act',
              header: t('home.action'),
              hideHeader: true,
              align: 'end',
              render: (d) =>
                !d.revokedAt && d.delegatorId === myId ? (
                  <Button size="small" onClick={() => revoke.mutate(d.id)} busy={revoke.isPending && revoke.variables === d.id}>
                    {t('work.awayEnd')}
                  </Button>
                ) : null,
            },
          ]}
        />
      )}
      <FormDialog
        open={adding}
        title={t('work.awayNew')}
        description={t('work.awayDialogIntro')}
        submitLabel={t('work.awaySave')}
        busy={create.isPending}
        error={create.formError}
        onClose={() => setAdding(false)}
        onSubmit={() => {
          setTried(true);
          if (!delegate || !to || reason.trim().length < 3) return;
          create.mutate(undefined);
        }}
      >
        <PersonPicker label={t('work.awayDelegate')} required value={delegate} onChange={setDelegate} exclude={myId ? [myId] : []} error={errors.delegate ?? create.fieldErrors.delegateId} />
        <div className="form-row">
          <TextField label={t('work.awayFrom')} type="date" value={from} onChange={(e) => setFrom(e.target.value)} hint={t('work.awayFromHint')} />
          <TextField label={t('work.awayUntil')} type="date" required value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} error={errors.to ?? create.fieldErrors.validTo} />
        </div>
        {myRoles.length > 0 && (
          <SelectField
            label={t('work.awayRole')}
            hint={t('work.awayRoleHint')}
            placeholder={t('work.awayAllRoles')}
            options={myRoles.map((r) => ({ value: r.id, label: r.name }))}
            value={roleId}
            onChange={(e) => setRoleId(e.target.value)}
          />
        )}
        <TextField label={t('work.awayReason')} required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} error={errors.reason ?? create.fieldErrors.reason} />
      </FormDialog>
    </Section>
  );
}

/** Policies to confirm and audit findings to answer: personal asks that don't go through workflows. */
function Governance() {
  const { t } = useTranslation();
  const f = useFormat();
  const att = useMyAttestations();
  const fin = useFindingsToAnswer();
  if (att.isPending || fin.isPending) return <Loading />;
  if (att.isError) return <ErrorState error={att.error} onRetry={() => void att.refetch()} />;
  if (fin.isError) return <ErrorState error={fin.error} onRetry={() => void fin.refetch()} />;
  if (!att.data.length && !fin.data.length) return <Empty title={t('work.nothingToAnswer')} body={t('work.nothingToAnswerBody')} />;
  return (
    <>
      {att.data.length > 0 && (
        <Section title={t('work.policiesToConfirm')} actions={<Link to="/policies/confirm">{t('work.readAndConfirm')}</Link>}>
          <ul className="plain rows">
            {att.data.map((a) => (
              <li key={a.campaignId}>
                <span>
                  <Link to="/policies/confirm">{a.title}</Link>
                  <span className="t__sub">
                    {a.policies.map((p) => p.title).join(', ')} · {t('work.dueOn', { date: f.date(a.dueDate) })}
                  </span>
                </span>
                {a.status === 'overdue' && <span className="tag tag-late">{t('work.overdue')}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {fin.data.length > 0 && (
        <Section title={t('work.findingsToAnswer')}>
          <ul className="plain rows">
            {fin.data.map((x) => (
              <li key={x.id}>
                <span>
                  <span className="num muted">{x.findingNo}</span> <Link to={`/audit/findings/${x.id}`}>{x.title}</Link>
                  <span className="t__sub">
                    {t('work.fromAudit', { no: x.engagementNo, title: x.engagementTitle })}
                  </span>
                </span>
                <SeverityChip band={x.rating.toUpperCase()} label={t(`au.rating.${x.rating}`)} />
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

export function WorkPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const inbox = useInbox();
  const att = useMyAttestations();
  const fin = useFindingsToAnswer();
  const n = inbox.data?.approvals.length ?? 0;
  const asks = (att.data?.length ?? 0) + (fin.data?.length ?? 0);
  return (
    <>
      <PageHeader title={t('nav.myWork')} intro={t('work.intro')} />
      <Tabs
        label={t('nav.myWork')}
        initial={params.get('tab') ?? 'approvals'}
        tabs={[
          { id: 'approvals', label: n ? t('work.approvalsN', { count: n }) : t('work.approvals'), content: <Approvals /> },
          { id: 'governance', label: asks ? t('work.toAnswerN', { count: asks }) : t('work.toAnswer'), content: <Governance /> },
          { id: 'requests', label: t('work.myRequests'), content: <MyRequests /> },
          { id: 'ai', label: t('work.aiSuggestions'), content: <MySuggestions /> },
          { id: 'projects', label: t('work.myProjects'), content: <MyProjects /> },
          { id: 'esg', label: t('work.esgData'), content: <MyEsgData /> },
          { id: 'held', label: t('work.held'), content: <Held /> },
          { id: 'away', label: t('work.away'), content: <Away /> },
        ]}
      />
    </>
  );
}
