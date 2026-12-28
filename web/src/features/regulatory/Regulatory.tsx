import { useState } from 'react';
import { Link, Outlet, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { aik, useRegChange, useRegChanges, useRegFeeds, useSuggestions } from '../../api/ai-queries';
import { api, data, ifMatch } from '../../api/client';
import type { RegChange, RegChangeStatus, RegFeed } from '../../api/models';
import { ObjectPicker, type Picked } from '../../forms/ObjectPicker';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { SuggestionCard, useAiAvailable } from '../ai/Suggestions';

const STATUSES: RegChangeStatus[] = ['new', 'in_review', 'impact', 'no_impact', 'closed'];

export function RegLayout() {
  const { t } = useTranslation();
  return (
    <div className="area">
      <SubNav
        label={t('rc.nav.label')}
        items={[
          { to: '/regulatory', label: t('rc.nav.changes'), end: true },
          { to: '/regulatory/feeds', label: t('rc.nav.feeds') },
        ]}
      />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

/** RCM-03: what regulators published, where each item is in review, and what it changed. */
export function RegChangesPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const [status, setStatus] = useState<RegChangeStatus | ''>('');
  const [regulator, setRegulator] = useState('');
  const list = useRegChanges({ ...(status ? { status } : {}), ...(regulator ? { regulator } : {}) });
  const feeds = useRegFeeds();
  const names = usePeopleNames((list.data ?? []).map((c) => c.reviewerId ?? '').filter(Boolean));
  const regulators = [...new Set((feeds.data ?? []).map((x) => x.regulator))].sort();
  return (
    <>
      <PageHeader title={t('rc.title')} intro={t('rc.intro')} />
      <div className="panel filters">
        <div className="filters__row">
          <div className="pills" role="group" aria-label={t('rc.status')}>
            {(['', ...STATUSES] as const).map((s) => (
              <button key={s || 'all'} type="button" className="pill" aria-pressed={status === s} onClick={() => setStatus(s)}>
                {s ? t(`rc.statusOf.${s}`) : t('rc.all')}
              </button>
            ))}
          </div>
          <SelectField
            label={t('rc.regulator')}
            filter
            placeholder={t('rc.allRegulators')}
            value={regulator}
            onChange={(e) => setRegulator(e.target.value)}
            options={regulators.map((r) => ({ value: r, label: r }))}
          />
        </div>
      </div>
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('rc.none')} body={t('rc.noneBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('rc.title')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '50%' }}>
                    {t('rc.change')}
                  </th>
                  <th scope="col">{t('rc.state')}</th>
                  <th scope="col">{t('rc.reviewer')}</th>
                  <th scope="col">{t('rc.received')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/regulatory/${c.id}`} style={{ fontWeight: 600 }}>
                        {c.title}
                      </Link>
                      <span className="t__sub">
                        <span className="num">{c.changeNo}</span> · {c.regulator}
                        {c.publishedAt && ` · ${t('rc.published', { date: f.date(c.publishedAt) })}`}
                      </span>
                    </td>
                    <td>{t(`rc.statusOf.${c.status}`)}</td>
                    <td>{c.reviewerId ? names(c.reviewerId) : <span className="muted">{t('rc.unassigned')}</span>}</td>
                    <td>{f.shortDate(c.createdAt)}</td>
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

export function RegChangePage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const c = useRegChange(id);
  const ai = useAiAvailable('reg_summary');
  const sugg = useSuggestions({ targetId: id }, ai.on);
  const names = usePeopleNames(c.data ? [c.data.reviewerId ?? '', c.data.decidedBy ?? '', ...c.data.impacts.map((i) => i.addedBy), ...c.data.issues.map((i) => i.ownerId)].filter(Boolean) : []);
  const [dialog, setDialog] = useState<'' | 'assign' | 'impact' | 'decide'>('');
  const inv = [aik.change(id), aik.changes];
  const analyse = useApiMutation({ fn: async () => data(await api.POST('/v1/reg-changes/{id}/analyse', { params: { path: { id } } })), invalidate: [...inv, aik.suggestions], success: t('ai.ready') });
  if (c.isPending) return <Loading />;
  if (c.isError) return <ErrorState error={c.error} onRetry={() => void c.refetch()} />;
  const x = c.data;
  const canReview = p.can('REG_CHANGE', 'REVIEW');
  const open = x.status === 'new' || x.status === 'in_review';
  const pending = (sugg.data ?? []).filter((s) => s.status === 'pending');
  return (
    <>
      <PageHeader
        back={<Link to="/regulatory">{t('rc.nav.changes')}</Link>}
        title={x.title}
        intro={
          <>
            <span className="num">{x.changeNo}</span> · {x.regulator} · {t(`rc.statusOf.${x.status}`)}
            {x.publishedAt && ` · ${t('rc.published', { date: f.date(x.publishedAt) })}`}
          </>
        }
        actions={
          open && (
            <>
              {canReview && x.status === 'in_review' && (
                <Button variant="primary" onClick={() => setDialog('decide')}>
                  {t('rc.decide')}
                </Button>
              )}
              {ai.on && (canReview || p.can('REG_CHANGE', 'CHANGE')) && (
                <Button busy={analyse.isPending} onClick={() => analyse.mutate(undefined)}>
                  {t('rc.analyse')}
                </Button>
              )}
              {canReview && <Button onClick={() => setDialog('assign')}>{x.reviewerId ? t('rc.reassign') : t('rc.assign')}</Button>}
            </>
          )
        }
      />
      {analyse.formError && <Banner tone="critical">{analyse.formError}</Banner>}
      {x.status === 'new' && <Banner>{t('rc.needsReviewer')}</Banner>}
      <Facts
        items={[
          [t('rc.reviewer'), x.reviewerId ? names(x.reviewerId) : t('rc.unassigned')],
          [
            t('rc.source'),
            x.url ? (
              <a href={x.url} target="_blank" rel="noreferrer noopener">
                {t('rc.openSource')}
              </a>
            ) : (
              t('rc.noSource')
            ),
          ],
          [t('rc.received'), f.dateTime(x.createdAt)],
          ...(x.decidedAt ? ([[t('rc.decided'), t('rc.decidedText', { who: names(x.decidedBy!), when: f.date(x.decidedAt) })]] as [string, string][]) : []),
        ]}
      />
      {x.decisionNote && (
        <Section title={t('rc.decisionNote')}>
          <p className="prose">{x.decisionNote}</p>
        </Section>
      )}
      <Section title={t('rc.what')}>
        {x.summary ? <p className="prose">{x.summary}</p> : <p className="muted">{t('rc.noSummary')}</p>}
        {x.excerpt && (
          <>
            <h3 className="sub-head">{t('rc.excerpt')}</h3>
            <p className="prose small">{x.excerpt}</p>
          </>
        )}
      </Section>
      {ai.on && pending.length > 0 && (
        <Section title={t('rc.aiSuggestions')}>
          <div className="stack">
            {pending.map((s) => (
              <SuggestionCard key={s.id} s={s} invalidate={inv} />
            ))}
          </div>
        </Section>
      )}
      <Section
        title={t('rc.impacts')}
        actions={
          canReview &&
          open && (
            <Button size="small" onClick={() => setDialog('impact')}>
              {t('rc.addImpact')}
            </Button>
          )
        }
      >
        {x.impacts.length === 0 ? (
          <p className="muted">{t('rc.noImpacts')}</p>
        ) : (
          <ul className="plain rows">
            {x.impacts.map((i) => (
              <li key={i.requirementId}>
                <span>
                  <span className="num">{i.ref}</span> {i.title}
                  <span className="t__sub">
                    {i.framework}
                    {i.note && ` · ${i.note}`} · {t('rc.addedBy', { who: names(i.addedBy) })}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('rc.issues')}>
        {x.issues.length === 0 ? (
          <p className="muted">{x.status === 'impact' ? t('rc.noIssuesImpact') : t('rc.noIssues')}</p>
        ) : (
          <ul className="plain rows">
            {x.issues.map((i) => (
              <li key={i.id}>
                <span>
                  <Link to={`/events/issues/${i.id}`}>
                    <span className="num">{i.issueNo}</span> {i.title}
                  </Link>
                  <span className="t__sub">
                    {names(i.ownerId)} · {i.status}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {x.status === 'impact' && <p className="small muted">{t('rc.closesWhen')}</p>}
      </Section>
      {dialog === 'assign' && <AssignDialog c={x} onClose={() => setDialog('')} />}
      {dialog === 'impact' && <ImpactDialog c={x} onClose={() => setDialog('')} />}
      {dialog === 'decide' && <DecideDialog c={x} onClose={() => setDialog('')} />}
    </>
  );
}

function AssignDialog({ c, onClose }: { c: RegChange; onClose: () => void }) {
  const { t } = useTranslation();
  const [who, setWho] = useState<Person | null>(null);
  const [shown, setShown] = useState(false);
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/reg-changes/{id}/assign', { params: { path: { id: c.id } }, body: { reviewerId: who!.id } as never })),
    invalidate: [aik.change(c.id), aik.changes],
    success: t('rc.assigned'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('rc.assignTitle')}
      description={t('rc.assignIntro')}
      submitLabel={t('rc.assign')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (who) m.mutate(undefined);
      }}
    >
      <PersonPicker label={t('rc.reviewer')} required value={who} onChange={setWho} error={shown && !who ? t('rc.err.reviewer') : undefined} />
    </FormDialog>
  );
}

function ImpactDialog({ c, onClose }: { c: RegChange; onClose: () => void }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<Picked>({ type: 'REQUIREMENT', id: '' });
  const [note, setNote] = useState('');
  const [shown, setShown] = useState(false);
  const m = useApiMutation({
    fn: async () => data(await api.PUT('/v1/reg-changes/{id}/impacts', { params: { path: { id: c.id } }, body: { requirementId: picked.id, ...(note.trim() ? { note: note.trim() } : {}) } as never })),
    invalidate: [aik.change(c.id)],
    success: t('rc.impactAdded'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('rc.addImpact')}
      description={t('rc.impactIntro')}
      submitLabel={t('rc.addImpact')}
      busy={m.isPending}
      error={m.formError ?? (shown && !picked.id ? t('rc.err.requirement') : undefined)}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (picked.id) m.mutate(undefined);
      }}
    >
      <ObjectPicker types={['REQUIREMENT']} value={picked} onChange={setPicked} />
      <TextAreaField label={t('rc.impactNote')} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
    </FormDialog>
  );
}

function DecideDialog({ c, onClose }: { c: RegChange; onClose: () => void }) {
  const { t } = useTranslation();
  const [decision, setDecision] = useState<'impact' | 'no_impact'>(c.impacts.length ? 'impact' : 'no_impact');
  const [note, setNote] = useState('');
  const [days, setDays] = useState('60');
  const [shown, setShown] = useState(false);
  const n = Number(days);
  const errs = {
    note: note.trim().length < 10 ? t('rc.err.note') : undefined,
    days: decision === 'impact' && (!Number.isInteger(n) || n < 1 || n > 365) ? t('rc.err.days') : undefined,
    impacts: decision === 'impact' && c.impacts.length === 0 ? t('rc.err.noImpacts') : undefined,
  };
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/reg-changes/{id}/decision', {
          params: { path: { id: c.id } },
          headers: ifMatch(c.version),
          body: { decision, note: note.trim(), ...(decision === 'impact' ? { dueInDays: n } : {}) } as never,
        }),
      ),
    invalidate: [aik.change(c.id), aik.changes],
    success: decision === 'impact' ? t('rc.decidedImpact') : t('rc.decidedNone'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('rc.decideTitle')}
      description={t('rc.decideIntro')}
      submitLabel={t('rc.saveDecision')}
      busy={m.isPending}
      error={m.formError ?? (shown ? errs.impacts : undefined)}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!errs.note && !errs.days && !errs.impacts) m.mutate(undefined);
      }}
    >
      <fieldset className="checks">
        <legend>{t('rc.outcome')}</legend>
        {(['impact', 'no_impact'] as const).map((d) => (
          <label key={d} className="radio">
            <input type="radio" name="decision" value={d} checked={decision === d} onChange={() => setDecision(d)} />
            <span>
              {t(`rc.outcomeOf.${d}`)}
              <span className="field__hint">{d === 'impact' ? t('rc.impactHint', { count: c.impacts.length }) : t('rc.noImpactHint')}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <TextAreaField label={t('rc.why')} required rows={3} value={note} onChange={(e) => setNote(e.target.value)} error={shown ? errs.note : undefined} />
      {decision === 'impact' && (
        <TextField label={t('rc.dueIn')} required inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} error={shown ? errs.days : undefined} hint={t('rc.dueInHint')} />
      )}
    </FormDialog>
  );
}

/** RCM-01: where regulatory items come from, polled hourly or posted by hand. */
export function FeedsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const feeds = useRegFeeds();
  const [dialog, setDialog] = useState<{ kind: 'new' } | { kind: 'intake'; feed: RegFeed } | null>(null);
  const canChange = p.can('REG_CHANGE', 'CHANGE');
  const toggle = useApiMutation({
    fn: async (x: RegFeed) => data(await api.PATCH('/v1/reg-feeds/{id}', { params: { path: { id: x.id } }, body: { enabled: !x.enabled } as never })),
    invalidate: [aik.feeds],
    success: (r) => ((r as RegFeed).enabled ? t('rc.feedOn') : t('rc.feedOff')),
  });
  const poll = useApiMutation({
    fn: async (x: RegFeed) => data<{ found: number; added: number }>(await api.POST('/v1/reg-feeds/{id}/poll', { params: { path: { id: x.id } } })),
    invalidate: [aik.feeds, aik.changes],
    success: (r) => t('rc.polled', { found: r.found, count: r.added }),
  });
  return (
    <>
      <PageHeader
        title={t('rc.feedsTitle')}
        intro={t('rc.feedsIntro')}
        actions={
          canChange && (
            <Button variant="primary" onClick={() => setDialog({ kind: 'new' })}>
              {t('rc.newFeed')}
            </Button>
          )
        }
      />
      {(toggle.formError || poll.formError) && <Banner tone="critical">{toggle.formError ?? poll.formError}</Banner>}
      <div className="panel">
        {feeds.isPending ? (
          <Loading />
        ) : feeds.isError ? (
          <ErrorState error={feeds.error} onRetry={() => void feeds.refetch()} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('rc.feedsTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('rc.feed')}</th>
                  <th scope="col">{t('rc.kind')}</th>
                  <th scope="col">{t('rc.lastPolled')}</th>
                  <th scope="col">{t('rc.feedState')}</th>
                  {canChange && (
                    <th scope="col">
                      <span className="visually-hidden">{t('rc.actions')}</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {feeds.data.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <b>{x.regulator}</b> {x.name}
                      {x.note && <span className="t__sub">{x.note}</span>}
                    </td>
                    <td>{t(`rc.kindOf.${x.kind}`)}</td>
                    <td>
                      {x.kind === 'manual' ? '—' : x.lastPolledAt ? f.dateTime(x.lastPolledAt) : t('rc.never')}
                      {x.lastStatus && x.lastStatus !== 'ok' && <span className="t__sub">{x.lastStatus}</span>}
                    </td>
                    <td>{x.enabled ? t('rc.on') : t('rc.off')}</td>
                    {canChange && (
                      <td>
                        <span className="form-actions" style={{ margin: 0, flexWrap: 'nowrap' }}>
                          {x.kind === 'manual' ? (
                            <Button size="small" onClick={() => setDialog({ kind: 'intake', feed: x })} aria-label={t('rc.addItemsTo', { feed: `${x.regulator} ${x.name}` })}>
                              {t('rc.addItems')}
                            </Button>
                          ) : (
                            x.enabled && (
                              <Button
                                size="small"
                                busy={poll.isPending && poll.variables?.id === x.id}
                                onClick={() => poll.mutate(x)}
                                aria-label={t('rc.pollFeed', { feed: `${x.regulator} ${x.name}` })}
                              >
                                {t('rc.poll')}
                              </Button>
                            )
                          )}
                          <Button
                            size="small"
                            variant="quiet"
                            busy={toggle.isPending && toggle.variables?.id === x.id}
                            onClick={() => toggle.mutate(x)}
                            aria-label={t(x.enabled ? 'rc.turnOffFeed' : 'rc.turnOnFeed', { feed: `${x.regulator} ${x.name}` })}
                          >
                            {x.enabled ? t('rc.turnOff') : t('rc.turnOn')}
                          </Button>
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {dialog?.kind === 'new' && <FeedDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === 'intake' && <IntakeDialog feed={dialog.feed} onClose={() => setDialog(null)} />}
    </>
  );
}

function FeedDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({ regulator: '', name: '', kind: 'rss' as RegFeed['kind'], url: '', linkPattern: '', note: '', enabled: true });
  const [shown, setShown] = useState(false);
  const urlOk = (() => {
    try {
      return ['https:', 'http:'].includes(new URL(v.url).protocol);
    } catch {
      return false;
    }
  })();
  const errs = {
    regulator: v.regulator.trim().length < 2 ? t('rc.err.regulator') : undefined,
    name: v.name.trim().length < 2 ? t('rc.err.name') : undefined,
    url: v.kind !== 'manual' && !urlOk ? t('rc.err.url') : undefined,
    linkPattern: v.kind === 'html_links' && v.linkPattern.trim().length < 2 ? t('rc.err.pattern') : undefined,
  };
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/reg-feeds', {
          body: {
            regulator: v.regulator.trim(),
            name: v.name.trim(),
            kind: v.kind,
            enabled: v.enabled,
            ...(v.kind !== 'manual' ? { url: v.url.trim() } : {}),
            ...(v.kind === 'html_links' ? { linkPattern: v.linkPattern.trim() } : {}),
            ...(v.note.trim() ? { note: v.note.trim() } : {}),
          } as never,
        }),
      ),
    invalidate: [aik.feeds],
    success: t('rc.feedAdded'),
    onDone: onClose,
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <FormDialog
      open
      title={t('rc.newFeed')}
      description={t('rc.feedIntro')}
      submitLabel={t('rc.addFeed')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!Object.values(errs).some(Boolean)) m.mutate(undefined);
      }}
    >
      <div className="form-row">
        <TextField label={t('rc.regulator')} required value={v.regulator} onChange={set('regulator')} error={shown ? errs.regulator : undefined} hint={t('rc.regulatorHint')} />
        <TextField label={t('rc.feedName')} required value={v.name} onChange={set('name')} error={shown ? errs.name : undefined} />
      </div>
      <SelectField
        label={t('rc.kind')}
        value={v.kind}
        onChange={set('kind')}
        options={(['rss', 'html_links', 'manual'] as const).map((k) => ({ value: k, label: t(`rc.kindOf.${k}`) }))}
        hint={t(`rc.kindHint.${v.kind}`)}
      />
      {v.kind !== 'manual' && <TextField label={t('rc.url')} required type="url" value={v.url} onChange={set('url')} error={shown ? errs.url : undefined} />}
      {v.kind === 'html_links' && (
        <TextField label={t('rc.linkPattern')} required value={v.linkPattern} onChange={set('linkPattern')} error={shown ? errs.linkPattern : undefined} hint={t('rc.linkPatternHint')} />
      )}
      <TextAreaField label={t('rc.note')} rows={2} value={v.note} onChange={set('note')} />
      <CheckboxField label={t('rc.startOn')} checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />
    </FormDialog>
  );
}

function IntakeDialog({ feed, onClose }: { feed: RegFeed; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({ title: '', url: '', text: '' });
  const [shown, setShown] = useState(false);
  const urlBad = v.url.trim() !== '' && !/^https?:\/\/\S+$/.test(v.url.trim());
  const errs = { title: v.title.trim().length < 5 ? t('rc.err.title') : undefined, url: urlBad ? t('rc.err.url') : undefined };
  const m = useApiMutation({
    fn: async () =>
      data<{ added: number }>(
        await api.POST('/v1/reg-changes/intake', {
          body: { feedId: feed.id, items: [{ title: v.title.trim(), ...(v.url.trim() ? { url: v.url.trim() } : {}), ...(v.text.trim() ? { text: v.text.trim() } : {}) }] } as never,
        }),
      ),
    invalidate: [aik.changes],
    success: (r) => (r.added ? t('rc.itemAdded') : t('rc.itemDuplicate')),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('rc.intakeTitle', { feed: `${feed.regulator} ${feed.name}` })}
      description={t('rc.intakeIntro')}
      submitLabel={t('rc.addItem')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!errs.title && !errs.url) m.mutate(undefined);
      }}
    >
      <TextField label={t('rc.itemTitle')} required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} error={shown ? errs.title : undefined} />
      <TextField label={t('rc.url')} type="url" value={v.url} onChange={(e) => setV({ ...v, url: e.target.value })} error={shown ? errs.url : undefined} />
      <TextAreaField label={t('rc.itemText')} rows={6} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} hint={t('rc.itemTextHint')} />
    </FormDialog>
  );
}
