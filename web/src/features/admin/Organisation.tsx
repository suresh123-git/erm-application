import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, keys, useCategories, useObjectives, useOrgTree } from '../../api/admin-queries';
import type { Objective, OrgUnitRow, RiskCategory } from '../../api/models';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { FormDialog, PageHeader } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tree } from '../../ui/Tree';
import { orgOptions } from './People';

const UNIT_TYPES = ['legal_entity', 'business_unit', 'department', 'site', 'other'] as const;
const ENTITY_TYPES = ['company', 'listed_entity', 'sebi_regulated_entity', 'rbi_regulated_entity', 'insurer', 'data_fiduciary', 'india_body_corporate', 'eu_personal_data'] as const;
const today = () => new Date().toISOString().slice(0, 10);

function UnitDialog({ mode, unit, parent, onClose }: { mode: 'add' | 'edit'; unit?: OrgUnitRow; parent?: OrgUnitRow; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({
    name: unit?.name ?? '',
    code: '',
    type: 'business_unit' as (typeof UNIT_TYPES)[number],
    validFrom: '',
    validTo: unit?.validTo ?? '',
    entityTypes: unit?.entityTypes ?? [],
  });
  const [tried, setTried] = useState(false);
  const m = useApiMutation({
    fn: async () =>
      mode === 'add'
        ? data(await api.POST('/v1/org-units', { body: { parentId: parent!.id, code: v.code.trim(), name: v.name.trim(), type: v.type, validFrom: v.validFrom || undefined } }))
        : data(
            await api.PATCH('/v1/org-units/{id}', {
              params: { path: { id: unit!.id } },
              headers: ifMatch(unit!.version),
              body: { name: v.name.trim(), validTo: v.validTo || null, entityTypes: v.entityTypes as never },
            }),
          ),
    invalidate: [keys.orgUnits],
    success: mode === 'add' ? t('admin.unitAdded') : t('admin.unitSaved'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={mode === 'add' ? t('admin.addUnitUnder', { name: parent!.name }) : t('admin.editUnit', { name: unit!.name })}
      submitLabel={mode === 'add' ? t('admin.addUnit') : t('action.save')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (v.name.trim() && (mode === 'edit' || v.code.trim())) m.mutate(undefined);
      }}
    >
      <TextField label={t('admin.unitName')} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={tried && !v.name.trim() ? t('field.required', { label: t('admin.unitName').toLowerCase() }) : m.fieldErrors.name} />
      {mode === 'add' ? (
        <>
          <div className="form-row">
            <TextField label={t('admin.unitCode')} required maxLength={40} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} error={tried && !v.code.trim() ? t('field.required', { label: t('admin.unitCode').toLowerCase() }) : m.fieldErrors.code} />
            <SelectField label={t('admin.unitType')} required options={UNIT_TYPES.map((x) => ({ value: x, label: t(`admin.unitTypes.${x}`) }))} value={v.type} onChange={(e) => setV({ ...v, type: e.target.value as typeof v.type })} />
          </div>
          <TextField label={t('admin.validFrom')} type="date" hint={t('admin.unitFromHint')} value={v.validFrom} onChange={(e) => setV({ ...v, validFrom: e.target.value })} />
        </>
      ) : (
        <>
          <TextField label={t('admin.unitClose')} type="date" hint={t('admin.unitCloseHint')} value={v.validTo ?? ''} onChange={(e) => setV({ ...v, validTo: e.target.value })} error={m.fieldErrors.validTo} />
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="field__label">{t('admin.entityTypes')}</legend>
            <p className="field__hint" style={{ marginBottom: 4 }}>
              {t('admin.entityTypesHint')}
            </p>
            <div className="checks">
              {ENTITY_TYPES.map((x) => (
                <CheckboxField
                  key={x}
                  label={t(`admin.entity.${x}`)}
                  checked={v.entityTypes.includes(x)}
                  onChange={(e) => setV({ ...v, entityTypes: e.target.checked ? [...v.entityTypes, x] : v.entityTypes.filter((y) => y !== x) })}
                />
              ))}
            </div>
          </fieldset>
        </>
      )}
    </FormDialog>
  );
}

/** Org tree editor with validity dates (UOR-01). Closing a unit sets the date it stops being valid; history is kept. */
export function OrganisationPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const org = useOrgTree();
  const perms = usePermissions();
  const [dialog, setDialog] = useState<{ mode: 'add' | 'edit'; unit: OrgUnitRow } | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  if (org.isPending) return <Loading />;
  if (org.isError) return <ErrorState error={org.error} onRetry={() => void org.refetch()} />;
  const nodes = org.data.filter((u) => showClosed || !u.validTo || u.validTo >= today());
  return (
    <>
      <PageHeader title={t('admin.s.org')} intro={t('admin.orgIntro')} />
      <div style={{ marginBottom: 12 }}>
        <CheckboxField label={t('admin.showClosed')} checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
      </div>
      <div className="panel">
        <Tree
          label={t('admin.s.org')}
          nodes={nodes}
          initiallyOpen={3}
          render={(u) => {
            const closed = !!u.validTo && u.validTo < today();
            return (
              <>
                <span className="tree__name">{u.name}</span>
                <span className="tree__meta num">{u.code}</span>
                <span className="tree__meta">{t(`admin.unitTypes.${u.type}`, { defaultValue: u.type })}</span>
                {closed ? <SeverityChip status band={null} label={t('admin.closedOn', { date: f.shortDate(u.validTo!) })} /> : u.validTo ? <span className="tree__meta">{t('admin.closesOn', { date: f.shortDate(u.validTo) })}</span> : null}
                <span className="tree__actions">
                  {perms.can('ORG_UNIT', 'CREATE') && !closed && (
                    <Button size="small" variant="quiet" onClick={() => setDialog({ mode: 'add', unit: u })} aria-label={t('admin.addUnitUnder', { name: u.name })}>
                      {t('admin.addUnit')}
                    </Button>
                  )}
                  {perms.can('ORG_UNIT', 'CHANGE') && (
                    <Button size="small" variant="quiet" onClick={() => setDialog({ mode: 'edit', unit: u })} aria-label={t('admin.editUnit', { name: u.name })}>
                      {t('admin.edit')}
                    </Button>
                  )}
                </span>
              </>
            );
          }}
        />
      </div>
      {dialog && <UnitDialog mode={dialog.mode} unit={dialog.mode === 'edit' ? dialog.unit : undefined} parent={dialog.mode === 'add' ? dialog.unit : undefined} onClose={() => setDialog(null)} />}
    </>
  );
}

function ObjectiveDialog({ objective, onClose }: { objective?: Objective; onClose: () => void }) {
  const { t } = useTranslation();
  const org = useOrgTree();
  const objectives = useObjectives();
  const [owner, setOwner] = useState<Person | null>(null);
  const [v, setV] = useState({
    code: objective?.code ?? '',
    name: objective?.name ?? '',
    description: objective?.description ?? '',
    orgUnitId: objective?.orgUnitId ?? '',
    parentId: objective?.parentId ?? '',
    periodStart: objective?.periodStart ?? '',
    periodEnd: objective?.periodEnd ?? '',
  });
  const [tried, setTried] = useState(false);
  const m = useApiMutation({
    fn: async () =>
      objective
        ? data(
            await api.PATCH('/v1/objectives/{id}', {
              params: { path: { id: objective.id } },
              headers: ifMatch(objective.version),
              body: { name: v.name.trim(), description: v.description, ownerId: owner?.id, periodStart: v.periodStart || undefined, periodEnd: v.periodEnd || undefined } as never,
            }),
          )
        : data(
            await api.POST('/v1/objectives', {
              body: { code: v.code.trim(), name: v.name.trim(), description: v.description || undefined, orgUnitId: v.orgUnitId, parentId: v.parentId || null, ownerId: owner?.id ?? null, periodStart: v.periodStart || undefined, periodEnd: v.periodEnd || undefined } as never,
            }),
          ),
    invalidate: [keys.objectives],
    success: objective ? t('admin.objectiveSaved') : t('admin.objectiveAdded'),
    onDone: onClose,
  });
  const req = (ok: boolean, label: string) => (tried && !ok ? t('field.required', { label: label.toLowerCase() }) : undefined);
  return (
    <FormDialog
      open
      title={objective ? t('admin.editObjective') : t('admin.newObjective')}
      submitLabel={objective ? t('action.save') : t('admin.addObjective')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (v.name.trim() && (objective || (v.code.trim() && v.orgUnitId))) m.mutate(undefined);
      }}
    >
      {!objective && (
        <div className="form-row">
          <TextField label={t('admin.objCode')} required maxLength={40} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} error={req(!!v.code.trim(), t('admin.objCode')) ?? m.fieldErrors.code} />
          <SelectField label={t('admin.user.orgUnitId')} required placeholder={t('field.choose')} options={orgOptions(org.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} error={req(!!v.orgUnitId, t('admin.user.orgUnitId'))} />
        </div>
      )}
      <TextField label={t('admin.objName')} required maxLength={300} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={req(!!v.name.trim(), t('admin.objName')) ?? m.fieldErrors.name} />
      <TextAreaField label={t('admin.objDescription')} maxLength={4000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
      {!objective && (
        <SelectField
          label={t('admin.objParent')}
          placeholder={t('admin.objNoParent')}
          options={(objectives.data ?? []).map((o) => ({ value: o.id, label: `${o.code} ${o.name}` }))}
          value={v.parentId}
          onChange={(e) => setV({ ...v, parentId: e.target.value })}
        />
      )}
      <PersonPicker label={t('admin.objOwner')} value={owner} onChange={setOwner} hint={objective?.ownerId ? t('admin.objOwnerKeep') : undefined} />
      <div className="form-row">
        <TextField label={t('admin.objFrom')} type="date" value={v.periodStart} onChange={(e) => setV({ ...v, periodStart: e.target.value })} />
        <TextField label={t('admin.objTo')} type="date" value={v.periodEnd} min={v.periodStart || undefined} onChange={(e) => setV({ ...v, periodEnd: e.target.value })} error={m.fieldErrors.periodEnd} />
      </div>
    </FormDialog>
  );
}

/** Objectives (UOR-02): what the organisation is trying to achieve, which risks are linked to. */
export function ObjectivesPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useObjectives();
  const units = byId(useOrgTree().data);
  const name = usePeopleNames((list.data ?? []).map((o) => o.ownerId));
  const [dialog, setDialog] = useState<{ objective?: Objective } | null>(null);
  return (
    <>
      <PageHeader
        title={t('admin.s.objectives')}
        intro={t('admin.objectivesIntro')}
        actions={
          <Can object="OBJECTIVE" activity="CHANGE">
            <Button variant="primary" onClick={() => setDialog({})}>
              {t('admin.newObjective')}
            </Button>
          </Can>
        }
      />
      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <DataTable
          caption={t('admin.s.objectives')}
          loading={list.isPending}
          rows={list.data ?? []}
          rowKey={(o) => o.id}
          empty={<Empty title={t('admin.noObjectives')} body={t('admin.noObjectivesBody')} />}
          columns={[
            {
              key: 'name',
              header: t('admin.objName'),
              width: '40%',
              sortValue: (o) => o.code,
              render: (o) => (
                <>
                  <span style={{ fontWeight: 600 }}>{o.name}</span>
                  <span className="t__sub num">{o.code}</span>
                </>
              ),
            },
            { key: 'unit', header: t('admin.user.orgUnitId'), render: (o) => units.get(o.orgUnitId)?.name ?? '—' },
            { key: 'owner', header: t('admin.objOwner'), render: (o) => (o.ownerId ? name(o.ownerId) : '—') },
            { key: 'period', header: t('admin.objPeriod'), render: (o) => (o.periodStart ? <span className="num">{`${f.shortDate(o.periodStart)} – ${o.periodEnd ? f.shortDate(o.periodEnd) : '…'}`}</span> : '—') },
            {
              key: 'act',
              header: t('home.action'),
              hideHeader: true,
              align: 'end',
              render: (o) => (
                <Can object="OBJECTIVE" activity="CHANGE">
                  <Button size="small" variant="quiet" onClick={() => setDialog({ objective: o })} aria-label={`${t('admin.edit')}: ${o.name}`}>
                    {t('admin.edit')}
                  </Button>
                </Can>
              ),
            },
          ]}
        />
      )}
      {dialog && <ObjectiveDialog objective={dialog.objective} onClose={() => setDialog(null)} />}
    </>
  );
}

function CategoryDialog({ category, parent, onClose }: { category?: RiskCategory; parent?: RiskCategory | null; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({ code: '', name: category?.name ?? '', description: category?.description ?? '', active: category?.active ?? true });
  const [tried, setTried] = useState(false);
  const m = useApiMutation({
    fn: async () =>
      category
        ? data(
            await api.PATCH('/v1/risk-categories/{id}', {
              params: { path: { id: category.id } },
              headers: ifMatch(category.version),
              body: { name: v.name.trim(), description: v.description || null, active: v.active },
            }),
          )
        : data(await api.POST('/v1/risk-categories', { body: { code: v.code.trim().toUpperCase(), name: v.name.trim(), parentId: parent?.id ?? null, description: v.description || undefined } })),
    invalidate: [keys.categories],
    success: category ? t('admin.categorySaved') : t('admin.categoryAdded'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={category ? t('admin.editCategory', { name: category.name }) : parent ? t('admin.addCategoryUnder', { name: parent.name }) : t('admin.newCategory')}
      submitLabel={category ? t('action.save') : t('admin.addCategory')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (v.name.trim() && (category || v.code.trim())) m.mutate(undefined);
      }}
    >
      {!category && (
        <TextField
          label={t('admin.catCode')}
          hint={t('admin.roleCodeHint')}
          required
          value={v.code}
          onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })}
          error={tried && !v.code.trim() ? t('field.required', { label: t('admin.catCode').toLowerCase() }) : m.fieldErrors.code}
        />
      )}
      <TextField label={t('admin.catName')} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={tried && !v.name.trim() ? t('field.required', { label: t('admin.catName').toLowerCase() }) : m.fieldErrors.name} />
      <TextAreaField label={t('admin.objDescription')} maxLength={2000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
      {category && <CheckboxField label={t('admin.catActive')} checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />}
    </FormDialog>
  );
}

/** Risk taxonomy maintenance (UOR-02 / UAD-02). Seeded categories can be renamed or retired, not deleted. */
export function CategoriesPage() {
  const { t } = useTranslation();
  const list = useCategories();
  const perms = usePermissions();
  const canChange = perms.can('CONFIG', 'CHANGE');
  const [dialog, setDialog] = useState<{ category?: RiskCategory; parent?: RiskCategory | null } | null>(null);
  if (list.isPending) return <Loading />;
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  return (
    <>
      <PageHeader
        title={t('admin.s.categories')}
        intro={t('admin.categoriesIntro')}
        actions={
          canChange && (
            <Button variant="primary" onClick={() => setDialog({ parent: null })}>
              {t('admin.newCategory')}
            </Button>
          )
        }
      />
      <div className="panel">
        <Tree
          label={t('admin.s.categories')}
          nodes={list.data}
          initiallyOpen={1}
          render={(c) => (
            <>
              <span className="tree__name" style={{ opacity: c.active ? 1 : 0.6 }}>
                {c.name}
              </span>
              <span className="tree__meta num">{c.code}</span>
              {!c.active && <SeverityChip status band={null} label={t('admin.retired')} />}
              {canChange && (
                <span className="tree__actions">
                  {c.depth === 0 && (
                    <Button size="small" variant="quiet" onClick={() => setDialog({ parent: c })} aria-label={t('admin.addCategoryUnder', { name: c.name })}>
                      {t('admin.addSub')}
                    </Button>
                  )}
                  <Button size="small" variant="quiet" onClick={() => setDialog({ category: c })} aria-label={t('admin.editCategory', { name: c.name })}>
                    {t('admin.edit')}
                  </Button>
                </span>
              )}
            </>
          )}
        />
      </div>
      {dialog && <CategoryDialog category={dialog.category} parent={dialog.parent} onClose={() => setDialog(null)} />}
    </>
  );
}
