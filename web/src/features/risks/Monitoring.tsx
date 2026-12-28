import { useState } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useCategories, useOrgTree } from '../../api/admin-queries';
import type { ActionPlan, Indicator } from '../../api/models';
import { useMe } from '../../api/queries';
import { num, rk, useActions, useAppetite, useAppetiteStatus, useBreaches, useIndicators, useIndicatorValues } from '../../api/risk-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Meter, Sparkline } from '../../ui/Misc';
import { FormDialog, PageHeader, Section } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';

/* ---------- Appetite (URK-03 appetite view, APP-01..02 on the API) ---------- */

function NewAppetite({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const units = useOrgTree();
  const cats = useCategories();
  const [orgUnitId, setOrg] = useState('');
  const [categoryId, setCat] = useState('');
  const [statement, setStatement] = useState('');
  const [tolerance, setTolerance] = useState('');
  const m = useApiMutation({
    fn: async () => data(await api.POST('/v1/appetite', { body: { orgUnitId, categoryId: categoryId || null, statement: statement.trim(), toleranceScore: Number(tolerance), kriLimits: [] } })),
    invalidate: [rk.appetite],
    success: t('risk.appetiteCreated'),
    onDone: onClose,
  });
  const ok = orgUnitId && statement.trim().length >= 10 && tolerance !== '' && Number(tolerance) >= 0;
  return (
    <FormDialog open title={t('risk.newAppetite')} description={t('risk.newAppetiteIntro')} submitLabel={t('risk.saveDraft')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => ok && m.mutate(undefined)}>
      <SelectField label={t('admin.user.orgUnitId')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={orgUnitId} onChange={(e) => setOrg(e.target.value)} />
      <SelectField
        label={t('risk.category')}
        hint={t('risk.appetiteCategoryHint')}
        placeholder={t('risk.allCategories')}
        options={(cats.data ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.name}` }))}
        value={categoryId}
        onChange={(e) => setCat(e.target.value)}
      />
      <TextAreaField label={t('risk.statement')} required rows={4} minLength={10} maxLength={4000} hint={t('risk.statementHint')} value={statement} onChange={(e) => setStatement(e.target.value)} />
      <TextField label={t('risk.tolerance')} required inputMode="decimal" hint={t('risk.toleranceHint')} value={tolerance} onChange={(e) => setTolerance(e.target.value.replace(/[^\d.]/g, ''))} />
    </FormDialog>
  );
}

export function AppetitePage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const status = useAppetiteStatus();
  const all = useAppetite();
  const breaches = useBreaches();
  const [creating, setCreating] = useState(false);
  const approve = useApiMutation({
    fn: async (s: { id: string }) => data(await api.POST('/v1/appetite/{id}/approve', { params: { path: { id: s.id } } })),
    invalidate: [rk.appetite],
    success: t('risk.appetiteApproved'),
  });
  const drafts = (all.data ?? []).filter((a) => a.status === 'draft');
  const units = byId(useOrgTree().data);

  return (
    <>
      <PageHeader
        title={t('risk.nav.appetite')}
        intro={t('risk.appetiteIntro')}
        actions={
          <Can object="APPETITE" activity="CHANGE">
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('risk.newAppetite')}
            </Button>
          </Can>
        }
      />
      {approve.formError && <p className="field__error" role="alert">{approve.formError}</p>}

      <Section title={t('risk.againstAppetite')}>
        {status.isPending ? (
          <Loading lines={3} />
        ) : status.isError ? (
          <ErrorState error={status.error} onRetry={() => void status.refetch()} />
        ) : status.data.length === 0 ? (
          <Empty title={t('risk.noAppetite')} body={t('risk.noAppetiteBody')} />
        ) : (
          <ul className="plain appetite">
            {status.data.map((s) => {
              const worst = num(s.worstResidual) ?? 0;
              const tol = Number(s.toleranceScore);
              const open = Number(s.openBreaches ?? 0) + Number(s.openKriBreaches ?? 0);
              return (
                <li key={s.id} className={worst > tol ? 'is-over' : undefined}>
                  <div className="appetite__head">
                    <b>
                      {s.orgUnitName}
                      {s.categoryCode ? ` · ${s.categoryCode}` : ` · ${t('risk.allCategories')}`}
                    </b>
                    <span className={open ? 'appetite__breach' : 'muted'}>{open ? t('risk.breachesN', { count: open }) : t('risk.withinAppetite')}</span>
                  </div>
                  <p className="appetite__statement">{s.statement}</p>
                  <Meter value={worst} limit={tol} max={Math.max(25, tol * 1.6, worst)} label={t('risk.meterLabel', { worst, tol })} />
                  <span className="t__sub num">{t('risk.worstVsTolerance', { worst, tol })}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {drafts.length > 0 && (
        <Section title={t('risk.draftStatements')}>
          <ul className="plain rows">
            {drafts.map((d) => (
              <li key={d.id}>
                <span>
                  <b>{units.get(d.orgUnitId)?.name ?? ''}</b>
                  <span className="t__sub">{d.statement}</span>
                </span>
                <span className="num">{t('risk.toleranceN', { n: num(d.toleranceScore) })}</span>
                {perms.canAt('APPETITE', 'APPROVE', d.orgUnitId) && (
                  <Button size="small" busy={approve.isPending && approve.variables?.id === d.id} onClick={() => approve.mutate({ id: d.id })}>
                    {t('risk.approve')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title={t('risk.openBreaches')}>
        {breaches.isPending ? (
          <Loading lines={2} />
        ) : (breaches.data ?? []).length === 0 ? (
          <Empty title={t('risk.noBreaches')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('risk.openBreaches')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('risk.what')}</th>
                  <th scope="col">{t('risk.score')}</th>
                  <th scope="col">{t('risk.detected')}</th>
                </tr>
              </thead>
              <tbody>
                {breaches.data!.map((b) => (
                  <tr key={b.id}>
                    <td>
                      {b.riskId ? (
                        <Link to={`/risks/${b.riskId}`}>
                          <span className="num muted">{b.riskNo}</span> {b.title}
                        </Link>
                      ) : (
                        <>
                          <span className="num muted">{b.indicatorCode}</span> {b.indicatorName}
                          <span className="t__sub">{t('risk.indicatorLimit', { value: num(b.value) })}</span>
                        </>
                      )}
                    </td>
                    <td>{b.bandCode ? <SeverityChip band={b.bandCode} score={num(b.score)} /> : <span className="num">{num(b.value)}</span>}</td>
                    <td className="num muted">{f.shortDate(b.detectedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {creating && <NewAppetite onClose={() => setCreating(false)} />}
    </>
  );
}

/* ---------- Actions board ---------- */

const COLUMNS = ['open', 'in_progress', 'done'] as const;

function UpdateAction({ a, onClose }: { a: ActionPlan; onClose: () => void }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState(a.status);
  const [pct, setPct] = useState(String(a.pctDone));
  const [note, setNote] = useState('');
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PATCH('/v1/action-plans/{id}', {
          params: { path: { id: a.id } },
          headers: ifMatch(a.version),
          body: { status: status as 'open', pctDone: status === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(Number(pct) || 0))), completionNote: note.trim() || undefined },
        }),
      ),
    invalidate: [rk.actions, rk.risks],
    success: status === 'done' ? t('risk.actionDone') : t('risk.actionUpdated'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('risk.updateAction', { no: a.actionNo })} description={a.title} submitLabel={t('risk.saveChanges')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => (status !== 'done' || note.trim()) && m.mutate(undefined)}>
      <SelectField label={t('work.state')} options={['open', 'in_progress', 'done', 'cancelled'].map((s) => ({ value: s, label: t(`risk.actStatus.${s}`) }))} value={status} onChange={(e) => setStatus(e.target.value)} />
      {status !== 'done' && status !== 'cancelled' && <TextField label={t('risk.percentDone')} type="number" min={0} max={100} step={5} value={pct} onChange={(e) => setPct(e.target.value)} />}
      {(status === 'done' || status === 'cancelled') && (
        <TextAreaField label={t('risk.completionNote')} required={status === 'done'} rows={3} maxLength={4000} hint={a.evidenceRequired && status === 'done' ? t('risk.evidenceFirst') : undefined} value={note} onChange={(e) => setNote(e.target.value)} />
      )}
    </FormDialog>
  );
}

export function ActionsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const perms = usePermissions();
  const [mineOnly, setMineOnly] = useState(true);
  const actions = useActions(mineOnly && me.data ? { ownerId: me.data.user.id } : {});
  const names = usePeopleNames(actions.data?.map((a) => a.ownerId) ?? []);
  const [editing, setEditing] = useState<ActionPlan | null>(null);
  const rows = actions.data ?? [];
  const overdue = rows.filter((a) => a.overdue).length;

  return (
    <>
      <PageHeader title={t('risk.nav.actions')} intro={actions.data ? t('risk.actionsIntro', { count: rows.filter((a) => a.status !== 'done' && a.status !== 'cancelled').length, overdue }) : undefined} />
      <div className="pills" role="group" aria-label={t('risk.whose')}>
        <button type="button" className="pill" aria-pressed={mineOnly} onClick={() => setMineOnly(true)}>
          {t('risk.mineActions')}
        </button>
        {perms.can('ACTION_PLAN', 'DISPLAY') && (
          <button type="button" className="pill" aria-pressed={!mineOnly} onClick={() => setMineOnly(false)}>
            {t('risk.allActions')}
          </button>
        )}
      </div>
      {actions.isPending ? (
        <Loading />
      ) : actions.isError ? (
        <ErrorState error={actions.error} onRetry={() => void actions.refetch()} />
      ) : rows.length === 0 ? (
        <Empty title={t('risk.noActions')} body={t('risk.noActionsAnywhere')} />
      ) : (
        <div className="board">
          {COLUMNS.map((col) => {
            const items = rows.filter((a) => a.status === col).sort((x, y) => Number(y.overdue) - Number(x.overdue) || x.dueDate.localeCompare(y.dueDate));
            return (
              <section key={col} className="board__col" aria-labelledby={`col-${col}`}>
                <h2 id={`col-${col}`} className="board__title">
                  {t(`risk.actStatus.${col}`)} <span className="num muted">{items.length}</span>
                </h2>
                <ul className="plain stack" style={{ gap: 8 }}>
                  {items.map((a) => {
                    const mine = a.ownerId === me.data?.user.id;
                    const can = col !== 'done' && (mine || perms.canAt('ACTION_PLAN', 'CHANGE', a.orgUnitId));
                    return (
                      <li key={a.id} className={`card-action${a.overdue ? ' is-late' : ''}`}>
                        <span className="num muted">{a.actionNo}</span>
                        <b>{a.title}</b>
                        {a.parentType === 'RISK' && (
                          <Link to={`/risks/${a.parentId}`} className="t__sub">
                            {t('risk.openRisk')}
                          </Link>
                        )}
                        <span className="progress" role="progressbar" aria-valuenow={a.pctDone} aria-valuemin={0} aria-valuemax={100} aria-label={t('risk.progressOf', { title: a.title })}>
                          <span style={{ width: `${a.pctDone}%` }} />
                        </span>
                        <span className="card-action__foot">
                          <span>{mine ? t('risk.you') : names(a.ownerId)}</span>
                          <span className={a.overdue ? 'late' : 'muted'}>{a.overdue ? t('risk.overdueSince', { date: f.shortDate(a.dueDate) }) : col === 'done' && a.completedAt ? t('risk.doneOn', { date: f.shortDate(a.completedAt) }) : t('risk.dueOn', { date: f.shortDate(a.dueDate) })}</span>
                        </span>
                        {can && (
                          <Button size="small" variant="quiet" onClick={() => setEditing(a)} aria-label={t('risk.updateAction', { no: a.actionNo })}>
                            {t('risk.update')}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {editing && <UpdateAction a={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

/* ---------- Indicators ---------- */

function Capture({ i, onClose }: { i: Indicator; onClose: () => void }) {
  const { t } = useTranslation();
  const [periodEnd, setPeriod] = useState(new Date().toISOString().slice(0, 10));
  const [value, setValue] = useState('');
  const m = useApiMutation({
    fn: async () => data<{ status: string }>(await api.POST('/v1/indicators/{id}/values', { params: { path: { id: i.id } }, body: { periodEnd, value: Number(value) } })),
    invalidate: [rk.indicators, rk.values(i.id), rk.appetite],
    success: (r) => t('risk.captured', { status: t(`risk.rag.${r.status}`, { defaultValue: r.status }) }),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('risk.captureTitle', { name: i.name })}
      description={t('risk.captureIntro', { amber: num(i.amber), red: num(i.red), unit: i.unit, dir: t(`risk.dir.${i.direction}`) })}
      submitLabel={t('risk.capture')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => value !== '' && !Number.isNaN(Number(value)) && periodEnd && m.mutate(undefined)}
    >
      <TextField label={t('risk.periodEnd')} type="date" required value={periodEnd} onChange={(e) => setPeriod(e.target.value)} />
      <TextField label={t('risk.valueIn', { unit: i.unit })} required inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.-]/g, ''))} />
    </FormDialog>
  );
}

function NewIndicator({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const units = useOrgTree();
  const [v, setV] = useState({ code: '', kind: 'KRI', name: '', orgUnitId: '', unit: '', frequency: 'monthly', direction: 'higher_is_worse', amber: '', red: '' });
  const [owner, setOwner] = useState<Person | null>(null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/indicators', {
          body: { ...v, kind: v.kind as 'KRI', frequency: v.frequency as 'monthly', direction: v.direction as 'higher_is_worse', amber: Number(v.amber), red: Number(v.red), ownerId: owner?.id ?? me.data!.user.id, riskId: null, source: 'manual' },
        }),
      ),
    invalidate: [rk.indicators],
    success: t('risk.indicatorCreated'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('risk.newIndicator')} submitLabel={t('risk.createIndicator')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <div className="form-row">
        <TextField label={t('risk.code')} required hint={t('risk.codeHint')} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} error={m.fieldErrors.code} />
        <SelectField label={t('risk.indicatorKind')} options={[{ value: 'KRI', label: t('risk.kri') }, { value: 'KCI', label: t('risk.kci') }]} value={v.kind} onChange={set('kind')} />
      </div>
      <TextField label={t('risk.name')} required value={v.name} onChange={set('name')} error={m.fieldErrors.name} />
      <SelectField label={t('admin.user.orgUnitId')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={set('orgUnitId')} />
      <div className="form-row">
        <TextField label={t('risk.unit')} required placeholder="%" value={v.unit} onChange={set('unit')} />
        <SelectField label={t('risk.frequency')} options={['daily', 'weekly', 'monthly', 'quarterly'].map((x) => ({ value: x, label: t(`risk.freq.${x}`) }))} value={v.frequency} onChange={set('frequency')} />
      </div>
      <SelectField label={t('risk.direction')} options={['higher_is_worse', 'lower_is_worse'].map((x) => ({ value: x, label: t(`risk.dir.${x}`) }))} value={v.direction} onChange={set('direction')} />
      <div className="form-row">
        <TextField label={t('risk.amberAt')} required inputMode="decimal" value={v.amber} onChange={set('amber')} />
        <TextField label={t('risk.redAt')} required inputMode="decimal" value={v.red} onChange={set('red')} error={m.fieldErrors.red} />
      </div>
      <PersonPicker label={t('risk.owner')} hint={t('risk.ownerDefaultYou')} value={owner} onChange={setOwner} />
    </FormDialog>
  );
}

function IndicatorTile({ i, onCapture, canCapture }: { i: Indicator; onCapture: () => void; canCapture: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const v = useIndicatorValues(i.id);
  const values = (v.data ?? []).slice().sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).map((x) => Number(x.value));
  return (
    <li className={`kri kri--${i.lastStatus ?? 'none'}`}>
      <div className="kri__head">
        <span className="num muted">
          {i.code} · {i.kind}
        </span>
        <span className="kri__rag">{i.lastStatus ? t(`risk.rag.${i.lastStatus}`) : t('risk.noValue')}</span>
      </div>
      <b>{i.name}</b>
      <div className="kri__foot">
        <span>
          <span className="num kri__value">{num(i.lastValue) ?? '—'}</span> <span className="muted">{i.unit}</span>
        </span>
        <Sparkline values={values.slice(-12)} width={96} height={24} label={values.length > 1 ? t('risk.trend', { count: Math.min(12, values.length) }) : undefined} />
      </div>
      <span className="t__sub">
        {t('risk.limits', { amber: num(i.amber), red: num(i.red) })}
        {i.lastPeriod && ` · ${t('risk.asOf', { date: f.shortDate(i.lastPeriod) })}`}
      </span>
      {canCapture && (
        <Button size="small" variant="quiet" onClick={onCapture} aria-label={t('risk.captureFor', { name: i.name })}>
          {t('risk.capture')}
        </Button>
      )}
    </li>
  );
}

export function IndicatorsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const perms = usePermissions();
  const list = useIndicators();
  const [capturing, setCapturing] = useState<Indicator | null>(null);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<'all' | 'red' | 'mine'>('all');
  const rows = (list.data ?? []).filter((i) => i.active && (filter === 'all' || (filter === 'red' ? i.lastStatus === 'red' || i.lastStatus === 'amber' : i.ownerId === me.data?.user.id)));
  const outside = (list.data ?? []).filter((i) => i.lastStatus === 'red' || i.lastStatus === 'amber').length;
  return (
    <>
      <PageHeader
        title={t('risk.nav.indicators')}
        intro={list.data ? t('risk.indicatorsIntro', { count: list.data.length, outside }) : undefined}
        actions={
          <Can object="INDICATOR" activity="CHANGE">
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('risk.newIndicator')}
            </Button>
          </Can>
        }
      />
      <div className="pills" role="group" aria-label={t('risk.show')}>
        {(['all', 'red', 'mine'] as const).map((k) => (
          <button key={k} type="button" className="pill" aria-pressed={filter === k} onClick={() => setFilter(k)}>
            {t(`risk.indFilter.${k}`)}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : rows.length === 0 ? (
        <Empty title={t('risk.noIndicators')} body={t('risk.noIndicatorsHere')} />
      ) : (
        <ul className="kris">
          {rows.map((i) => (
            <IndicatorTile key={i.id} i={i} canCapture={i.ownerId === me.data?.user.id || perms.canAt('INDICATOR', 'CAPTURE', i.orgUnitId)} onCapture={() => setCapturing(i)} />
          ))}
        </ul>
      )}
      {capturing && <Capture i={capturing} onClose={() => setCapturing(null)} />}
      {creating && <NewIndicator onClose={() => setCreating(false)} />}
    </>
  );
}
