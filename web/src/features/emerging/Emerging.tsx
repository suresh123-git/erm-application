import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useCategories, useOrgTree } from '../../api/admin-queries';
import { aik, useEmergingRisk, useEmergingRisks, useSignals, useSuggestions } from '../../api/ai-queries';
import { api, data, ifMatch } from '../../api/client';
import type { EmergingRisk, EmergingRiskRow, Horizon, Signal } from '../../api/models';
import { useMe } from '../../api/queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { orgOptions } from '../admin/People';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { ChartFrame, TrendChart } from '../../ui/Charts';
import { SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { SuggestionCard, useAiAvailable } from '../ai/Suggestions';

const HORIZONS: Horizon[] = ['0-1y', '1-3y', '3-5y', '5y+'];
const VELOCITIES = ['slow', 'medium', 'fast'] as const;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** EMR-01: risks not yet in the register, watched until they are promoted or dismissed. */
export function EmergingRisksPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const list = useEmergingRisks();
  const names = usePeopleNames((list.data ?? []).map((e) => e.ownerId));
  const [creating, setCreating] = useState(false);
  const [show, setShow] = useState<'open' | 'all'>('open');
  const rows = (list.data ?? []).filter((e) => show === 'all' || e.status === 'watch' || e.status === 'assess');
  const today = isoDay(new Date());
  return (
    <>
      <PageHeader
        title={t('er.title')}
        intro={t('er.intro')}
        actions={
          p.can('EMERGING_RISK', 'CHANGE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('er.new')}
            </Button>
          )
        }
      />
      <div className="panel filters">
        <div className="pills" role="group" aria-label={t('er.show')}>
          {(['open', 'all'] as const).map((s) => (
            <button key={s} type="button" className="pill" aria-pressed={show === s} onClick={() => setShow(s)}>
              {t(`er.showOf.${s}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : rows.length === 0 ? (
          <Empty title={t('er.none')} body={t('er.noneBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('er.title')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '40%' }}>
                    {t('er.risk')}
                  </th>
                  <th scope="col">{t('er.horizon')}</th>
                  <th scope="col" className="num">
                    {t('er.impact')}
                  </th>
                  <th scope="col">{t('er.signalsTrend')}</th>
                  <th scope="col">{t('er.review')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link to={`/risks/emerging/${e.id}`} style={{ fontWeight: 600 }}>
                        {e.title}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{e.erNo}</span> · {t(`er.statusOf.${e.status}`)} · {names(e.ownerId)}
                      </span>
                    </td>
                    <td>
                      {t(`er.horizonOf.${e.horizon}`)}
                      <span className="t__sub">{t(`er.velocityOf.${e.velocity}`)}</span>
                    </td>
                    <td className="num">{t('er.outOf5', { n: e.potentialImpact })}</td>
                    <td>
                      {t('er.signalCount', { count: e.signals })}
                      <span className="t__sub">{t(`er.trend.${e.trend}`)}</span>
                    </td>
                    <td>
                      {f.date(e.reviewOn)}
                      {(e.status === 'watch' || e.status === 'assess') && e.reviewOn < today && <span className="tag tag-late">{t('er.reviewDue')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && <EmergingDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function EmergingDialog({ existing, onClose }: { existing?: EmergingRisk; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const me = useMe();
  const cats = useCategories();
  const names = usePeopleNames(existing ? [existing.ownerId] : []);
  const [v, setV] = useState({
    title: existing?.title ?? '',
    description: existing?.description ?? '',
    categoryId: existing?.categoryId ?? '',
    horizon: existing?.horizon ?? ('1-3y' as Horizon),
    velocity: existing?.velocity ?? ('medium' as (typeof VELOCITIES)[number]),
    potentialImpact: String(existing?.potentialImpact ?? 3),
    reviewOn: existing?.reviewOn ?? isoDay(new Date(Date.now() + 90 * 864e5)),
    status: (existing?.status === 'assess' ? 'assess' : 'watch') as 'watch' | 'assess',
  });
  const [owner, setOwner] = useState<Person | null>(existing ? { id: existing.ownerId, name: names(existing.ownerId), email: '', status: 'active' } : null);
  const ownerOrMe = owner ?? (me.data && !existing ? { id: me.data.user.id, name: me.data.user.name, email: me.data.user.email, status: 'active' } : null);
  const [shown, setShown] = useState(false);
  const errs = {
    title: v.title.trim().length < 3 ? t('er.err.title') : undefined,
    description: v.description.trim().length < 10 ? t('er.err.description') : undefined,
    reviewOn: !/^\d{4}-\d{2}-\d{2}$/.test(v.reviewOn) ? t('er.err.reviewOn') : undefined,
    owner: !ownerOrMe ? t('er.err.owner') : undefined,
  };
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const m = useApiMutation({
    fn: async () => {
      const body = {
        title: v.title.trim(),
        description: v.description.trim(),
        ...(v.categoryId ? { categoryId: v.categoryId } : {}),
        horizon: v.horizon,
        velocity: v.velocity,
        potentialImpact: Number(v.potentialImpact),
        ownerId: ownerOrMe!.id,
        reviewOn: v.reviewOn,
      };
      return existing
        ? data<EmergingRisk>(await api.PATCH('/v1/emerging-risks/{id}', { params: { path: { id: existing.id } }, headers: ifMatch(existing.version), body: { ...body, status: v.status } as never }))
        : data<EmergingRiskRow>(await api.POST('/v1/emerging-risks', { body: body as never }));
    },
    invalidate: [aik.emerging],
    success: existing ? t('er.saved') : t('er.created'),
    onDone: (r) => (existing ? onClose() : nav(`/risks/emerging/${r.id}`)),
  });
  return (
    <FormDialog
      open
      title={existing ? t('er.edit') : t('er.new')}
      description={t('er.dialogIntro')}
      submitLabel={existing ? t('er.save') : t('er.create')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField label={t('er.titleLabel')} required value={v.title} onChange={set('title')} error={shown ? errs.title : undefined} />
      <TextAreaField label={t('er.description')} required rows={3} value={v.description} onChange={set('description')} error={shown ? errs.description : undefined} hint={t('er.descriptionHint')} />
      <div className="form-row">
        <SelectField label={t('er.horizon')} value={v.horizon} onChange={set('horizon')} options={HORIZONS.map((h) => ({ value: h, label: t(`er.horizonOf.${h}`) }))} hint={t('er.horizonHint')} />
        <SelectField
          label={t('er.velocity')}
          value={v.velocity}
          onChange={set('velocity')}
          options={VELOCITIES.map((x) => ({ value: x, label: t(`er.velocityOf.${x}`) }))}
          hint={t('er.velocityHint')}
        />
        <SelectField label={t('er.impact')} value={v.potentialImpact} onChange={set('potentialImpact')} options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: t(`er.impactOf.${n}`) }))} />
      </div>
      <div className="form-row">
        <SelectField
          label={t('er.category')}
          placeholder={t('er.noCategory')}
          value={v.categoryId}
          onChange={set('categoryId')}
          options={(cats.data ?? []).filter((c) => c.active !== false).map((c) => ({ value: c.id, label: c.name }))}
        />
        <TextField label={t('er.reviewOn')} required type="date" value={v.reviewOn} onChange={set('reviewOn')} error={shown ? errs.reviewOn : undefined} />
      </div>
      {existing && <SelectField label={t('er.stage')} value={v.status} onChange={set('status')} options={(['watch', 'assess'] as const).map((s) => ({ value: s, label: t(`er.statusOf.${s}`) }))} />}
      <PersonPicker label={t('er.owner')} required value={ownerOrMe} onChange={setOwner} error={shown ? errs.owner : undefined} />
    </FormDialog>
  );
}

export function EmergingRiskPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const e = useEmergingRisk(id);
  const cats = useCategories();
  const names = usePeopleNames(e.data ? [e.data.ownerId, e.data.createdBy] : []);
  const [dialog, setDialog] = useState<'' | 'edit' | 'promote' | 'dismiss'>('');
  if (e.isPending) return <Loading />;
  if (e.isError) return <ErrorState error={e.error} onRetry={() => void e.refetch()} />;
  const x = e.data;
  const open = x.status === 'watch' || x.status === 'assess';
  const canChange = p.can('EMERGING_RISK', 'CHANGE');
  const months = x.trend.months;
  return (
    <>
      <PageHeader
        back={<Link to="/risks/emerging">{t('er.title')}</Link>}
        title={x.title}
        intro={
          <>
            <span className="num">{x.erNo}</span> · {t(`er.statusOf.${x.status}`)} · {t(`er.trend.${x.trend.direction}`)}
          </>
        }
        actions={
          canChange &&
          open && (
            <>
              <Button variant="primary" onClick={() => setDialog('promote')}>
                {t('er.promote')}
              </Button>
              <Button onClick={() => setDialog('edit')}>{t('er.edit')}</Button>
              <Button variant="quiet" onClick={() => setDialog('dismiss')}>
                {t('er.dismiss')}
              </Button>
            </>
          )
        }
      />
      {x.status === 'promoted' && x.promotedRiskId && (
        <Banner>
          {t('er.promotedBanner')} <Link to={`/risks/${x.promotedRiskId}`}>{t('er.openRisk')}</Link>
        </Banner>
      )}
      {x.status === 'dismissed' && <Banner>{t('er.dismissedBanner', { reason: x.dismissedReason })}</Banner>}
      <p className="prose">{x.description}</p>
      <Facts
        items={[
          [t('er.horizon'), t(`er.horizonOf.${x.horizon}`)],
          [t('er.velocity'), t(`er.velocityOf.${x.velocity}`)],
          [t('er.impact'), t(`er.impactOf.${x.potentialImpact}`)],
          [t('er.category'), cats.data?.find((c) => c.id === x.categoryId)?.name ?? t('er.noCategory')],
          [t('er.owner'), names(x.ownerId)],
          [t('er.reviewOn'), f.date(x.reviewOn)],
        ]}
      />
      <Section title={t('er.signals')}>
        <p className="small muted">{t('er.trendText', { last: x.trend.lastThreeMonths, prev: x.trend.previousThreeMonths })}</p>
        {months.length > 0 && (
          <ChartFrame
            title={t('er.perMonth')}
            table={
              <div className="table-wrap">
                <table className="t">
                  <caption className="visually-hidden">{t('er.perMonth')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('er.month')}</th>
                      <th scope="col" className="num">
                        {t('er.signalsN')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {months.map((m) => (
                      <tr key={m.month}>
                        <td>{f.shortDate(`${m.month}-01`)}</td>
                        <td className="num">{m.n}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            }
          >
            <TrendChart
              periods={months.map((m) => m.month)}
              series={[{ key: 'n', label: t('er.signalsN'), values: months.map((m) => m.n) }]}
              format={(n) => String(Math.round(n))}
              label={t('er.perMonthLabel')}
              periodLabel={(p2) => f.shortDate(`${p2}-01`).replace(/^\d+\s/, '')}
              height={200}
              integer
            />
          </ChartFrame>
        )}
        {x.signals.length === 0 ? (
          <p className="muted">{t('er.noSignals')}</p>
        ) : (
          <ul className="plain rows">
            {x.signals.map((s) => (
              <li key={s.id}>
                <span>
                  {s.url ? (
                    <a href={s.url} target="_blank" rel="noreferrer noopener">
                      {s.title}
                    </a>
                  ) : (
                    s.title
                  )}
                  <span className="t__sub">
                    {s.source} · {f.date(s.publishedAt)}
                    {s.trend && ` · ${t(`er.trend.${s.trend}`)}`}
                    {s.taggedBy && ` · ${t(`er.taggedBy.${s.taggedBy}`)}`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === 'edit' && <EmergingDialog existing={x} onClose={() => setDialog('')} />}
      {dialog === 'promote' && <PromoteDialog e={x} onClose={() => setDialog('')} />}
      {dialog === 'dismiss' && <DismissDialog e={x} onClose={() => setDialog('')} />}
    </>
  );
}

function PromoteDialog({ e, onClose }: { e: EmergingRisk; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const org = useOrgTree();
  const cats = useCategories();
  const [orgUnitId, setOrg] = useState('');
  const [categoryId, setCat] = useState(e.categoryId ?? '');
  const [shown, setShown] = useState(false);
  const m = useApiMutation({
    fn: async () =>
      data<{ risk: { id: string; riskNo: string } }>(
        await api.POST('/v1/emerging-risks/{id}/promote', { params: { path: { id: e.id } }, body: { orgUnitId, ...(categoryId ? { categoryId } : {}) } as never }),
      ),
    invalidate: [aik.emerging, ['risks']],
    success: (r) => t('er.promoted', { risk: r.risk.riskNo }),
    onDone: (r) => nav(`/risks/${r.risk.id}`),
  });
  return (
    <FormDialog
      open
      title={t('er.promoteTitle')}
      description={t('er.promoteIntro')}
      submitLabel={t('er.promote')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (orgUnitId && categoryId) m.mutate(undefined);
      }}
    >
      <SelectField
        label={t('er.unit')}
        required
        placeholder={t('er.chooseUnit')}
        value={orgUnitId}
        onChange={(ev) => setOrg(ev.target.value)}
        options={orgOptions(org.data)}
        error={shown && !orgUnitId ? t('er.err.unit') : undefined}
      />
      {/* The register needs a category, so the dialog asks for one when the emerging risk has none. */}
      <SelectField
        label={t('er.category')}
        required
        placeholder={t('er.chooseCategory')}
        value={categoryId}
        onChange={(ev) => setCat(ev.target.value)}
        options={(cats.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
        hint={t('er.categoryHint')}
        error={shown && !categoryId ? t('er.err.category') : undefined}
      />
    </FormDialog>
  );
}

function DismissDialog({ e, onClose }: { e: EmergingRisk; onClose: () => void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState(false);
  const err = reason.trim().length < 10 ? t('er.err.reason') : undefined;
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/emerging-risks/{id}/dismiss', { params: { path: { id: e.id } }, body: { reason: reason.trim() } as never })),
    invalidate: [aik.emerging, aik.emergingOne(e.id)],
    success: t('er.dismissed'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('er.dismissTitle')}
      description={t('er.dismissIntro')}
      submitLabel={t('er.dismiss')}
      danger
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!err) m.mutate(undefined);
      }}
    >
      <TextAreaField label={t('er.reason')} required rows={3} value={reason} onChange={(ev) => setReason(ev.target.value)} error={shown ? err : undefined} />
    </FormDialog>
  );
}

/** EMR-02: outside signals, tagged to emerging risks and the taxonomy, by a person or by AI. */
export function SignalsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const signals = useSignals();
  const er = useEmergingRisks();
  const cats = useCategories();
  const ai = useAiAvailable('signal_tags');
  const sugg = useSuggestions({ kind: 'signal_tags', status: 'pending' }, ai.on);
  const [tagging, setTagging] = useState<Signal | null>(null);
  const [adding, setAdding] = useState(false);
  const canChange = p.can('EMERGING_RISK', 'CHANGE');
  const pendingFor = (id: string) => (sugg.data ?? []).find((s) => s.targetId === id);
  const erName = (id: string | null) => er.data?.find((e) => e.id === id);
  return (
    <>
      <PageHeader
        back={<Link to="/risks/emerging">{t('er.title')}</Link>}
        title={t('sg.title')}
        intro={t('sg.intro')}
        actions={
          canChange && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              {t('sg.add')}
            </Button>
          )
        }
      />
      <div className="panel">
        {signals.isPending ? (
          <Loading />
        ) : signals.isError ? (
          <ErrorState error={signals.error} onRetry={() => void signals.refetch()} />
        ) : signals.data.length === 0 ? (
          <Empty title={t('sg.none')} body={t('sg.noneBody')} />
        ) : (
          <ul className="plain sg-list">
            {signals.data.map((s) => {
              const e = erName(s.emergingRiskId);
              const pend = pendingFor(s.id);
              return (
                <li key={s.id} className="sg-item">
                  <div className="sg-item__head">
                    <span>
                      {s.url ? (
                        <a href={s.url} target="_blank" rel="noreferrer noopener">
                          {s.title}
                        </a>
                      ) : (
                        <b>{s.title}</b>
                      )}
                      <span className="t__sub">
                        {s.source} · {f.date(s.publishedAt)}
                      </span>
                    </span>
                    {canChange && (
                      <Button size="small" variant="quiet" onClick={() => setTagging(s)} aria-label={t('sg.tagSignal', { title: s.title })}>
                        {t('sg.tag')}
                      </Button>
                    )}
                  </div>
                  <p className="small" style={{ margin: 0 }}>
                    {s.emergingRiskId || s.categoryId || s.trend ? (
                      <>
                        {e ? (
                          <Link to={`/risks/emerging/${e.id}`}>
                            <span className="num">{e.erNo}</span> {e.title}
                          </Link>
                        ) : (
                          t('sg.noEmerging')
                        )}
                        {' · '}
                        {cats.data?.find((c) => c.id === s.categoryId)?.name ?? t('er.noCategory')}
                        {s.trend && ` · ${t(`er.trend.${s.trend}`)}`}
                        {s.taggedBy && ` · ${t(`er.taggedBy.${s.taggedBy}`)}`}
                      </>
                    ) : (
                      <span className="muted">{t('sg.untagged')}</span>
                    )}
                  </p>
                  {pend && <SuggestionCard s={pend} />}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {tagging && <TagDialog s={tagging} onClose={() => setTagging(null)} />}
      {adding && <AddSignalDialog onClose={() => setAdding(false)} />}
    </>
  );
}

function TagDialog({ s, onClose }: { s: Signal; onClose: () => void }) {
  const { t } = useTranslation();
  const er = useEmergingRisks();
  const cats = useCategories();
  const [v, setV] = useState({ emergingRiskId: s.emergingRiskId ?? '', categoryId: s.categoryId ?? '', trend: s.trend ?? '' });
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/signals/{id}/tags', {
          params: { path: { id: s.id } },
          body: { emergingRiskId: v.emergingRiskId || null, categoryId: v.categoryId || null, trend: v.trend || null } as never,
        }),
      ),
    invalidate: [aik.signals, aik.emerging],
    success: t('sg.tagged'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('sg.tagTitle')} description={s.title} submitLabel={t('sg.saveTags')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <SelectField
        label={t('sg.emerging')}
        placeholder={t('sg.noEmerging')}
        value={v.emergingRiskId}
        onChange={(e) => setV({ ...v, emergingRiskId: e.target.value })}
        options={(er.data ?? []).filter((e) => e.status === 'watch' || e.status === 'assess').map((e) => ({ value: e.id, label: `${e.erNo} ${e.title}` }))}
      />
      <SelectField
        label={t('er.category')}
        placeholder={t('er.noCategory')}
        value={v.categoryId}
        onChange={(e) => setV({ ...v, categoryId: e.target.value })}
        options={(cats.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
      />
      <SelectField
        label={t('sg.direction')}
        placeholder={t('sg.noDirection')}
        value={v.trend}
        onChange={(e) => setV({ ...v, trend: e.target.value })}
        options={(['rising', 'stable', 'falling'] as const).map((x) => ({ value: x, label: t(`er.trend.${x}`) }))}
      />
    </FormDialog>
  );
}

function AddSignalDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const ai = useAiAvailable('signal_tags');
  const [v, setV] = useState({ title: '', url: '', publishedAt: isoDay(new Date()), body: '' });
  const [shown, setShown] = useState(false);
  const errs = {
    title: v.title.trim().length < 5 ? t('sg.err.title') : undefined,
    url: v.url.trim() && !/^https?:\/\/\S+$/.test(v.url.trim()) ? t('rc.err.url') : undefined,
    publishedAt: !/^\d{4}-\d{2}-\d{2}$/.test(v.publishedAt) ? t('sg.err.date') : undefined,
  };
  const m = useApiMutation({
    fn: async () =>
      data<{ added: number; duplicates: number; tagSuggestions: number }>(
        await api.POST('/v1/signals', {
          body: {
            source: 'manual',
            autoTag: ai.on,
            signals: [
              {
                externalId: `manual-${Date.now().toString(36)}`,
                title: v.title.trim(),
                ...(v.url.trim() ? { url: v.url.trim() } : {}),
                publishedAt: new Date(`${v.publishedAt}T09:00:00+05:30`).toISOString(),
                ...(v.body.trim() ? { body: v.body.trim() } : {}),
              },
            ],
          } as never,
        }),
      ),
    invalidate: [aik.signals, aik.suggestions],
    success: (r) => (r.tagSuggestions ? t('sg.addedWithSuggestion') : t('sg.added')),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('sg.add')}
      description={ai.on ? t('sg.addIntroAi') : t('sg.addIntro')}
      submitLabel={t('sg.addOne')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <TextField label={t('sg.headline')} required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} error={shown ? errs.title : undefined} />
      <div className="form-row">
        <TextField label={t('rc.url')} type="url" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} error={shown ? errs.url : undefined} />
        <TextField label={t('sg.published')} required type="date" value={v.publishedAt} onChange={(e) => setV({ ...v, publishedAt: e.target.value })} error={shown ? errs.publishedAt : undefined} />
      </div>
      <TextAreaField label={t('sg.body')} rows={4} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} />
    </FormDialog>
  );
}
