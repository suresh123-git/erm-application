import { useState } from 'react';
import { Link, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api, data, ifMatch } from '../../api/client';
import { useOrgTree } from '../../api/admin-queries';
import { useFrameworks } from '../../api/control-queries';
import { gk, useCampaign, useCampaignResponses, useCampaigns, useMyAttestations, usePolicies, usePolicy, usePolicyCoverage, usePolicyVersion } from '../../api/governance-queries';
import type { AttestationCampaign, AttestationStatus, MyAttestation, PolicyCategory, PolicyDetail, PolicyMapType, PolicyVersion } from '../../api/models';
import { useMe } from '../../api/queries';
import { ObjectPicker, type Picked } from '../../forms/ObjectPicker';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';
import { orgOptions } from '../admin/People';

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
export const CATEGORIES: PolicyCategory[] = ['information_security', 'risk', 'compliance', 'hr', 'finance', 'operations', 'conduct', 'privacy', 'other'];
const MAP_TYPES: PolicyMapType[] = ['REQUIREMENT', 'CONTROL', 'RISK'];
const RESPONSE_FILTERS: (AttestationStatus | '')[] = ['', 'pending', 'attested', 'declined', 'overdue', 'excused'];

/** Paragraphs as the policy's author wrote them; blank lines separate them. */
export const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

/**
 * A paragraph-by-paragraph comparison of two texts, so an approver sees exactly what a new version
 * changes. Longest common subsequence over paragraphs; a changed paragraph shows as removed then added.
 */
export function paragraphDiff(before: string, after: string): { kind: 'same' | 'added' | 'removed'; text: string }[] {
  const a = paragraphs(before);
  const b = paragraphs(after);
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: { kind: 'same' | 'added' | 'removed'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: 'removed', text: a[i++]! });
    else out.push({ kind: 'added', text: b[j++]! });
  }
  while (i < a.length) out.push({ kind: 'removed', text: a[i++]! });
  while (j < b.length) out.push({ kind: 'added', text: b[j++]! });
  return out;
}

function PolicyText({ text }: { text: string }) {
  return (
    <div className="policy-text">
      {paragraphs(text).map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}

export function PoliciesLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/policies', label: t('po.nav.library'), end: true },
    { to: '/policies/confirm', label: t('po.nav.confirm') },
    ...(p.can('POLICY', 'CAMPAIGN') ? [{ to: '/policies/campaigns', label: t('po.nav.campaigns') }] : []),
    ...(p.can('COMPLIANCE', 'DISPLAY') ? [{ to: '/policies/coverage', label: t('po.nav.coverage') }] : []),
  ];
  return (
    <div className="area">
      <SubNav label={t('po.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- library

/** UAU-03: the policy library. Everyone sees what's in force; managers also see drafts and retired ones. */
export function LibraryPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const filter = { category: params.get('category') ?? undefined, status: params.get('status') ?? undefined, search: params.get('q') ?? undefined };
  const list = usePolicies(filter);
  const names = usePeopleNames((list.data ?? []).map((p) => p.ownerId));
  const manager = perms.can('POLICY', 'CHANGE') || perms.can('POLICY', 'APPROVE');
  const [creating, setCreating] = useState(false);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  return (
    <>
      <PageHeader
        title={t('po.libraryTitle')}
        intro={manager ? t('po.libraryIntroManager') : t('po.libraryIntro')}
        actions={
          perms.can('POLICY', 'CHANGE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('po.newPolicy')}
            </Button>
          )
        }
      />
      <div className="panel filters">
        <div className="filters__row">
          <TextField label={t('po.find')} filter type="search" value={filter.search ?? ''} onChange={(e) => set('q', e.target.value)} />
          <SelectField
            label={t('po.category')}
            filter
            placeholder={t('po.any')}
            options={CATEGORIES.map((c) => ({ value: c, label: t(`po.cat.${c}`) }))}
            value={filter.category ?? ''}
            onChange={(e) => set('category', e.target.value)}
          />
          {manager && (
            <SelectField
              label={t('po.state')}
              filter
              placeholder={t('po.any')}
              options={(['active', 'draft', 'retired'] as const).map((s) => ({ value: s, label: t(`po.status.${s}`) }))}
              value={filter.status ?? ''}
              onChange={(e) => set('status', e.target.value)}
            />
          )}
        </div>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('po.noPolicies')} body={perms.can('POLICY', 'CHANGE') ? t('po.noPoliciesBody') : undefined} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('po.libraryTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '38%' }}>
                    {t('po.policy')}
                  </th>
                  <th scope="col">{t('po.inForceSince')}</th>
                  <th scope="col">{t('po.nextReview')}</th>
                  <th scope="col">{t('po.owner')}</th>
                  {manager && <th scope="col">{t('po.state')}</th>}
                </tr>
              </thead>
              <tbody>
                {list.data.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link to={`/policies/${p.id}`} style={{ fontWeight: 600 }}>
                        {p.title}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{p.policyNo}</span> · {t(`po.cat.${p.category}`)}
                        {p.currentVersion && ` · ${t('po.versionN', { n: p.currentVersion })}`}
                      </span>
                    </td>
                    <td>{p.effectiveFrom ? f.date(p.effectiveFrom) : '—'}</td>
                    <td>
                      {p.nextReviewOn ? f.date(p.nextReviewOn) : '—'}
                      {p.reviewOverdue && <span className="tag tag-late">{t('po.overdue')}</span>}
                    </td>
                    <td>{names(p.ownerId)}</td>
                    {manager && <td>{t(`po.status.${p.status}`)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && <PolicyDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function PolicyDialog({ policy, onClose }: { policy?: PolicyDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const names = usePeopleNames([policy?.ownerId]);
  const [v, setV] = useState({
    title: policy?.title ?? '',
    category: policy?.category ?? ('' as PolicyCategory | ''),
    orgUnitId: policy?.orgUnitId ?? '',
    reviewMonths: String(policy?.reviewMonths ?? 12),
    content: '',
  });
  const [owner, setOwner] = useState<Person | null>(policy ? { id: policy.ownerId, name: names(policy.ownerId), email: '', status: 'active' } : null);
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async () =>
      policy
        ? data<PolicyDetail>(
            await api.PATCH('/v1/policies/{id}', {
              params: { path: { id: policy.id } },
              headers: ifMatch(policy.version),
              body: { title: v.title.trim(), category: v.category as PolicyCategory, ownerId: owner!.id, reviewMonths: Number(v.reviewMonths) },
            }),
          )
        : data<PolicyDetail>(
            await api.POST('/v1/policies', {
              body: {
                title: v.title.trim(),
                category: v.category as PolicyCategory,
                ownerId: owner!.id,
                orgUnitId: v.orgUnitId,
                reviewMonths: Number(v.reviewMonths),
                content: v.content.trim(),
                ext: {},
              },
            }),
          ),
    invalidate: [gk.policies, ...(policy ? [gk.policy(policy.id)] : [])],
    success: policy ? t('po.detailsSaved') : t('po.policyCreated'),
    onDone: (p) => {
      onClose();
      if (!policy) nav(`/policies/${p.id}`);
    },
  });
  const submit = () => {
    const months = Number(v.reviewMonths);
    const p =
      v.title.trim().length < 3
        ? t('field.required', { label: t('po.title') })
        : !v.category
          ? t('field.required', { label: t('po.category') })
          : !owner
            ? t('field.required', { label: t('po.owner') })
            : !policy && !v.orgUnitId
              ? t('field.required', { label: t('po.unit') })
              : !Number.isInteger(months) || months < 1 || months > 60
                ? t('po.reviewRange')
                : !policy && v.content.trim().length < 20
                  ? t('po.textTooShort')
                  : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={policy ? t('po.editDetails') : t('po.newPolicy')}
      description={policy ? undefined : t('po.newPolicyIntro')}
      submitLabel={policy ? t('po.saveDetails') : t('po.createDraft')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('po.title')} required maxLength={300} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
      <div className="form-row">
        <SelectField
          label={t('po.category')}
          required
          placeholder={t('field.choose')}
          options={CATEGORIES.map((c) => ({ value: c, label: t(`po.cat.${c}`) }))}
          value={v.category}
          onChange={(e) => setV({ ...v, category: e.target.value as PolicyCategory })}
        />
        <TextField
          label={t('po.reviewEvery')}
          type="number"
          min={1}
          max={60}
          required
          value={v.reviewMonths}
          onChange={(e) => setV({ ...v, reviewMonths: e.target.value })}
          hint={t('po.reviewEveryHint')}
        />
      </div>
      {!policy && (
        <SelectField
          label={t('po.unit')}
          required
          placeholder={t('field.choose')}
          options={orgOptions(units.data)}
          value={v.orgUnitId}
          onChange={(e) => setV({ ...v, orgUnitId: e.target.value })}
          hint={t('po.unitHint')}
        />
      )}
      <PersonPicker label={t('po.owner')} required value={owner} onChange={setOwner} hint={t('po.ownerHint')} />
      {!policy && <TextAreaField label={t('po.text')} required rows={12} maxLength={500000} value={v.content} onChange={(e) => setV({ ...v, content: e.target.value })} hint={t('po.textHint')} />}
    </FormDialog>
  );
}

/** UAU-03, UAU-06: a policy: the text in force, its versions, what it maps to and its reviews. */
export function PolicyPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const nav = useNavigate();
  const pq = usePolicy(id);
  const names = usePeopleNames([pq.data?.ownerId, pq.data?.current?.approvedBy, ...(pq.data?.reviews ?? []).map((r) => r.reviewedBy), ...(pq.data?.versions ?? []).map((v) => v.authorId)]);
  const [dialog, setDialog] = useState<'edit' | 'version' | 'review' | 'retire' | 'map' | null>(null);
  const [ver, setVer] = useState({ content: '', changeSummary: '', changeKind: 'material' as 'material' | 'minor' });
  const [review, setReview] = useState({ outcome: 'no_change' as 'no_change' | 'revision_started', note: '' });
  const [note, setNote] = useState('');
  const [pick, setPick] = useState<Picked>({ type: 'REQUIREMENT', id: '' });
  const [problem, setProblem] = useState('');
  const inv = [gk.policy(id), gk.policies];
  const newVersion = useApiMutation({
    fn: async () =>
      data<PolicyVersion>(
        await api.POST('/v1/policies/{id}/versions', { params: { path: { id } }, body: { content: ver.content.trim(), changeSummary: ver.changeSummary.trim(), changeKind: ver.changeKind } }),
      ),
    invalidate: inv,
    success: t('po.versionStarted'),
    onDone: (v) => nav(`/policies/versions/${v.id}`),
  });
  const reviewM = useApiMutation({
    fn: async () => data(await api.POST('/v1/policies/{id}/reviews', { params: { path: { id } }, body: { outcome: review.outcome, note: review.note.trim() } })),
    invalidate: inv,
    success: review.outcome === 'no_change' ? t('po.reviewedNoChange') : t('po.reviewedRevision'),
    onDone: () => {
      setDialog(review.outcome === 'revision_started' ? 'version' : null);
      if (review.outcome === 'revision_started') setVer({ content: pq.data?.current?.content ?? '', changeSummary: '', changeKind: 'material' });
    },
  });
  const retire = useApiMutation({
    fn: async () => data(await api.POST('/v1/policies/{id}/retire', { params: { path: { id } }, body: { note: note.trim() } })),
    invalidate: inv,
    success: t('po.retired'),
    onDone: () => setDialog(null),
  });
  const map = useApiMutation({
    fn: async (v: { objectType: PolicyMapType; objectId: string; mapped: boolean }) => data(await api.PUT('/v1/policies/{id}/mappings', { params: { path: { id } }, body: v })),
    invalidate: [gk.policy(id), ['policies', 'coverage']],
    success: (_: unknown) => t('po.mappingsSaved'),
    onDone: () => {
      setDialog(null);
      setPick({ type: 'REQUIREMENT', id: '' });
    },
  });
  if (pq.isPending) return <Loading />;
  if (pq.isError) return <ErrorState error={pq.error} onRetry={() => void pq.refetch()} />;
  const p = pq.data;
  const manage = p.versions !== undefined;
  const canChange = perms.canAt('POLICY', 'CHANGE', p.orgUnitId);
  const canApprove = perms.canAt('POLICY', 'APPROVE', p.orgUnitId);
  const isOwner = me.data?.user.id === p.ownerId;
  const open = (p.versions ?? []).find((v) => v.status === 'draft' || v.status === 'in_review' || v.status === 'approved');
  const overdue = p.status === 'active' && !!p.nextReviewOn && p.nextReviewOn < today();
  const err = map.formError || retire.formError;
  return (
    <>
      <PageHeader
        back={<Link to="/policies">{t('po.nav.library')}</Link>}
        title={p.title}
        intro={
          <>
            <span className="num">{p.policyNo}</span> · {t(`po.cat.${p.category}`)} · {t(`po.status.${p.status}`)} · {t('po.ownedBy', { name: names(p.ownerId) })}
          </>
        }
        actions={
          <>
            {p.status === 'active' && (canChange || isOwner) && <Button onClick={() => setDialog('review')}>{t('po.recordReview')}</Button>}
            {canChange && !open && p.status !== 'retired' && (
              <Button
                variant="primary"
                onClick={() => {
                  setVer({ content: p.current?.content ?? '', changeSummary: '', changeKind: 'material' });
                  setDialog('version');
                }}
              >
                {t('po.startVersion')}
              </Button>
            )}
            {canChange && <Button onClick={() => setDialog('edit')}>{t('po.editDetails')}</Button>}
            {canApprove && p.status !== 'retired' && (
              <Button variant="quiet" onClick={() => setDialog('retire')}>
                {t('po.retire')}
              </Button>
            )}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {open && manage && (
        <Banner action={<Link to={`/policies/versions/${open.id}`}>{t('po.openVersion', { n: open.versionNo })}</Link>}>{t(`po.openVersionNote.${open.status}`, { n: open.versionNo })}</Banner>
      )}
      {overdue && <Banner tone="critical">{t('po.reviewOverdue', { date: f.date(p.nextReviewOn!) })}</Banner>}
      {p.status === 'retired' && <Banner>{t('po.retiredNote')}</Banner>}
      <div className="assess">
        <Facts
          items={[
            [t('po.versionInForce'), p.current && p.current.status === 'published' ? t('po.versionN', { n: p.current.versionNo }) : t('po.notYetInForce')],
            [t('po.inForceSince'), p.current?.effectiveFrom && p.current.status === 'published' ? f.date(p.current.effectiveFrom) : '—'],
            [t('po.approvedBy'), p.current?.approvedBy ? names(p.current.approvedBy) : '—'],
            [t('po.nextReview'), p.nextReviewOn ? f.date(p.nextReviewOn) : '—'],
            [t('po.reviewEvery'), t('po.everyMonths', { count: p.reviewMonths })],
          ]}
        />
        {p.current?.status === 'published' && (
          <Section title={t('po.whatChanged')}>
            <p className="prose">{p.current.changeSummary}</p>
            <p className="t__sub">
              {t('po.fingerprint')} <code className="num">{p.current.contentSha256.slice(0, 16)}</code>
            </p>
          </Section>
        )}
      </div>
      {manage ? (
        <Tabs
          label={p.title}
          tabs={[
            { id: 'text', label: t('po.text'), content: p.current && p.current.status === 'published' ? <PolicyText text={p.current.content} /> : <p className="muted">{t('po.noTextInForce')}</p> },
            {
              id: 'versions',
              label: t('po.versionsN', { count: p.versions!.length }),
              content: (
                <ul className="plain rows">
                  {p.versions!.map((v) => (
                    <li key={v.id}>
                      <span>
                        <Link to={`/policies/versions/${v.id}`}>{t('po.versionN', { n: v.versionNo })}</Link> · {t(`po.vStatus.${v.status}`)}
                        <span className="t__sub">
                          {v.changeSummary} · {t(`po.kind.${v.changeKind}`)} · {t('po.byName', { name: names(v.authorId) })}
                          {v.publishedAt && ` · ${t('po.publishedOn', { date: f.date(v.publishedAt) })}`}
                          {v.status === 'approved' && v.effectiveFrom && ` · ${t('po.publishesOn', { date: f.date(v.effectiveFrom) })}`}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ),
            },
            {
              id: 'mappings',
              label: t('po.mappingsN', { count: p.mappings!.length }),
              content: (
                <Section
                  title={t('po.mappings')}
                  actions={
                    canChange && (
                      <Button size="small" onClick={() => setDialog('map')}>
                        {t('po.addMapping')}
                      </Button>
                    )
                  }
                >
                  {p.mappings!.length === 0 ? (
                    <p className="muted">{t('po.noMappings')}</p>
                  ) : (
                    <ul className="plain rows">
                      {p.mappings!.map((m) => (
                        <li key={`${m.objectType}-${m.objectId}`}>
                          <span>
                            <span className="muted">{t(`pick.type.${m.objectType}`)}</span>{' '}
                            {m.objectType === 'CONTROL' ? (
                              <Link to={`/controls/${m.objectId}`}>{m.label}</Link>
                            ) : m.objectType === 'RISK' ? (
                              <Link to={`/risks/${m.objectId}`}>{m.label}</Link>
                            ) : (
                              <span>{m.label}</span>
                            )}
                          </span>
                          {canChange && (
                            <Button
                              size="small"
                              variant="quiet"
                              aria-label={t('po.unmapNamed', { label: m.label ?? '' })}
                              onClick={() => map.mutate({ objectType: m.objectType, objectId: m.objectId, mapped: false })}
                            >
                              {t('po.unmap')}
                            </Button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              ),
            },
            {
              id: 'reviews',
              label: t('po.reviewsN', { count: p.reviews!.length }),
              content:
                p.reviews!.length === 0 ? (
                  <p className="muted">{t('po.noReviews')}</p>
                ) : (
                  <ul className="plain rows">
                    {p.reviews!.map((r) => (
                      <li key={r.id}>
                        <span>
                          <b>{t(`po.outcome.${r.outcome}`)}</b>
                          <span className="t__sub">
                            {t('po.byNameOn', { name: names(r.reviewedBy), date: f.date(r.reviewedAt) })} · {r.note}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ),
            },
          ]}
        />
      ) : p.current ? (
        <Section title={t('po.text')}>
          <PolicyText text={p.current.content} />
        </Section>
      ) : null}
      {dialog === 'edit' && <PolicyDialog policy={p} onClose={() => setDialog(null)} />}
      {dialog === 'version' && (
        <FormDialog
          open
          title={t('po.startVersion')}
          description={t('po.startVersionIntro')}
          submitLabel={t('po.saveDraft')}
          busy={newVersion.isPending}
          error={problem || newVersion.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => {
            const pr =
              ver.content.trim().length < 20
                ? t('po.textTooShort')
                : p.current && ver.content.trim() === p.current.content.trim()
                  ? t('po.sameText')
                  : ver.changeSummary.trim().length < 5
                    ? t('field.required', { label: t('po.changeSummary') })
                    : '';
            setProblem(pr);
            if (!pr) newVersion.mutate(undefined);
          }}
        >
          <TextAreaField
            label={t('po.changeSummary')}
            required
            rows={2}
            maxLength={4000}
            value={ver.changeSummary}
            onChange={(e) => setVer({ ...ver, changeSummary: e.target.value })}
            hint={t('po.changeSummaryHint')}
          />
          <SelectField
            label={t('po.changeKind')}
            required
            options={(['material', 'minor'] as const).map((k) => ({ value: k, label: t(`po.kind.${k}`) }))}
            value={ver.changeKind}
            onChange={(e) => setVer({ ...ver, changeKind: e.target.value as 'material' })}
            hint={t('po.changeKindHint')}
          />
          <TextAreaField label={t('po.text')} required rows={14} maxLength={500000} value={ver.content} onChange={(e) => setVer({ ...ver, content: e.target.value })} />
        </FormDialog>
      )}
      {dialog === 'review' && (
        <FormDialog
          open
          title={t('po.recordReview')}
          description={t('po.reviewIntro')}
          submitLabel={t('po.saveReview')}
          busy={reviewM.isPending}
          error={problem || reviewM.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => {
            const pr = review.note.trim().length < 10 ? t('po.reviewNoteShort') : '';
            setProblem(pr);
            if (!pr) reviewM.mutate(undefined);
          }}
        >
          <fieldset className="checks">
            <legend>{t('po.reviewOutcome')}</legend>
            {(['no_change', 'revision_started'] as const).map((o) => (
              <label key={o} className="radio">
                <input type="radio" name="outcome" value={o} checked={review.outcome === o} onChange={() => setReview({ ...review, outcome: o })} />
                {t(`po.outcomeChoice.${o}`)}
              </label>
            ))}
          </fieldset>
          <TextAreaField
            label={t('po.reviewNote')}
            required
            rows={3}
            maxLength={4000}
            value={review.note}
            onChange={(e) => setReview({ ...review, note: e.target.value })}
            hint={t('po.reviewNoteHint')}
          />
        </FormDialog>
      )}
      {dialog === 'retire' && (
        <FormDialog
          open
          danger
          title={t('po.retire')}
          description={t('po.retireIntro')}
          submitLabel={t('po.retire')}
          busy={retire.isPending}
          error={retire.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => note.trim().length >= 5 && retire.mutate(undefined)}
        >
          <TextAreaField label={t('po.reason')} required rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        </FormDialog>
      )}
      {dialog === 'map' && (
        <FormDialog
          open
          title={t('po.addMapping')}
          description={t('po.addMappingIntro')}
          submitLabel={t('po.map')}
          busy={map.isPending}
          error={map.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => pick.id && map.mutate({ objectType: pick.type as PolicyMapType, objectId: pick.id, mapped: true })}
        >
          <ObjectPicker types={MAP_TYPES} value={pick} onChange={setPick} />
        </FormDialog>
      )}
    </>
  );
}

/** UAU-03: one version of a policy: its text, what it changes, and its approval. */
export function PolicyVersionPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const vq = usePolicyVersion(id);
  const pq = usePolicy(vq.data?.policyId ?? '');
  const names = usePeopleNames([vq.data?.authorId, vq.data?.approvedBy]);
  const [edit, setEdit] = useState<{ content: string; changeSummary: string } | null>(null);
  const [view, setView] = useState<'changes' | 'full'>('changes');
  const [dialog, setDialog] = useState<'approve' | 'reject' | null>(null);
  const [decision, setDecision] = useState({ note: '', effectiveFrom: today() });
  const [problem, setProblem] = useState('');
  const inv = [gk.version(id), gk.policy(vq.data?.policyId ?? ''), gk.policies];
  const save = useApiMutation({
    fn: async () => data(await api.PATCH('/v1/policy-versions/{id}', { params: { path: { id } }, body: { content: edit!.content.trim(), changeSummary: edit!.changeSummary.trim() } })),
    invalidate: inv,
    success: t('po.draftSaved'),
    onDone: () => setEdit(null),
  });
  const submit = useApiMutation({ fn: async () => data(await api.POST('/v1/policy-versions/{id}/submit', { params: { path: { id } } })), invalidate: inv, success: t('po.sentForApproval') });
  const decide = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/policy-versions/{id}/decision', {
          params: { path: { id } },
          body: {
            decision: dialog as 'approve',
            note: decision.note.trim() || undefined,
            effectiveFrom: dialog === 'approve' && decision.effectiveFrom > today() ? decision.effectiveFrom : undefined,
          },
        }),
      ),
    invalidate: inv,
    success: dialog === 'approve' ? (decision.effectiveFrom > today() ? t('po.approvedLater', { date: f.date(decision.effectiveFrom) }) : t('po.approvedNow')) : t('po.versionRejected'),
    onDone: () => setDialog(null),
  });
  if (vq.isPending) return <Loading />;
  if (vq.isError) return <ErrorState error={vq.error} onRetry={() => void vq.refetch()} />;
  const v = vq.data;
  const p = pq.data;
  const orgUnitId = p?.orgUnitId ?? null;
  const canChange = perms.canAt('POLICY', 'CHANGE', orgUnitId);
  const canApprove = perms.canAt('POLICY', 'APPROVE', orgUnitId);
  const isAuthor = me.data?.user.id === v.authorId;
  const current = p?.current && p.current.id !== v.id && p.current.status === 'published' ? p.current : null;
  const diff = current ? paragraphDiff(current.content, edit?.content ?? v.content) : null;
  const err = submit.formError || save.formError || problem;
  return (
    <>
      <PageHeader
        back={p ? <Link to={`/policies/${p.id}`}>{p.title}</Link> : <Link to="/policies">{t('po.nav.library')}</Link>}
        title={t('po.versionTitle', { title: p?.title ?? '', n: v.versionNo })}
        intro={
          <>
            {t(`po.vStatus.${v.status}`)} · {t(`po.kind.${v.changeKind}`)} · {t('po.byName', { name: names(v.authorId) })}
            {v.approvedAt && ` · ${t('po.approvedByOn', { name: names(v.approvedBy), date: f.date(v.approvedAt) })}`}
          </>
        }
        actions={
          <>
            {v.status === 'draft' && canChange && !edit && (
              <>
                <Button onClick={() => setEdit({ content: v.content, changeSummary: v.changeSummary })}>{t('po.editText')}</Button>
                <Button variant="primary" busy={submit.isPending} onClick={() => submit.mutate(undefined)}>
                  {t('po.sendForApproval')}
                </Button>
              </>
            )}
            {v.status === 'in_review' && canApprove && !isAuthor && (
              <>
                <Button onClick={() => setDialog('reject')}>{t('po.reject')}</Button>
                <Button variant="primary" onClick={() => setDialog('approve')}>
                  {t('po.approve')}
                </Button>
              </>
            )}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {v.status === 'in_review' && isAuthor && <Banner>{t('po.authorCannotApprove')}</Banner>}
      {v.status === 'approved' && v.effectiveFrom && <Banner>{t('po.waitingToPublish', { date: f.date(v.effectiveFrom) })}</Banner>}
      {v.status === 'rejected' && v.decisionNote && <Banner tone="critical">{t('po.rejectedBecause', { note: v.decisionNote })}</Banner>}
      <Section title={t('po.changeSummary')}>
        <p className="prose">{v.changeSummary}</p>
      </Section>
      {edit ? (
        <form
          noValidate
          className="stack"
          onSubmit={(ev) => {
            ev.preventDefault();
            const pr = edit.content.trim().length < 20 ? t('po.textTooShort') : edit.changeSummary.trim().length < 5 ? t('field.required', { label: t('po.changeSummary') }) : '';
            setProblem(pr);
            if (!pr) save.mutate(undefined);
          }}
        >
          <TextAreaField label={t('po.changeSummary')} required rows={2} maxLength={4000} value={edit.changeSummary} onChange={(e) => setEdit({ ...edit, changeSummary: e.target.value })} />
          <TextAreaField label={t('po.text')} required rows={18} maxLength={500000} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} />
          <div className="form-actions">
            <Button type="submit" variant="primary" busy={save.isPending}>
              {t('po.saveDraft')}
            </Button>
            <Button type="button" onClick={() => setEdit(null)}>
              {t('po.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <Section
          title={diff && view === 'changes' ? t('po.changesAgainst', { n: current!.versionNo }) : t('po.text')}
          actions={
            diff && (
              <div className="pills" role="group" aria-label={t('po.show')}>
                <button type="button" className="pill" aria-pressed={view === 'changes'} onClick={() => setView('changes')}>
                  {t('po.showChanges')}
                </button>
                <button type="button" className="pill" aria-pressed={view === 'full'} onClick={() => setView('full')}>
                  {t('po.showFull')}
                </button>
              </div>
            )
          }
        >
          {diff && view === 'changes' ? (
            <div className="policy-text policy-diff">
              {diff.map((d, i) =>
                d.kind === 'same' ? (
                  <p key={i}>{d.text}</p>
                ) : d.kind === 'added' ? (
                  <ins key={i}>
                    <span className="visually-hidden">{t('po.added')}: </span>
                    {d.text}
                  </ins>
                ) : (
                  <del key={i}>
                    <span className="visually-hidden">{t('po.removed')}: </span>
                    {d.text}
                  </del>
                ),
              )}
            </div>
          ) : (
            <PolicyText text={v.content} />
          )}
        </Section>
      )}
      {(dialog === 'approve' || dialog === 'reject') && (
        <FormDialog
          open
          danger={dialog === 'reject'}
          title={dialog === 'approve' ? t('po.approveVersion') : t('po.rejectVersion')}
          description={dialog === 'approve' ? t('po.approveIntro') : t('po.rejectIntro')}
          submitLabel={dialog === 'approve' ? t('po.approve') : t('po.reject')}
          busy={decide.isPending}
          error={decide.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => {
            if (dialog === 'reject' && decision.note.trim().length < 3) return;
            if (dialog === 'approve' && decision.effectiveFrom < today()) return;
            decide.mutate(undefined);
          }}
        >
          {dialog === 'approve' && (
            <TextField
              label={t('po.effectiveFrom')}
              type="date"
              required
              min={today()}
              value={decision.effectiveFrom}
              onChange={(e) => setDecision({ ...decision, effectiveFrom: e.target.value })}
              hint={t('po.effectiveFromHint')}
            />
          )}
          <TextAreaField
            label={dialog === 'approve' ? t('po.comment') : t('po.rejectReason')}
            required={dialog === 'reject'}
            rows={3}
            maxLength={4000}
            value={decision.note}
            onChange={(e) => setDecision({ ...decision, note: e.target.value })}
          />
        </FormDialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- attestations

/** UAU-03: policies a person has been asked to confirm, with the exact texts they confirm. */
export function ConfirmPage() {
  const { t } = useTranslation();
  const list = useMyAttestations();
  return (
    <>
      <PageHeader title={t('po.confirmTitle')} intro={t('po.confirmIntro')} />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('po.nothingToConfirm')} body={t('po.nothingToConfirmBody')} />
      ) : (
        list.data.map((a) => <AttestationCard key={a.campaignId} a={a} />)
      )}
    </>
  );
}

function AttestationCard({ a }: { a: MyAttestation }) {
  const { t } = useTranslation();
  const f = useFormat();
  const [read, setRead] = useState<Record<string, boolean>>({});
  const [declining, setDeclining] = useState(false);
  const [comment, setComment] = useState('');
  const [problem, setProblem] = useState('');
  const m = useApiMutation({
    fn: async (decision: 'attest' | 'decline') =>
      data(
        await api.POST('/v1/me/attestations/{campaignId}', {
          params: { path: { campaignId: a.campaignId } },
          body: decision === 'attest' ? { decision, contentHashes: a.policies.map((p) => p.contentSha256) } : { decision, comment: comment.trim(), contentHashes: [] },
        }),
      ),
    invalidate: [gk.myAttestations],
    success: (_: unknown) => t('po.answerRecorded'),
    onDone: () => setDeclining(false),
  });
  const allRead = a.policies.every((p) => read[p.versionId]);
  return (
    <section className="panel attest" aria-labelledby={`att-${a.campaignId}`}>
      <h2 id={`att-${a.campaignId}`}>{a.title}</h2>
      <p className="t__sub">
        <span className="num">{a.campaignNo}</span> · {t('po.dueBy', { date: f.date(a.dueDate) })}
        {a.status === 'overdue' && <span className="tag tag-late">{t('po.overdue')}</span>}
      </p>
      {(problem || m.formError) && <Banner tone="critical">{problem || m.formError}</Banner>}
      {a.policies.map((p) => (
        <details key={p.versionId} className="attest__policy" open>
          <summary>
            <span className="num muted">{p.policyNo}</span> {p.title} <span className="muted">{t('po.versionN', { n: p.versionNo })}</span>
          </summary>
          <div className="attest__text" tabIndex={0} role="region" aria-label={p.title}>
            <PolicyText text={p.content} />
          </div>
          <CheckboxField label={t('po.iHaveRead', { title: p.title })} checked={!!read[p.versionId]} onChange={(e) => setRead({ ...read, [p.versionId]: e.target.checked })} />
        </details>
      ))}
      <div className="form-actions">
        <Button
          variant="primary"
          busy={m.isPending && m.variables === 'attest'}
          onClick={() => {
            const pr = allRead ? '' : t('po.readAllFirst');
            setProblem(pr);
            if (!pr) m.mutate('attest');
          }}
        >
          {t('po.confirm')}
        </Button>
        <Button onClick={() => setDeclining(true)}>{t('po.cannotConfirm')}</Button>
      </div>
      {declining && (
        <FormDialog
          open
          title={t('po.cannotConfirm')}
          description={t('po.declineIntro')}
          submitLabel={t('po.sendAnswer')}
          busy={m.isPending}
          error={m.formError}
          onClose={() => setDeclining(false)}
          onSubmit={() => comment.trim().length >= 3 && m.mutate('decline')}
        >
          <TextAreaField label={t('po.why')} required rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </FormDialog>
      )}
    </section>
  );
}

/** UAU-03: attestation campaigns. */
export function CampaignsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useCampaigns();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        title={t('po.campaignsTitle')}
        intro={t('po.campaignsIntro')}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            {t('po.newCampaign')}
          </Button>
        }
      />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('po.noCampaigns')} body={t('po.noCampaignsBody')} />
      ) : (
        <ul className="plain rows panel">
          {list.data.map((c) => (
            <li key={c.id}>
              <span>
                <Link to={`/policies/campaigns/${c.id}`} style={{ fontWeight: 600 }}>
                  {c.title}
                </Link>
                <span className="t__sub">
                  <span className="num">{c.campaignNo}</span> · {t(`po.cStatus.${c.status}`)} · {t('po.dueBy', { date: f.date(c.dueDate) })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {creating && <CampaignDialog onClose={() => setCreating(false)} />}
    </>
  );
}

/** What a new campaign still needs: mirrors the API's checks. */
export function campaignProblems(c: { title: string; policyIds: string[]; units: string[]; dueDate: string }, t: TFunction) {
  const p: string[] = [];
  if (c.title.trim().length < 3) p.push(t('field.required', { label: t('po.title') }));
  if (!c.policyIds.length) p.push(t('po.choosePolicy'));
  if (c.policyIds.length > 20) p.push(t('po.tooManyPolicies'));
  if (!c.units.length) p.push(t('po.chooseUnit'));
  if (!c.dueDate || c.dueDate <= today()) p.push(t('po.dueInFuture'));
  return p;
}

function CampaignDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const policies = usePolicies({ status: 'active' });
  const [v, setV] = useState({ title: '', policyIds: [] as string[], units: [] as string[], dueDate: plusDays(30) });
  const [problems, setProblems] = useState<string[]>([]);
  const m = useApiMutation({
    fn: async () =>
      data<AttestationCampaign>(
        await api.POST('/v1/attestation-campaigns', {
          body: { title: v.title.trim(), policyIds: v.policyIds, audience: { orgUnits: v.units.map((orgUnitId) => ({ orgUnitId, includeChildren: true })), roleCodes: [] }, dueDate: v.dueDate },
        }),
      ),
    invalidate: [gk.campaigns],
    success: t('po.campaignCreated'),
    onDone: (c) => {
      onClose();
      nav(`/policies/campaigns/${c.id}`);
    },
  });
  const toggle = (k: 'policyIds' | 'units', id: string, on: boolean) => setV({ ...v, [k]: on ? [...v[k], id] : v[k].filter((x) => x !== id) });
  return (
    <FormDialog
      open
      title={t('po.newCampaign')}
      description={t('po.newCampaignIntro')}
      submitLabel={t('po.createCampaign')}
      busy={m.isPending}
      error={problems.join(' ') || m.formError}
      onClose={onClose}
      onSubmit={() => {
        const p = campaignProblems(v, t);
        setProblems(p);
        if (!p.length) m.mutate(undefined);
      }}
    >
      <TextField label={t('po.title')} required maxLength={300} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
      <fieldset className="checks">
        <legend>{t('po.policiesToConfirm')}</legend>
        {(policies.data ?? []).length === 0 && <p className="muted">{t('po.noActivePolicies')}</p>}
        {(policies.data ?? []).map((p) => (
          <CheckboxField key={p.id} label={`${p.policyNo} ${p.title}`} checked={v.policyIds.includes(p.id)} onChange={(e) => toggle('policyIds', p.id, e.target.checked)} />
        ))}
      </fieldset>
      <fieldset className="checks">
        <legend>{t('po.whoConfirms')}</legend>
        {orgOptions(units.data).map((o) => (
          <CheckboxField key={o.value} label={o.label} checked={v.units.includes(o.value)} onChange={(e) => toggle('units', o.value, e.target.checked)} />
        ))}
        <p className="field__hint">{t('po.whoConfirmsHint')}</p>
      </fieldset>
      <TextField label={t('po.dueDate')} type="date" required min={plusDays(1)} value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
    </FormDialog>
  );
}

/** UAU-03: one campaign: who has confirmed, who hasn't, by unit. */
export function CampaignPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const cq = useCampaign(id);
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? '') as AttestationStatus | '';
  const rq = useCampaignResponses(id, status || undefined);
  const [excusing, setExcusing] = useState<{ userId: string; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [closing, setClosing] = useState(false);
  const inv = [gk.campaign(id), gk.campaigns, ['attestation-campaigns', id, 'responses']];
  const launch = useApiMutation({ fn: async () => data(await api.POST('/v1/attestation-campaigns/{id}/launch', { params: { path: { id } } })), invalidate: inv, success: t('po.launched') });
  const refresh = useApiMutation({
    fn: async () => data(await api.POST('/v1/attestation-campaigns/{id}/refresh-audience', { params: { path: { id } } })),
    invalidate: inv,
    success: t('po.refreshed'),
  });
  const close = useApiMutation({
    fn: async () => data(await api.POST('/v1/attestation-campaigns/{id}/close', { params: { path: { id } } })),
    invalidate: inv,
    success: t('po.campaignClosed'),
    onDone: () => setClosing(false),
  });
  const excuse = useApiMutation({
    fn: async () => data(await api.POST('/v1/attestation-campaigns/{id}/excuse', { params: { path: { id } }, body: { userId: excusing!.userId, reason: reason.trim() } })),
    invalidate: inv,
    success: t('po.excused'),
    onDone: () => {
      setExcusing(null);
      setReason('');
    },
  });
  if (cq.isPending) return <Loading />;
  if (cq.isError) return <ErrorState error={cq.error} onRetry={() => void cq.refetch()} />;
  const c = cq.data;
  const s = c.stats;
  const err = launch.formError || refresh.formError;
  return (
    <>
      <PageHeader
        back={<Link to="/policies/campaigns">{t('po.nav.campaigns')}</Link>}
        title={c.title}
        intro={
          <>
            <span className="num">{c.campaignNo}</span> · {t(`po.cStatus.${c.status}`)} · {t('po.dueBy', { date: f.date(c.dueDate) })}
          </>
        }
        actions={
          <>
            {c.status === 'draft' && (
              <Button variant="primary" busy={launch.isPending} onClick={() => launch.mutate(undefined)}>
                {t('po.launch')}
              </Button>
            )}
            {c.status === 'open' && (
              <>
                <Button busy={refresh.isPending} onClick={() => refresh.mutate(undefined)}>
                  {t('po.refreshAudience')}
                </Button>
                <Button variant="primary" onClick={() => setClosing(true)}>
                  {t('po.closeCampaign')}
                </Button>
              </>
            )}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {c.status === 'draft' && <Banner>{t('po.draftCampaignNote')}</Banner>}
      <div className="stats">
        <Stat value={s.completionPct === null ? '—' : `${s.completionPct}%`} label={t('po.completion')} />
        <Stat value={s.attested} label={t('po.st.attested')} />
        <Stat value={s.pending} label={t('po.st.pending')} />
        <Stat value={s.declined} label={t('po.st.declined')} tone={s.declined ? 'high' : undefined} />
        <Stat value={s.overdue} label={t('po.st.overdue')} tone={s.overdue ? 'critical' : undefined} />
        <Stat value={s.excused} label={t('po.st.excused')} />
      </div>
      {c.byOrgUnit.length > 0 && (
        <Section title={t('po.byUnit')}>
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('po.byUnit')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('po.unit')}</th>
                  <th scope="col" className="num">
                    {t('po.people')}
                  </th>
                  <th scope="col" className="num">
                    {t('po.st.attested')}
                  </th>
                  <th scope="col" className="num">
                    {t('po.completion')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {c.byOrgUnit.map((u) => (
                  <tr key={u.orgUnitId}>
                    <td>{u.name}</td>
                    <td className="num">{u.total}</td>
                    <td className="num">{u.attested}</td>
                    <td className="num">{u.total ? `${Math.round((u.attested / u.total) * 100)}%` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
      <Section title={t('po.answers')}>
        <div className="pills" role="group" aria-label={t('po.answers')}>
          {RESPONSE_FILTERS.map((k) => (
            <button key={k || 'all'} type="button" className="pill" aria-pressed={status === k} onClick={() => setParams(k ? { status: k } : {}, { replace: true })}>
              {k ? t(`po.st.${k}`) : t('po.everyone')}
            </button>
          ))}
        </div>
        {rq.isPending ? (
          <Loading />
        ) : rq.isError ? (
          <ErrorState error={rq.error} onRetry={() => void rq.refetch()} />
        ) : rq.data.length === 0 ? (
          <p className="muted">{t('po.noAnswers')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('po.answers')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '32%' }}>
                    {t('po.person')}
                  </th>
                  <th scope="col">{t('po.unit')}</th>
                  <th scope="col">{t('po.answer')}</th>
                  <th scope="col">{t('po.when')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('po.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rq.data.map((r) => (
                  <tr key={r.userId}>
                    <td>
                      <b>{r.name}</b>
                      <span className="t__sub">{r.email}</span>
                    </td>
                    <td>{r.orgUnit}</td>
                    <td>
                      {r.status === 'attested' ? (
                        <SeverityChip status band="LOW" label={t('po.st.attested')} />
                      ) : r.status === 'declined' ? (
                        <SeverityChip status band="HIGH" label={t('po.st.declined')} />
                      ) : (
                        t(`po.st.${r.status}`)
                      )}
                      {r.comment && <span className="t__sub">{r.comment}</span>}
                    </td>
                    <td>{r.answeredAt ? f.date(r.answeredAt) : '—'}</td>
                    <td>
                      {c.status === 'open' && (r.status === 'pending' || r.status === 'overdue') && r.userId !== me.data?.user.id && (
                        <Button size="small" variant="quiet" aria-label={t('po.excuseNamed', { name: r.name })} onClick={() => setExcusing({ userId: r.userId, name: r.name })}>
                          {t('po.excuse')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {excusing && (
        <FormDialog
          open
          title={t('po.excuseTitle', { name: excusing.name })}
          description={t('po.excuseIntro')}
          submitLabel={t('po.excuse')}
          busy={excuse.isPending}
          error={excuse.formError}
          onClose={() => setExcusing(null)}
          onSubmit={() => reason.trim().length >= 5 && excuse.mutate(undefined)}
        >
          <TextAreaField label={t('po.reason')} required rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} hint={t('po.excuseHint')} />
        </FormDialog>
      )}
      {closing && (
        <FormDialog
          open
          title={t('po.closeCampaign')}
          description={t('po.closeIntro', { count: s.pending })}
          submitLabel={t('po.closeCampaign')}
          busy={close.isPending}
          error={close.formError}
          onClose={() => setClosing(false)}
          onSubmit={() => close.mutate(undefined)}
        >
          <p className="muted">{t('po.closeNote')}</p>
        </FormDialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- coverage

const COVER_BAND = { covered: 'LOW', control_only: 'MEDIUM', gap: 'HIGH', not_applicable: null } as const;

/** UAU-06: which requirements of a framework have a policy in force behind them. */
export function CoveragePage() {
  const { t } = useTranslation();
  const me = useMe();
  const units = useOrgTree();
  const frameworks = useFrameworks();
  const [params, setParams] = useSearchParams();
  const root = (units.data ?? []).find((u) => !u.parentId)?.id ?? '';
  const frameworkId = params.get('framework') ?? '';
  const orgUnitId = params.get('unit') ?? me.data?.user.orgUnitId ?? root;
  const [onlyGaps, setOnlyGaps] = useState(false);
  const cov = usePolicyCoverage(frameworkId, orgUnitId);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const items = (cov.data?.items ?? []).filter((i) => !onlyGaps || i.policyStatus === 'gap' || i.policyStatus === 'control_only');
  return (
    <>
      <PageHeader title={t('po.coverageTitle')} intro={t('po.coverageIntro')} />
      <div className="panel filters">
        <div className="filters__row">
          <SelectField
            label={t('po.framework')}
            filter
            placeholder={t('field.choose')}
            options={(frameworks.data ?? []).map((fw) => ({ value: fw.id, label: fw.name }))}
            value={frameworkId}
            onChange={(e) => set('framework', e.target.value)}
          />
          <SelectField label={t('po.unit')} filter options={orgOptions(units.data)} value={orgUnitId} onChange={(e) => set('unit', e.target.value)} />
          <CheckboxField label={t('po.onlyGaps')} checked={onlyGaps} onChange={(e) => setOnlyGaps(e.target.checked)} />
        </div>
        {!frameworkId ? (
          <Empty title={t('po.chooseFramework')} body={t('po.chooseFrameworkBody')} />
        ) : cov.isPending ? (
          <Loading />
        ) : cov.isError ? (
          <ErrorState error={cov.error} onRetry={() => void cov.refetch()} />
        ) : (
          <>
            <div className="stats">
              {(['covered', 'control_only', 'gap', 'not_applicable'] as const).map((k) => (
                <Stat key={k} value={cov.data.summary[k]} label={t(`po.cov.${k}`)} tone={k === 'gap' && cov.data.summary.gap ? 'high' : undefined} />
              ))}
            </div>
            {items.length === 0 ? (
              <p className="muted">{t('po.noGaps')}</p>
            ) : (
              <div className="table-wrap">
                <table className="t">
                  <caption className="visually-hidden">{t('po.coverageTitle')}</caption>
                  <thead>
                    <tr>
                      <th scope="col" style={{ width: '44%' }}>
                        {t('po.requirement')}
                      </th>
                      <th scope="col">{t('po.coverageLabel')}</th>
                      <th scope="col">{t('po.policies')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((i) => (
                      <tr key={i.requirementId}>
                        <td>
                          <span className="num muted">{i.ref}</span> {i.title}
                        </td>
                        <td>{COVER_BAND[i.policyStatus] ? <SeverityChip band={COVER_BAND[i.policyStatus]} label={t(`po.cov.${i.policyStatus}`)} /> : t(`po.cov.${i.policyStatus}`)}</td>
                        <td>
                          {i.policies.length === 0
                            ? i.controls
                              ? t('po.controlsOnly', { count: i.controls })
                              : '—'
                            : i.policies.map((p, n) => (
                                <span key={`${p.policyId}-${p.via}`}>
                                  {n > 0 && ', '}
                                  <Link to={`/policies/${p.policyId}`}>{p.title}</Link>
                                  {p.via === 'control' && <span className="muted"> {t('po.viaControl')}</span>}
                                </span>
                              ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
