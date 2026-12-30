import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data } from '../../api/client';
import { byId, useCategories, useOrgTree } from '../../api/admin-queries';
import type { RiskRow, SavedView } from '../../api/models';
import { useMe } from '../../api/queries';
import { categoryLabel, fetchRisks, num, rk, useBreaches, useSavedViews, type RiskFilter } from '../../api/risk-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextField } from '../../ui/Field';
import { Menu } from '../../ui/Misc';
import { FormDialog, PageHeader } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState } from '../../ui/States';
import { orgOptions } from '../admin/People';

const FILTER_KEYS = ['q', 'status', 'orgUnitId', 'categoryId', 'ownerId', 'band', 'sort', 'order'] as const;
const BANDS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

/** The register's filters live in the URL, so a view can be bookmarked, shared or saved. */
function useFilter(): [RiskFilter, (f: RiskFilter) => void] {
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v)) as RiskFilter;
  return [
    { status: 'active', sort: 'residualScore', order: 'desc', ...f },
    (next) => setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)) as Record<string, string>, { replace: true }),
  ];
}

export function StatusLabel({ status }: { status: string }) {
  const { t } = useTranslation();
  return status === 'active' ? <>{t('risk.status.active')}</> : <SeverityChip status band={null} label={t(`risk.status.${status}`, { defaultValue: status })} />;
}

function BulkDialog({ kind, ids, onClose }: { kind: 'owner' | 'category'; ids: string[]; onClose: (done: boolean) => void }) {
  const { t } = useTranslation();
  const cats = useCategories();
  const [owner, setOwner] = useState<Person | null>(null);
  const [cat, setCat] = useState('');
  const m = useApiMutation({
    fn: async () => data<{ updated: string[]; failed: { id: string; reason: string }[] }>(await api.POST('/v1/risks/bulk-update', { body: { ids, changes: kind === 'owner' ? { ownerId: owner!.id } : { categoryId: cat } } })),
    invalidate: [rk.risks],
    success: (r) => (r.failed.length ? t('risk.bulkPartial', { done: r.updated.length, failed: r.failed.length }) : t('risk.bulkDone', { count: r.updated.length })),
    onDone: () => onClose(true),
  });
  return (
    <FormDialog
      open
      title={kind === 'owner' ? t('risk.changeOwnerN', { count: ids.length }) : t('risk.changeCategoryN', { count: ids.length })}
      description={t('risk.bulkIntro')}
      submitLabel={kind === 'owner' ? t('risk.changeOwner') : t('risk.changeCategory')}
      busy={m.isPending}
      error={m.formError}
      onClose={() => onClose(false)}
      onSubmit={() => ((kind === 'owner' ? owner : cat) ? m.mutate(undefined) : undefined)}
    >
      {kind === 'owner' ? (
        <PersonPicker label={t('risk.newOwner')} required value={owner} onChange={setOwner} />
      ) : (
        <SelectField
          label={t('risk.newCategory')}
          required
          placeholder={t('field.choose')}
          options={(cats.data ?? []).filter((c) => c.active && c.depth > 0).map((c) => ({ value: c.id, label: categoryLabel(cats.data, c.id) }))}
          value={cat}
          onChange={(e) => setCat(e.target.value)}
        />
      )}
    </FormDialog>
  );
}

/** The register (URK-01): filters, saved views, server-side sort and paging, selection and bulk changes. */
export function RegisterPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const perms = usePermissions();
  const [filter, setFilter] = useFilter();
  const [search, setSearch] = useState(filter.q ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<'owner' | 'category' | null>(null);
  const [saving, setSaving] = useState(false);
  // R1: row density, remembered in this browser.
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem('erm.register.density') === 'compact';
    } catch {
      return false;
    }
  });
  const setDensity = (c: boolean) => {
    setCompact(c);
    try {
      localStorage.setItem('erm.register.density', c ? 'compact' : 'comfortable');
    } catch {
      /* storage off: this visit only */
    }
  };
  const [viewName, setViewName] = useState('');
  const [shared, setShared] = useState(false);
  const units = useOrgTree();
  const cats = useCategories();
  const unitMap = byId(units.data);
  const catMap = byId(cats.data);
  const views = useSavedViews();
  const breaches = useBreaches();

  useEffect(() => {
    const h = setTimeout(() => search !== (filter.q ?? '') && setFilter({ ...filter, q: search || undefined }), 300);
    return () => clearTimeout(h);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useInfiniteQuery({
    queryKey: [...rk.risks, 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => fetchRisks(filter, pageParam),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const owner = usePeopleNames(rows.map((r) => r.ownerId));
  const above = new Set((breaches.data ?? []).map((b) => b.riskId).filter(Boolean));

  const saveView = useApiMutation({
    fn: async () => data<SavedView>(await api.POST('/v1/saved-views', { body: { name: viewName.trim(), query: filter as Record<string, unknown>, shared } })),
    invalidate: [rk.views],
    success: t('risk.viewSaved'),
    onDone: () => setSaving(false),
  });
  const deleteView = useApiMutation({ fn: async (id: string) => data(await api.DELETE('/v1/saved-views/{id}', { params: { path: { id } } })), invalidate: [rk.views], success: t('risk.viewDeleted') });

  const myId = me.data?.user.id;
  const nameTaken = (views.data ?? []).some((v) => v.name.trim().toLowerCase() === viewName.trim().toLowerCase() && v.userId === myId);
  const sameAs = (q: Record<string, string | undefined>) => FILTER_KEYS.every((k) => (q[k] ?? '') === ((filter as Record<string, string | undefined>)[k] ?? ''));
  const presets: { id: string; label: string; query: RiskFilter }[] = [
    { id: 'all', label: t('risk.viewAll'), query: { status: 'active', sort: 'residualScore', order: 'desc' } },
    ...(myId ? [{ id: 'mine', label: t('risk.viewMine'), query: { status: 'active', ownerId: myId, sort: 'residualScore' as const, order: 'desc' as const } }] : []),
    { id: 'high', label: t('risk.viewCritical'), query: { status: 'active', band: 'CRITICAL', sort: 'residualScore', order: 'desc' } },
    { id: 'drafts', label: t('risk.viewDrafts'), query: { status: 'draft', sort: 'updatedAt', order: 'desc' } },
  ];
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const canBulk = perms.can('RISK', 'CHANGE');
  const canAssess = perms.can('RISK_ASSESSMENT', 'CREATE');

  return (
    <>
      <PageHeader
        title={t('risk.register')}
        intro={
          list.data
            ? `${t('risk.shown', { count: rows.length, more: list.hasNextPage ? '+' : '' })}${above.size ? ` ${t('risk.aboveAppetiteN', { count: above.size })}` : ''}`
            : t('risk.registerIntro')
        }
        actions={
          <>
          <Can object="IMPORT" activity="RUN">
            <Link to="/import" className="btn">
              {t('imp.fromSpreadsheet')}
            </Link>
          </Can>
          <Can object="RISK" activity="CREATE">
            <Link to="/risks/new" className="btn btn--primary">
              {t('risk.newRisk')}
            </Link>
          </Can>
          </>
        }
      />

      <div className="pills" role="group" aria-label={t('risk.views')}>
        {presets.map((p) => (
          <button key={p.id} type="button" className="pill" aria-pressed={sameAs(p.query as Record<string, string>)} onClick={() => setFilter(p.query)}>
            {p.label}
          </button>
        ))}
        {(views.data ?? []).map((v) => (
          <span key={v.id} className="pill-group">
            <button type="button" className="pill" aria-pressed={sameAs(v.query)} onClick={() => setFilter(v.query as RiskFilter)}>
              {v.name}
              {v.shared && <span className="visually-hidden"> {t('risk.sharedView')}</span>}
            </button>
            {v.userId === myId ? (
              <button type="button" className="pill-x" aria-label={t('risk.deleteView', { name: v.name })} onClick={() => deleteView.mutate(v.id)}>
                ×
              </button>
            ) : null}
          </span>
        ))}
        <div className="pills__end">
          <Menu
            label={t('risk.viewOptions')}
            button={
              <span className="btn btn--small">
                <span aria-hidden="true">⋯</span> {t('risk.viewOptionsShort')}
              </span>
            }
          >
            {(close) => (
              <>
                <button
                  type="button"
                  className="menu__item"
                  onClick={() => {
                    close();
                    setViewName('');
                    setShared(false);
                    setSaving(true);
                  }}
                >
                  {t('risk.saveView')}
                </button>
                <div className="menu__group" id="density-label">
                  {t('risk.density')}
                </div>
                <div className="seg" role="group" aria-labelledby="density-label">
                  <button type="button" aria-pressed={!compact} onClick={() => setDensity(false)}>
                    {t('risk.comfortable')}
                  </button>
                  <button type="button" aria-pressed={compact} onClick={() => setDensity(true)}>
                    {t('risk.compact')}
                  </button>
                </div>
              </>
            )}
          </Menu>
        </div>
      </div>

      <div className="panel filters">
        <div className="filters__row">
          <TextField filter label={t('risk.search')} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('risk.searchHint')} />
          <SelectField filter label={t('admin.user.orgUnitId')} placeholder={t('risk.any')} options={orgOptions(units.data)} value={filter.orgUnitId ?? ''} onChange={(e) => setFilter({ ...filter, orgUnitId: e.target.value || undefined })} />
          <SelectField
            filter
            label={t('risk.category')}
            placeholder={t('risk.any')}
            options={(cats.data ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.name}` }))}
            value={filter.categoryId ?? ''}
            onChange={(e) => setFilter({ ...filter, categoryId: e.target.value || undefined })}
          />
          <SelectField filter label={t('risk.residualBand')} placeholder={t('risk.any')} options={BANDS.map((b) => ({ value: b, label: t(`severity.${b.toLowerCase()}`) }))} value={filter.band ?? ''} onChange={(e) => setFilter({ ...filter, band: e.target.value || undefined })} />
          <SelectField
            filter
            label={t('work.state')}
            options={['active', 'draft', 'in_review', 'retired'].map((s) => ({ value: s, label: t(`risk.status.${s}`) }))}
            value={filter.status ?? 'active'}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}
          />
          <SelectField
            filter
            label={t('risk.sortBy')}
            options={[
              { value: 'residualScore:desc', label: t('risk.sortResidual') },
              { value: 'updatedAt:desc', label: t('risk.sortUpdated') },
              { value: 'riskNo:asc', label: t('risk.sortNumber') },
              { value: 'title:asc', label: t('risk.sortTitle') },
            ]}
            value={`${filter.sort}:${filter.order}`}
            onChange={(e) => {
              const [sort, order] = e.target.value.split(':') as [RiskFilter['sort'], RiskFilter['order']];
              setFilter({ ...filter, sort, order });
            }}
          />
        </div>

        {selected.size > 0 && (
          <div className="selbar" role="region" aria-label={t('risk.selection')}>
            <b>{t('risk.selected', { count: selected.size })}</b>
            {canBulk && (
              <>
                <Button size="small" variant="quiet" onClick={() => setBulk('owner')}>
                  {t('risk.changeOwner')}
                </Button>
                <Button size="small" variant="quiet" onClick={() => setBulk('category')}>
                  {t('risk.changeCategory')}
                </Button>
              </>
            )}
            <Button size="small" variant="quiet" onClick={() => setSelected(new Set())}>
              {t('risk.clearSelection')}
            </Button>
          </div>
        )}

        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.isPending && rows.length === 0 ? (
          <Empty title={t('risk.noneMatch')} body={t('risk.noneMatchBody')} />
        ) : (
          <div className="table-wrap">
            <table className={`t t--register${compact ? ' t--compact' : ''}`} aria-busy={list.isPending || undefined}>
              <caption className="visually-hidden">{t('risk.register')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: 44 }}>
                    <input type="checkbox" aria-label={t('risk.selectAll')} checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.id)))} />
                  </th>
                  <th scope="col" style={{ width: '38%' }}>{t('risk.risk')}</th>
                  <th scope="col">{t('risk.owner')}</th>
                  <th scope="col">{t('risk.inherent')}</th>
                  <th scope="col">{t('risk.residual')}</th>
                  <th scope="col">{t('risk.appetite')}</th>
                  <th scope="col">{t('risk.updated')}</th>
                </tr>
              </thead>
              <tbody>
                {list.isPending
                  ? [0, 1, 2, 3, 4].map((i) => (
                      <tr key={i}>
                        {[0, 1, 2, 3, 4, 5, 6].map((c) => (
                          <td key={c}>
                            <span className="skeleton" style={{ height: 14, width: c ? '60%' : 16 }} />
                          </td>
                        ))}
                      </tr>
                    ))
                  : rows.map((r: RiskRow) => (
                      <tr key={r.id}>
                        <td>
                          <input type="checkbox" aria-label={t('risk.selectOne', { title: r.title })} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                        </td>
                        <td>
                          <Link to={`/risks/${r.id}`} style={{ fontWeight: 600 }}>
                            {r.title}
                          </Link>
                          <span className="t__sub">
                            <span className="num">{r.riskNo}</span>, {catMap.get(r.categoryId)?.name ?? r.categoryCode ?? ''} · {r.orgUnitName ?? unitMap.get(r.orgUnitId)?.name ?? ''}
                          </span>
                        </td>
                        <td>{owner(r.ownerId)}</td>
                        {r.inherentBand || r.residualBand ? (
                          <>
                            <td>{r.inherentBand ? <SeverityChip band={r.inherentBand} score={num(r.inherentScore)} /> : <span className="muted">—</span>}</td>
                            <td>{r.residualBand ? <SeverityChip band={r.residualBand} score={num(r.residualScore)} /> : <span className="muted">{t('risk.notAssessed')}</span>}</td>
                          </>
                        ) : (
                          <td colSpan={2}>
                            <span className="t__assess">
                              <span className="muted">{t('risk.notAssessedYet')}</span>
                              {canAssess && r.status !== 'retired' && (
                                <Link to={`/risks/${r.id}?tab=assessments`} className="btn btn--small">
                                  {t('risk.assess')}
                                </Link>
                              )}
                            </span>
                          </td>
                        )}
                        <td>{above.has(r.id) ? <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{t('risk.above')}</span> : r.status !== 'active' ? <StatusLabel status={r.status} /> : r.residualBand ? <span className="muted">{t('risk.within')}</span> : <span className="muted">—</span>}</td>
                        <td className="num muted">{f.shortDate(r.updatedAt)}</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}
        {list.hasNextPage && (
          <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 12 }}>
            <Button onClick={() => void list.fetchNextPage()} busy={list.isFetchingNextPage}>
              {t('risk.showMore')}
            </Button>
          </div>
        )}
      </div>

      {bulk && (
        <BulkDialog
          kind={bulk}
          ids={[...selected]}
          onClose={(done) => {
            setBulk(null);
            if (done) setSelected(new Set());
          }}
        />
      )}
      <FormDialog open={saving} title={t('risk.saveView')} description={t('risk.saveViewIntro')} submitLabel={t('risk.saveView')} busy={saveView.isPending} error={saveView.formError} onClose={() => setSaving(false)} onSubmit={() => viewName.trim() && !nameTaken && saveView.mutate(undefined)}>
        <TextField label={t('risk.viewName')} required maxLength={100} value={viewName} onChange={(e) => setViewName(e.target.value)} error={nameTaken ? t('risk.viewNameTaken') : undefined} />
        <CheckboxField label={t('risk.shareView')} checked={shared} onChange={(e) => setShared(e.target.checked)} />
      </FormDialog>
    </>
  );
}
