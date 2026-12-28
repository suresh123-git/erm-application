import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { ak, useAnalyticsStatus, useDatasets, useSavedReport, useSavedReports } from '../../api/analytics-queries';
import type { DatasetField, DatasetInfo, FilterOp, MeasureFn, QueryDef, QueryResult, SavedReport, Trend } from '../../api/models';
import { useMe } from '../../api/queries';
import { usePeopleNames } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { ChartFrame, TrendChart } from '../../ui/Charts';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { blankDefinition, camel, checkDefinition, filterValue, needsValue, opsFor, outputColumns, toCsv } from './rules';

const FNS: MeasureFn[] = ['count', 'sum', 'avg', 'min', 'max', 'count_distinct'];

function useCell() {
  const f = useFormat();
  const { t } = useTranslation();
  return (v: unknown, type?: DatasetField['type'] | 'measure') => {
    if (v === null || v === undefined || v === '') return '—';
    if (type === 'measure' || type === 'number') return typeof v === 'number' ? f.number(Math.round(v * 100) / 100) : String(v);
    if (type === 'boolean') return v ? t('an.yes') : t('an.no');
    if (type === 'date') return f.date(String(v));
    if (type === 'timestamp') return f.dateTime(String(v));
    return String(v);
  };
}

/** Column headings and cells for a definition's result, shared by the designer, saved reports and CSV. */
function useResultShape(def: QueryDef, ds: DatasetInfo | undefined) {
  const { t } = useTranslation();
  const fields = new Map((ds?.fields ?? []).map((f) => [f.name, f]));
  const cols = outputColumns(def).map((c) => {
    const fl = c.field ? fields.get(c.field) : undefined;
    const label = c.measure
      ? c.measure.fn === 'count'
        ? t('an.fn.count')
        : t('an.measureOf', { fn: t(`an.fn.${c.measure.fn}`), field: fields.get(c.measure.field ?? '')?.label ?? c.measure.field })
      : (fl?.label ?? c.name);
    return { key: camel(c.name), label, type: c.measure ? ('measure' as const) : fl?.type };
  });
  return cols;
}

function ResultTable({ def, ds, result, caption, fileName }: { def: QueryDef; ds?: DatasetInfo; result: QueryResult; caption: string; fileName: string }) {
  const { t } = useTranslation();
  const f = useFormat();
  const cols = useResultShape(def, ds);
  const cell = useCell();
  const download = () => {
    const csv = toCsv(
      cols.map((c) => c.label),
      result.rows.map((r) => cols.map((c) => r[c.key])),
    );
    const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileName.replace(/[^\p{L}\p{N} _.-]/gu, '').trim() || 'report'}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <>
      <div className="form-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <p className="small muted" style={{ margin: 0 }}>
          {t('an.rowsShown', { count: result.rows.length })}
          {result.asOf && ` · ${t('an.asOf', { when: f.dateTime(result.asOf.lastRefreshed) })}`}
        </p>
        <Button size="small" onClick={download} disabled={!result.rows.length}>
          {t('an.downloadCsv')}
        </Button>
      </div>
      {result.truncated && <Banner>{t('an.truncated', { n: def.limit })}</Banner>}
      {result.rows.length === 0 ? (
        <p className="muted">{t('an.noRows')}</p>
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{caption}</caption>
            <thead>
              <tr>
                {cols.map((c) => (
                  <th key={c.key} scope="col" className={c.type === 'measure' || c.type === 'number' ? 'num' : undefined}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r, i) => (
                <tr key={i}>
                  {cols.map((c) => (
                    <td key={c.key} className={c.type === 'measure' || c.type === 'number' ? 'num' : undefined}>
                      {cell(r[c.key], c.type)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

interface FilterDraft {
  field: string;
  op: FilterOp;
  raw: string;
}

const draftOf = (def: QueryDef): FilterDraft[] =>
  def.filters.map((f) => ({ field: f.field, op: f.op, raw: Array.isArray(f.value) ? f.value.join(', ') : f.value === undefined ? '' : String(f.value) }));

/** UAN-03: build a report from a dataset, run it, download it, save it. */
export function DesignerPage() {
  const { t } = useTranslation();
  const p = usePermissions();
  const me = useMe();
  const [params] = useSearchParams();
  const reportId = params.get('report') ?? '';
  const saved = useSavedReport(reportId);
  const datasets = useDatasets();
  const [def, setDef] = useState<QueryDef>(blankDefinition());
  const [filters, setFilters] = useState<FilterDraft[]>([]);
  const [mode, setMode] = useState<'rows' | 'summary'>('rows');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (saved.data) {
      setDef(saved.data.definition);
      setFilters(draftOf(saved.data.definition));
      setMode(saved.data.definition.columns.length ? 'rows' : 'summary');
      setResult(null);
    }
  }, [saved.data]);
  const available = (datasets.data ?? []).filter((d) => d.available);
  const ds = available.find((d) => d.key === def.dataset);
  const fields = ds?.fields ?? [];
  const type = (name: string) => fields.find((f) => f.name === name)?.type ?? 'text';
  const full: QueryDef = useMemo(
    () => ({
      ...def,
      columns: mode === 'rows' ? def.columns : [],
      groupBy: mode === 'summary' ? def.groupBy : [],
      measures: mode === 'summary' ? def.measures : [],
      filters: filters.filter((f) => f.field).map((f) => ({ field: f.field, op: f.op, ...(needsValue(f.op) ? { value: filterValue(type(f.field), f.op, f.raw) } : {}) })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [def, filters, mode, fields],
  );
  const problems = checkDefinition(full, fields, mode);
  const outputs = outputColumns(full);
  const shape = useResultShape(full, ds);
  const run = useApiMutation({
    fn: async () => data<QueryResult>(await api.POST('/v1/analytics/query', { body: full as never })),
    onDone: (r) => setResult(r),
  });
  const set = (patch: Partial<QueryDef>) => {
    setDef({ ...def, ...patch });
    setResult(null);
  };
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  const isOwner = saved.data && me.data?.user.id === saved.data.ownerId;
  if (datasets.isPending || (reportId && saved.isPending)) return <Loading />;
  if (datasets.isError) return <ErrorState error={datasets.error} onRetry={() => void datasets.refetch()} />;
  return (
    <>
      <PageHeader
        back={saved.data ? <Link to={`/reports/saved/${saved.data.id}`}>{saved.data.name}</Link> : undefined}
        title={saved.data ? t('an.editing', { name: saved.data.name }) : t('an.designerTitle')}
        intro={t('an.designerIntro')}
      />
      <div className="panel stack">
        <div className="form-row">
          <SelectField
            label={t('an.dataset')}
            required
            value={def.dataset}
            onChange={(e) => {
              setDef(blankDefinition(e.target.value));
              setFilters([]);
              setResult(null);
            }}
            options={available.map((d) => ({ value: d.key, label: d.label }))}
          />
          <fieldset className="checks">
            <legend>{t('an.mode')}</legend>
            <div className="pills">
              {(['rows', 'summary'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className="pill"
                  aria-pressed={mode === m}
                  onClick={() => {
                    setMode(m);
                    setResult(null);
                    setDef({ ...def, orderBy: [] });
                  }}
                >
                  {t(`an.modeOf.${m}`)}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
        {mode === 'rows' ? (
          <fieldset className="checks an-fields">
            <legend>{t('an.columns')}</legend>
            {fields.map((f) => (
              <CheckboxField key={f.name} label={f.label} checked={def.columns.includes(f.name)} onChange={(e) => set({ columns: toggle(def.columns, f.name, e.target.checked) })} />
            ))}
          </fieldset>
        ) : (
          <>
            <fieldset className="checks an-fields">
              <legend>{t('an.groupBy')}</legend>
              {fields
                .filter((f) => f.type !== 'number' && f.type !== 'timestamp')
                .map((f) => (
                  <CheckboxField
                    key={f.name}
                    label={f.label}
                    checked={def.groupBy.includes(f.name)}
                    disabled={!def.groupBy.includes(f.name) && def.groupBy.length >= 4}
                    onChange={(e) => set({ groupBy: toggle(def.groupBy, f.name, e.target.checked) })}
                  />
                ))}
            </fieldset>
            <fieldset className="checks">
              <legend>{t('an.measures')}</legend>
              {def.measures.map((m, i) => (
                <div key={i} className="form-row">
                  <SelectField
                    label={t('an.calc')}
                    value={m.fn}
                    onChange={(e) => {
                      const fn = e.target.value as MeasureFn;
                      set({ measures: def.measures.map((x, j) => (j === i ? { fn, field: fn === 'count' ? undefined : x.field } : x)) });
                    }}
                    options={FNS.map((fn) => ({ value: fn, label: t(`an.fn.${fn}`) }))}
                  />
                  {m.fn !== 'count' && (
                    <SelectField
                      label={t('an.ofField')}
                      placeholder={t('an.chooseField')}
                      value={m.field ?? ''}
                      onChange={(e) => set({ measures: def.measures.map((x, j) => (j === i ? { ...x, field: e.target.value || undefined } : x)) })}
                      options={fields.filter((f) => (m.fn === 'sum' || m.fn === 'avg' ? f.type === 'number' : true)).map((f) => ({ value: f.name, label: f.label }))}
                    />
                  )}
                  <Button size="small" variant="quiet" onClick={() => set({ measures: def.measures.filter((_, j) => j !== i) })} aria-label={t('an.removeMeasure', { n: i + 1 })}>
                    {t('an.remove')}
                  </Button>
                </div>
              ))}
              <div>
                <Button size="small" onClick={() => set({ measures: [...def.measures, { fn: 'count' }] })} disabled={def.measures.length >= 10}>
                  {t('an.addMeasure')}
                </Button>
              </div>
            </fieldset>
          </>
        )}
        <fieldset className="checks">
          <legend>{t('an.filters')}</legend>
          {filters.length === 0 && (
            <p className="small muted" style={{ margin: 0 }}>
              {t('an.noFilters')}
            </p>
          )}
          {filters.map((fl, i) => {
            const ft = type(fl.field);
            const put = (patch: Partial<FilterDraft>) => {
              setFilters(filters.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              setResult(null);
            };
            return (
              <div key={i} className="form-row">
                <SelectField
                  label={t('an.field')}
                  value={fl.field}
                  onChange={(e) => put({ field: e.target.value, op: opsFor(type(e.target.value))[0]!, raw: '' })}
                  options={fields.map((f) => ({ value: f.name, label: f.label }))}
                />
                <SelectField label={t('an.op')} value={fl.op} onChange={(e) => put({ op: e.target.value as FilterOp })} options={opsFor(ft).map((o) => ({ value: o, label: t(`an.ops.${o}`) }))} />
                {needsValue(fl.op) &&
                  (ft === 'boolean' ? (
                    <SelectField
                      label={t('an.value')}
                      placeholder={t('an.choose')}
                      value={fl.raw}
                      onChange={(e) => put({ raw: e.target.value })}
                      options={[
                        { value: 'true', label: t('an.yes') },
                        { value: 'false', label: t('an.no') },
                      ]}
                    />
                  ) : (
                    <TextField
                      label={fl.op === 'within_days' || fl.op === 'older_than_days' ? t('an.days') : t('an.value')}
                      type={(ft === 'date' || ft === 'timestamp') && (fl.op === 'gte' || fl.op === 'lte') ? 'date' : 'text'}
                      inputMode={ft === 'number' || fl.op.endsWith('_days') ? 'decimal' : undefined}
                      value={fl.raw}
                      onChange={(e) => put({ raw: e.target.value })}
                      hint={fl.op === 'in' || fl.op === 'not_in' ? t('an.listHint') : undefined}
                    />
                  ))}
                <Button size="small" variant="quiet" onClick={() => setFilters(filters.filter((_, j) => j !== i))} aria-label={t('an.removeFilter', { n: i + 1 })}>
                  {t('an.remove')}
                </Button>
              </div>
            );
          })}
          <div>
            <Button size="small" onClick={() => fields[0] && setFilters([...filters, { field: fields[0].name, op: opsFor(fields[0].type)[0]!, raw: '' }])} disabled={filters.length >= 20}>
              {t('an.addFilter')}
            </Button>
          </div>
        </fieldset>
        <div className="form-row">
          <SelectField
            label={t('an.sortBy')}
            placeholder={t('an.defaultOrder')}
            value={def.orderBy[0]?.field ?? ''}
            onChange={(e) => set({ orderBy: e.target.value ? [{ field: e.target.value, dir: def.orderBy[0]?.dir ?? 'desc' }] : [] })}
            options={outputs.map((o, i) => ({ value: o.name, label: shape[i]?.label ?? o.name }))}
          />
          {def.orderBy[0] && (
            <SelectField
              label={t('an.direction')}
              value={def.orderBy[0].dir}
              onChange={(e) => set({ orderBy: [{ ...def.orderBy[0]!, dir: e.target.value as 'asc' | 'desc' }] })}
              options={(['desc', 'asc'] as const).map((d) => ({ value: d, label: t(`an.dir.${d}`) }))}
            />
          )}
          <TextField label={t('an.limit')} required inputMode="numeric" value={String(def.limit)} onChange={(e) => set({ limit: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
        </div>
        {shown && problems.length > 0 && (
          <ul className="form-error" role="alert">
            {problems.map((k) => (
              <li key={k}>{t(`an.err.${k}`)}</li>
            ))}
          </ul>
        )}
        {run.formError && (
          <p className="form-error" role="alert">
            {run.formError}
          </p>
        )}
        <div className="form-actions">
          <Button
            variant="primary"
            busy={run.isPending}
            onClick={() => {
              setShown(true);
              if (!problems.length) run.mutate(undefined);
            }}
          >
            {t('an.run')}
          </Button>
          {p.can('REPORT', 'DESIGN') && (
            <Button
              onClick={() => {
                setShown(true);
                if (!problems.length) setSaving(true);
              }}
            >
              {saved.data && isOwner ? t('an.saveChanges') : t('an.saveReport')}
            </Button>
          )}
        </div>
      </div>
      {result && (
        <Section title={t('an.result')}>
          <ResultTable def={full} ds={ds} result={result} caption={t('an.result')} fileName={saved.data?.name ?? `${ds?.label ?? def.dataset} report`} />
        </Section>
      )}
      {saving && <SaveDialog def={full} existing={isOwner ? saved.data : undefined} onClose={() => setSaving(false)} />}
    </>
  );
}

function SaveDialog({ def, existing, onClose }: { def: QueryDef; existing?: SavedReport; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [shared, setShared] = useState(existing?.shared ?? false);
  const [shown, setShown] = useState(false);
  const nameErr = name.trim().length < 3 ? t('an.err.name') : undefined;
  const m = useApiMutation({
    fn: async () => {
      const body = { name: name.trim(), description: description.trim() || undefined, definition: def, shared };
      return existing
        ? data<SavedReport>(await api.PATCH('/v1/analytics/reports/{id}', { params: { path: { id: existing.id } }, headers: ifMatch(existing.version), body: body as never }))
        : data<SavedReport>(await api.POST('/v1/analytics/reports', { body: body as never }));
    },
    invalidate: [ak.reports, ...(existing ? [ak.report(existing.id)] : [])],
    success: t('an.saved'),
    onDone: (r) => nav(`/reports/saved/${r.id}`),
  });
  return (
    <FormDialog
      open
      title={existing ? t('an.saveChanges') : t('an.saveReport')}
      submitLabel={t('an.save')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setShown(true);
        if (!nameErr) m.mutate(undefined);
      }}
    >
      <TextField label={t('an.reportName')} required value={name} onChange={(e) => setName(e.target.value)} error={shown ? nameErr : undefined} />
      <TextAreaField label={t('an.description')} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      <CheckboxField label={t('an.shareWithOthers')} checked={shared} onChange={(e) => setShared(e.target.checked)} />
      <p className="small muted" style={{ margin: 0 }}>
        {t('an.shareHint')}
      </p>
    </FormDialog>
  );
}

export function SavedReportsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const list = useSavedReports();
  const datasets = useDatasets();
  const names = usePeopleNames((list.data ?? []).map((r) => r.ownerId));
  const label = (k: string) => datasets.data?.find((d) => d.key === k)?.label ?? k;
  return (
    <>
      <PageHeader
        title={t('an.savedTitle')}
        intro={t('an.savedIntro')}
        actions={
          <Link className="btn btn--primary" to="/reports/designer">
            {t('an.newReport')}
          </Link>
        }
      />
      <div className="panel">
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data.length === 0 ? (
          <Empty title={t('an.noSaved')} body={p.can('REPORT', 'DESIGN') ? t('an.noSavedBody') : undefined} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('an.savedTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '45%' }}>
                    {t('an.report')}
                  </th>
                  <th scope="col">{t('an.dataset')}</th>
                  <th scope="col">{t('an.owner')}</th>
                  <th scope="col">{t('an.visibility')}</th>
                  <th scope="col">{t('an.updated')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/reports/saved/${r.id}`} style={{ fontWeight: 600 }}>
                        {r.name}
                      </Link>
                      {r.description && <span className="t__sub">{r.description}</span>}
                    </td>
                    <td>{label(r.dataset)}</td>
                    <td>{names(r.ownerId)}</td>
                    <td>{r.shared ? t('an.shared') : t('an.private')}</td>
                    <td>{f.shortDate(r.updatedAt)}</td>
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

export function SavedReportPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const nav = useNavigate();
  const me = useMe();
  const p = usePermissions();
  const r = useSavedReport(id);
  const datasets = useDatasets();
  const names = usePeopleNames(r.data ? [r.data.ownerId] : []);
  const result = useQuery({
    queryKey: [...ak.report(id), 'run'],
    enabled: !!r.data,
    queryFn: async () => data<QueryResult>(await api.POST('/v1/analytics/reports/{id}/run', { params: { path: { id } } })),
  });
  const [deleting, setDeleting] = useState(false);
  const del = useApiMutation({
    fn: async () => data(await api.DELETE('/v1/analytics/reports/{id}', { params: { path: { id } } })),
    invalidate: [ak.reports],
    success: t('an.deleted'),
    onDone: () => nav('/reports/saved'),
  });
  if (r.isPending) return <Loading />;
  if (r.isError) return <ErrorState error={r.error} onRetry={() => void r.refetch()} />;
  const rep = r.data;
  const ds = datasets.data?.find((d) => d.key === rep.dataset);
  const isOwner = me.data?.user.id === rep.ownerId;
  return (
    <>
      <PageHeader
        back={<Link to="/reports/saved">{t('an.savedTitle')}</Link>}
        title={rep.name}
        intro={rep.description ?? undefined}
        actions={
          <>
            <Button onClick={() => void result.refetch()} busy={result.isFetching}>
              {t('an.runAgain')}
            </Button>
            {p.can('REPORT', 'DESIGN') && (
              <Link className="btn" to={`/reports/designer?report=${rep.id}`}>
                {isOwner ? t('an.edit') : t('an.copyToDesigner')}
              </Link>
            )}
            {isOwner && (
              <Button variant="quiet" onClick={() => setDeleting(true)}>
                {t('an.delete')}
              </Button>
            )}
          </>
        }
      />
      <Facts
        items={[
          [t('an.dataset'), ds?.label ?? rep.dataset],
          [t('an.owner'), names(rep.ownerId)],
          [t('an.visibility'), rep.shared ? t('an.shared') : t('an.private')],
        ]}
      />
      <Section title={t('an.result')}>
        {result.isPending ? (
          <Loading />
        ) : result.isError ? (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        ) : (
          <ResultTable def={rep.definition} ds={ds} result={result.data} caption={rep.name} fileName={rep.name} />
        )}
      </Section>
      <FormDialog
        open={deleting}
        title={t('an.deleteTitle', { name: rep.name })}
        description={t('an.deleteIntro')}
        submitLabel={t('an.delete')}
        danger
        busy={del.isPending}
        error={del.formError}
        onClose={() => setDeleting(false)}
        onSubmit={() => del.mutate(undefined)}
      >
        {null}
      </FormDialog>
    </>
  );
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** UAN-06: how a measure moved across month-end snapshots. */
export function TrendsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const datasets = useDatasets();
  const [dataset, setDataset] = useState('risks');
  const [fn, setFn] = useState<'count' | 'sum' | 'avg'>('count');
  const [field, setField] = useState('');
  const [groupBy, setGroupBy] = useState('residual_band');
  const [from, setFrom] = useState(() => ymd(new Date(Date.now() - 365 * 864e5)));
  const [to, setTo] = useState(() => ymd(new Date()));
  const ds = datasets.data?.find((d) => d.key === dataset);
  const fields = ds?.fields ?? [];
  const ready = !!ds && (fn === 'count' || !!field) && from <= to;
  const trend = useQuery({
    queryKey: ['analytics', 'trend', dataset, fn, field, groupBy, from, to],
    enabled: ready,
    queryFn: async () =>
      data<Trend>(
        await api.POST('/v1/analytics/trends', { body: { dataset, measure: { fn, ...(fn === 'count' ? {} : { field }) }, ...(groupBy ? { groupBy } : {}), filters: [], from, to } as never }),
      ),
  });
  const label = (k: string) => fields.find((x) => x.name === k)?.label ?? k;
  const measureLabel = fn === 'count' ? t('an.fn.count') : t('an.measureOf', { fn: t(`an.fn.${fn}`), field: label(field) });
  const fmt = (n: number) => f.number(Math.round(n * 10) / 10);
  const tr = trend.data;
  // Four categorical slots: the four largest groups in the latest period are drawn, in a fixed
  // order by key so a group keeps its colour as the period range changes; the table has them all.
  const series = useMemo(() => {
    if (!tr) return [];
    const last = (s: Trend['series'][number]) => s.points[s.points.length - 1]?.value ?? 0;
    return tr.series
      .map((s) => ({ key: s.key ?? '', label: s.key ?? t('an.blank'), values: tr.periods.map((p) => s.points.find((x) => x.period === p)?.value ?? 0), last: last(s) }))
      .sort((a, b) => b.last - a.last);
  }, [tr, t]);
  const drawn = [...series.slice(0, 4)].sort((a, b) => a.key.localeCompare(b.key));
  return (
    <>
      <PageHeader title={t('an.trendsTitle')} intro={t('an.trendsIntro')} />
      <div className="panel filters">
        <div className="filters__row">
          <SelectField
            label={t('an.dataset')}
            filter
            value={dataset}
            onChange={(e) => {
              setDataset(e.target.value);
              setField('');
              setGroupBy('');
            }}
            options={(datasets.data ?? []).filter((d) => d.available).map((d) => ({ value: d.key, label: d.label }))}
          />
          <SelectField
            label={t('an.calc')}
            filter
            value={fn}
            onChange={(e) => setFn(e.target.value as 'count')}
            options={(['count', 'sum', 'avg'] as const).map((x) => ({ value: x, label: t(`an.fn.${x}`) }))}
          />
          {fn !== 'count' && (
            <SelectField
              label={t('an.ofField')}
              filter
              placeholder={t('an.chooseField')}
              value={field}
              onChange={(e) => setField(e.target.value)}
              options={fields.filter((x) => x.type === 'number').map((x) => ({ value: x.name, label: x.label }))}
            />
          )}
          <SelectField
            label={t('an.splitBy')}
            filter
            placeholder={t('an.noSplit')}
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value)}
            options={fields.filter((x) => x.type === 'text' || x.type === 'boolean').map((x) => ({ value: x.name, label: x.label }))}
          />
          <TextField label={t('an.from')} filter type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <TextField label={t('an.to')} filter type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      {!ready ? (
        <p className="muted">{t('an.trendPick')}</p>
      ) : trend.isPending ? (
        <Loading />
      ) : trend.isError ? (
        <ErrorState error={trend.error} onRetry={() => void trend.refetch()} />
      ) : !tr || tr.periods.length === 0 ? (
        <Empty title={t('an.noSnapshots')} body={t('an.noSnapshotsBody')} />
      ) : (
        <ChartFrame
          title={`${measureLabel}${groupBy ? ` · ${t('an.byField', { field: label(groupBy) })}` : ''}`}
          caption={series.length > 4 ? t('an.fourLargest', { count: series.length }) : t('an.snapshotCaption')}
          table={
            <div className="table-wrap">
              <table className="t">
                <caption className="visually-hidden">{measureLabel}</caption>
                <thead>
                  <tr>
                    <th scope="col">{groupBy ? label(groupBy) : t('an.series')}</th>
                    {tr.periods.map((p) => (
                      <th key={p} scope="col" className="num">
                        {f.shortDate(p)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {series.map((s) => (
                    <tr key={s.key}>
                      <th scope="row">{groupBy ? s.label : measureLabel}</th>
                      {s.values.map((v, i) => (
                        <td key={i} className="num">
                          {fmt(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          }
        >
          <TrendChart periods={tr.periods} series={groupBy ? drawn : drawn.map((s) => ({ ...s, label: measureLabel }))} format={fmt} label={measureLabel} periodLabel={(p) => f.shortDate(p)} integer={fn === 'count'} />
        </ChartFrame>
      )}
    </>
  );
}

/** How fresh the reporting store is, and the month-end snapshots trends are drawn from. */
export function DataStatusPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const p = usePermissions();
  const s = useAnalyticsStatus();
  const datasets = useDatasets();
  const sync = useApiMutation({ fn: async () => data(await api.POST('/v1/analytics/sync')), invalidate: [ak.status], success: t('an.synced') });
  const snap = useApiMutation({
    fn: async () => data(await api.POST('/v1/analytics/snapshots', { body: {} as never })),
    invalidate: [ak.status, ['analytics', 'trend']],
    success: t('an.snapshotTaken'),
  });
  if (s.isPending) return <Loading />;
  if (s.isError) return <ErrorState error={s.error} onRetry={() => void s.refetch()} />;
  const st = s.data;
  const label = (k: string) => datasets.data?.find((d) => d.key === k)?.label ?? k;
  return (
    <>
      <PageHeader
        title={t('an.dataTitle')}
        intro={t('an.dataIntro')}
        actions={
          <>
            {p.can('REPORT', 'DESIGN') && (
              <Button busy={sync.isPending} onClick={() => sync.mutate(undefined)}>
                {t('an.refreshNow')}
              </Button>
            )}
            {p.canAt('REPORT', 'DESIGN', null) && (
              <Button busy={snap.isPending} onClick={() => snap.mutate(undefined)}>
                {t('an.takeSnapshot')}
              </Button>
            )}
          </>
        }
      />
      {(sync.formError || snap.formError) && <Banner tone="critical">{sync.formError ?? snap.formError}</Banner>}
      <Facts
        items={[
          [t('an.behind'), st.lag === 0 ? t('an.upToDate') : t('an.changesBehind', { count: st.lag })],
          [t('an.lastFull'), st.lastFullRefresh ? f.dateTime(st.lastFullRefresh) : t('an.never')],
        ]}
      />
      <Section title={t('an.datasets')}>
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('an.datasets')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('an.dataset')}</th>
                <th scope="col" className="num">
                  {t('an.rows')}
                </th>
                <th scope="col">{t('an.refreshed')}</th>
              </tr>
            </thead>
            <tbody>
              {st.datasets.map((d) => (
                <tr key={d.dataset}>
                  <td>{label(d.dataset)}</td>
                  <td className="num">{f.number(d.rows)}</td>
                  <td>{f.dateTime(d.lastRefreshed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={t('an.snapshots')}>
        {st.snapshots.length === 0 ? (
          <p className="muted">{t('an.noSnapshotsBody')}</p>
        ) : (
          <ul className="plain rows">
            {st.snapshots.map((x) => (
              <li key={x.period}>
                <b>{f.date(x.period)}</b>
                <span className="t__sub">{t('an.snapshotRows', { count: x.rows })}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
