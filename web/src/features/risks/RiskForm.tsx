import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { useCategories, useObjectives, useOrgTree } from '../../api/admin-queries';
import type { Category2, RiskAggregate, RiskRow } from '../../api/models';
import { useMe } from '../../api/queries';
import { rk, useDriverCategories, useImpactCategories, useTemplates } from '../../api/risk-queries';
import { CustomFields, toExt, validateExt, type ExtValues } from '../../forms/CustomFields';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useCustomFields } from '../../api/queries';
import { useApiMutation } from '../../lib/mutate';
import { Button } from '../../ui/Button';
import { SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { PageHeader, Section } from '../../ui/Page';
import { orgOptions } from '../admin/People';

interface Line {
  categoryId: string;
  description: string;
}

function Lines({ title, hint, lines, setLines, categories, addLabel }: { title: string; hint: string; lines: Line[]; setLines: (l: Line[]) => void; categories: Category2[]; addLabel: string }) {
  const { t } = useTranslation();
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <fieldset className="lines">
      <legend>{title}</legend>
      <p className="field__hint">{hint}</p>
      {lines.map((l, i) => (
        <div className="lines__row" key={i}>
          <SelectField
            label={t('risk.lineCategory', { n: i + 1 })}
            placeholder={t('risk.noCategory')}
            options={categories.filter((c) => c.active).map((c) => ({ value: c.id, label: c.name }))}
            value={l.categoryId}
            onChange={(e) => set(i, { categoryId: e.target.value })}
          />
          <TextField label={t('risk.lineText', { n: i + 1 })} maxLength={1000} value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
          <Button variant="quiet" size="small" aria-label={t('risk.removeLine', { n: i + 1 })} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
            {t('risk.remove')}
          </Button>
        </div>
      ))}
      {lines.length < 50 && (
        <Button size="small" onClick={() => setLines([...lines, { categoryId: '', description: '' }])}>
          {addLabel}
        </Button>
      )}
    </fieldset>
  );
}

const fromAggregate = (rows: { description: string; category: string | null }[], cats: Category2[]): Line[] =>
  rows.map((r) => ({ description: r.description, categoryId: cats.find((c) => c.name === r.category || c.code === r.category)?.id ?? '' }));

/**
 * Create and edit a risk (URK-02): template, a duplicate check while typing the title, drivers and impacts,
 * linked objectives and the tenant's custom fields.
 */
export function RiskForm({ existing }: { existing?: RiskAggregate }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const me = useMe();
  const units = useOrgTree();
  const cats = useCategories();
  const objectives = useObjectives();
  const templates = useTemplates();
  const driverCats = useDriverCategories();
  const impactCats = useImpactCategories();
  const defs = useCustomFields('RISK');
  const r = existing?.risk;
  const ownerName = usePeopleNames([r?.ownerId]);

  const [templateId, setTemplateId] = useState('');
  const [title, setTitle] = useState(r?.title ?? '');
  const [description, setDescription] = useState(r?.description ?? '');
  const [orgUnitId, setOrgUnitId] = useState(r?.orgUnitId ?? '');
  const [categoryId, setCategoryId] = useState(r?.categoryId ?? '');
  const [owner, setOwner] = useState<Person | null>(null);
  const [drivers, setDrivers] = useState<Line[]>([]);
  const [impacts, setImpacts] = useState<Line[]>([]);
  const [objectiveIds, setObjectiveIds] = useState<string[]>(existing?.objectives.map((o) => o.id) ?? []);
  const [ext, setExt] = useState<ExtValues>((r?.ext as ExtValues) ?? {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [debounced, setDebounced] = useState('');

  // Defaults once the data arrives: the person's own unit and themselves as owner for a new risk; the stored lines when editing.
  useEffect(() => {
    if (!r && me.data && !owner) {
      setOwner({ id: me.data.user.id, name: me.data.user.name, email: me.data.user.email, status: 'active' });
      if (!orgUnitId && me.data.user.orgUnitId) setOrgUnitId(me.data.user.orgUnitId);
    }
  }, [me.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const storedOwner = ownerName(r?.ownerId);
  useEffect(() => {
    // Fill in the stored owner, and their name once the directory answers, unless someone else was chosen.
    if (r && (!owner || (owner.id === r.ownerId && owner.name === '…'))) setOwner({ id: r.ownerId, name: storedOwner, email: '', status: 'active' });
  }, [r, storedOwner]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (existing && driverCats.data && impactCats.data) {
      setDrivers(fromAggregate(existing.drivers, driverCats.data));
      setImpacts(fromAggregate(existing.impacts, impactCats.data));
    }
  }, [existing, driverCats.data, impactCats.data]);
  useEffect(() => {
    const h = setTimeout(() => setDebounced(title.trim()), 400);
    return () => clearTimeout(h);
  }, [title]);

  const dupes = useQuery({
    queryKey: ['risks', 'duplicates', debounced],
    enabled: debounced.length >= 5 && debounced !== r?.title,
    queryFn: async () => data<{ id: string; riskNo: string; title: string; similarity: number }[]>(await api.GET('/v1/risks/duplicates', { params: { query: { title: debounced } } })),
  });
  const similar = (dupes.data ?? []).filter((d) => d.id !== r?.id).slice(0, 3);

  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const tpl = templates.data?.find((x) => x.id === id);
    if (!tpl) return;
    if (!title) setTitle(tpl.title);
    if (!description && tpl.description) setDescription(tpl.description);
    setCategoryId(tpl.categoryId);
    if (!drivers.length) setDrivers(tpl.defaultDrivers.map((d) => ({ categoryId: '', description: d })));
    if (!impacts.length) setImpacts(tpl.defaultImpacts.map((d) => ({ categoryId: '', description: d })));
  };

  const body = () => ({
    title: title.trim(),
    description: description.trim() || (r ? null : undefined),
    orgUnitId,
    categoryId,
    ownerId: owner!.id,
    drivers: drivers.filter((d) => d.description.trim()).map((d) => ({ driverCategoryId: d.categoryId || null, description: d.description.trim() })),
    impacts: impacts.filter((d) => d.description.trim()).map((d) => ({ impactCategoryId: d.categoryId || null, description: d.description.trim() })),
    objectiveIds,
    ext: toExt(defs.data ?? [], ext),
  });

  const save = useApiMutation({
    fn: async () =>
      r
        ? data<RiskRow>(await api.PATCH('/v1/risks/{id}', { params: { path: { id: r.id } }, headers: ifMatch(r.version), body: body() as never }))
        : data<RiskRow>(await api.POST('/v1/risks', { body: { ...body(), templateId: templateId || undefined } as never })),
    invalidate: [rk.risks],
    success: r ? t('risk.saved') : t('risk.created'),
    onDone: (out) => nav(`/risks/${out.id}`),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (title.trim().length < 3) errs.title = t('risk.titleShort');
    if (!orgUnitId) errs.orgUnitId = t('risk.required');
    if (!categoryId) errs.categoryId = t('risk.required');
    if (!owner) errs.ownerId = t('risk.required');
    Object.assign(errs, validateExt(defs.data ?? [], ext, t));
    setErrors(errs);
    if (!Object.keys(errs).length) save.mutate(undefined);
  };
  const err = (k: string) => errors[k] ?? save.fieldErrors[k];

  return (
    <>
      <PageHeader
        title={r ? t('risk.editTitle', { no: r.riskNo }) : t('risk.newRisk')}
        intro={r ? undefined : t('risk.newIntro')}
        back={<Link to={r ? `/risks/${r.id}` : '/risks'}>{r ? r.title : t('risk.register')}</Link>}
      />
      <form className="stack form-page" onSubmit={submit} noValidate>
        {save.formError && <Banner tone="critical">{save.formError}</Banner>}
        <Section title={t('risk.whatRisk')}>
          {!r && (templates.data?.length ?? 0) > 0 && (
            <SelectField
              label={t('risk.template')}
              hint={t('risk.templateHint')}
              placeholder={t('risk.noTemplate')}
              options={templates.data!.filter((x) => x.active !== false).map((x) => ({ value: x.id, label: x.title }))}
              value={templateId}
              onChange={(e) => applyTemplate(e.target.value)}
            />
          )}
          <TextField label={t('risk.title')} required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} error={err('title')} hint={t('risk.titleHint')} />
          {similar.length > 0 && (
            <div className="callout" role="status">
              <b>{t('risk.similarFound')}</b>
              <ul>
                {similar.map((d) => (
                  <li key={d.id}>
                    <Link to={`/risks/${d.id}`} target="_blank">
                      <span className="num">{d.riskNo}</span> {d.title}
                    </Link>
                  </li>
                ))}
              </ul>
              <span className="field__hint">{t('risk.similarHint')}</span>
            </div>
          )}
          <TextAreaField label={t('risk.description')} rows={4} maxLength={8000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Section>

        <Section title={t('risk.whereWho')}>
          <div className="form-row">
            <SelectField label={t('admin.user.orgUnitId')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={orgUnitId} onChange={(e) => setOrgUnitId(e.target.value)} error={err('orgUnitId')} />
            <SelectField
              label={t('risk.category')}
              required
              placeholder={t('field.choose')}
              options={(cats.data ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.name}` }))}
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              error={err('categoryId')}
            />
          </div>
          <PersonPicker label={t('risk.owner')} required value={owner} onChange={setOwner} error={err('ownerId')} hint={t('risk.ownerHint')} />
        </Section>

        <Section title={t('risk.causesEffects')}>
          <Lines title={t('risk.drivers')} hint={t('risk.driversHint')} lines={drivers} setLines={setDrivers} categories={driverCats.data ?? []} addLabel={t('risk.addDriver')} />
          <Lines title={t('risk.impacts')} hint={t('risk.impactsHint')} lines={impacts} setLines={setImpacts} categories={impactCats.data ?? []} addLabel={t('risk.addImpact')} />
        </Section>

        {(objectives.data?.length ?? 0) > 0 && (
          <Section title={t('risk.objectives')}>
            <fieldset className="checks">
              <legend className="visually-hidden">{t('risk.objectives')}</legend>
              <p className="field__hint">{t('risk.objectivesHint')}</p>
              {objectives.data!.filter((o) => o.status !== 'closed').map((o) => (
                <label key={o.id} className="check">
                  <input
                    type="checkbox"
                    checked={objectiveIds.includes(o.id)}
                    onChange={(e) => setObjectiveIds(e.target.checked ? [...objectiveIds, o.id] : objectiveIds.filter((x) => x !== o.id))}
                  />
                  <span>
                    <span className="num">{o.code}</span> {o.name}
                  </span>
                </label>
              ))}
            </fieldset>
          </Section>
        )}

        {(defs.data?.length ?? 0) > 0 && (
          <Section title={t('risk.moreDetails')}>
            <CustomFields objectType="RISK" values={ext} onChange={setExt} errors={{ ...errors, ...save.fieldErrors }} />
          </Section>
        )}

        <div className="form-actions">
          <Button type="submit" variant="primary" busy={save.isPending}>
            {r ? t('risk.saveChanges') : t('risk.saveDraft')}
          </Button>
          <Link to={r ? `/risks/${r.id}` : '/risks'} className="btn btn--quiet">
            {t('action.cancel')}
          </Link>
        </div>
        {!r && <p className="field__hint">{t('risk.draftNote')}</p>}
      </form>
    </>
  );
}

export function NewRiskPage() {
  return <RiskForm />;
}
