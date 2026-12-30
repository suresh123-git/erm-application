import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { keys, useRoles, useActiveScoring, useAllCustomFields, useNumberRanges, useScoringProfile, useScoringProfiles, useWorkflowDefinitions } from '../../api/admin-queries';
import type { CustomFieldDef, NumberRange, ScoringDefinition, ScoringProfile, TenantSettings } from '../../api/models';
import { useTenantSettings } from '../../api/queries';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Facts, FormDialog, PageHeader, Section } from '../../ui/Page';
import { SeverityChip, severityOf } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { pretty } from '../work/WorkPage';

// ---------------------------------------------------------------- scoring

function BandStrip({ def }: { def: ScoringDefinition }) {
  const { t } = useTranslation();
  const max = Math.max(...def.bands.map((b) => b.max));
  return (
    <div role="img" aria-label={t('admin.bandStrip', { bands: def.bands.map((b) => `${b.label} ${b.min}–${b.max}`).join(', ') })} style={{ display: 'flex', gap: 2, height: 28, borderRadius: 8, overflow: 'hidden' }}>
      {def.bands.map((b) => (
        <div key={b.code} className={`chip chip--${severityOf(b.code) ?? 'neutral'}`} style={{ flex: b.max - b.min + 1, borderRadius: 0, justifyContent: 'center', fontSize: 12 }}>
          {b.label} {b.min}–{b.max}
        </div>
      ))}
      <span className="visually-hidden">{max}</span>
    </div>
  );
}

function ProfileView({ profile, editable, onChange }: { profile: ScoringProfile; editable: boolean; onChange?: (d: ScoringDefinition) => void }) {
  const { t } = useTranslation();
  const def = profile.definition;
  const setLevel = (di: number, li: number, field: 'label' | 'description', v: string) => {
    const next = structuredClone(def);
    next.dimensions[di]!.levels[li]![field] = v;
    onChange?.(next);
  };
  const setBand = (bi: number, field: 'label' | 'min' | 'max', v: string) => {
    const next = structuredClone(def);
    const b = next.bands[bi]!;
    if (field === 'label') b.label = v;
    else b[field] = Number(v);
    onChange?.(next);
  };
  return (
    <>
      <Section title={t('admin.bands')}>
        <BandStrip def={def} />
        {editable && (
          <table className="t" style={{ marginTop: 16 }}>
            <caption className="visually-hidden">{t('admin.bands')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.bandCode')}</th>
                <th scope="col">{t('admin.bandLabel')}</th>
                <th scope="col">{t('admin.bandFrom')}</th>
                <th scope="col">{t('admin.bandTo')}</th>
              </tr>
            </thead>
            <tbody>
              {def.bands.map((b, i) => (
                <tr key={b.code}>
                  <td className="num">{b.code}</td>
                  <td>
                    <input className="input" aria-label={t('admin.bandLabelFor', { code: b.code })} value={b.label} onChange={(e) => setBand(i, 'label', e.target.value)} />
                  </td>
                  <td>
                    <input className="input" inputMode="numeric" aria-label={t('admin.bandFromFor', { code: b.code })} value={b.min} onChange={(e) => setBand(i, 'min', e.target.value)} style={{ maxWidth: 90 }} />
                  </td>
                  <td>
                    <input className="input" inputMode="numeric" aria-label={t('admin.bandToFor', { code: b.code })} value={b.max} onChange={(e) => setBand(i, 'max', e.target.value)} style={{ maxWidth: 90 }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      {def.dimensions.map((d, di) => (
        <Section key={d.key} title={`${d.label}${def.scoredDimensions.includes(d.key) ? '' : ` ${t('admin.notScored')}`}`}>
          <table className="t">
            <caption className="visually-hidden">{d.label}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: 70 }}>
                  {t('admin.level')}
                </th>
                <th scope="col" style={{ width: '30%' }}>
                  {t('admin.levelLabel')}
                </th>
                <th scope="col">{t('admin.levelMeaning')}</th>
              </tr>
            </thead>
            <tbody>
              {d.levels.map((l, li) => (
                <tr key={l.level}>
                  <td className="num">{l.level}</td>
                  <td>{editable ? <input className="input" aria-label={t('admin.levelLabelFor', { dim: d.label, n: l.level })} value={l.label} onChange={(e) => setLevel(di, li, 'label', e.target.value)} /> : l.label}</td>
                  <td>
                    {editable ? (
                      <input className="input" aria-label={t('admin.levelMeaningFor', { dim: d.label, n: l.level })} value={l.description ?? ''} onChange={(e) => setLevel(di, li, 'description', e.target.value)} />
                    ) : (
                      <span className="muted">{l.description ?? '—'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ))}
    </>
  );
}

function Preview({ def }: { def: ScoringDefinition }) {
  const { t } = useTranslation();
  const scored = def.dimensions.filter((d) => def.scoredDimensions.includes(d.key));
  const [ratings, setRatings] = useState<Record<string, number>>(() => Object.fromEntries(scored.map((d) => [d.key, Math.ceil(d.levels.length / 2)])));
  const m = useApiMutation({ fn: async () => data<{ score: number; band: { code: string; label: string } }>(await api.POST('/v1/scoring-profiles/preview', { body: { definition: def, ratings } })) });
  return (
    <Section title={t('admin.tryScore')}>
      <div className="form-row" style={{ alignItems: 'end' }}>
        {scored.map((d) => (
          <SelectField key={d.key} label={d.label} options={d.levels.map((l) => ({ value: String(l.level), label: `${l.level} ${l.label}` }))} value={String(ratings[d.key] ?? '')} onChange={(e) => setRatings({ ...ratings, [d.key]: Number(e.target.value) })} />
        ))}
        <div>
          <Button onClick={() => m.mutate(undefined)} busy={m.isPending}>
            {t('admin.score')}
          </Button>
        </div>
      </div>
      <div role="status" style={{ marginTop: 12 }}>
        {m.data && <SeverityChip band={m.data.band.code} score={m.data.score} label={m.data.band.label} />}
        {m.formError && <p className="form-error">{m.formError}</p>}
      </div>
    </Section>
  );
}

/** Scoring scales and bands (UAD-02): versions are immutable once active; changes are a new draft that is activated now or on a date. */
export function ScoringPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const canChange = perms.can('CONFIG', 'CHANGE');
  const list = useScoringProfiles();
  const active = useActiveScoring();
  const [selected, setSelected] = useState<string | null>(null);
  const shown = useScoringProfile(selected);
  const profile = selected ? shown.data : active.data;
  const [draft, setDraft] = useState<ScoringDefinition | null>(null);
  const [activating, setActivating] = useState(false);
  const [from, setFrom] = useState('');
  useEffect(() => setDraft(null), [profile?.id]);

  const newVersion = useApiMutation({
    fn: async () =>
      data<ScoringProfile>(
        await api.POST('/v1/scoring-profiles', {
          // The active-profile endpoint doesn't return the name, so take it from the versions list.
          body: { code: profile!.code, name: profile!.name ?? list.data?.find((x) => x.id === profile!.id)?.name ?? profile!.code, definition: profile!.definition },
        }),
      ),
    invalidate: [keys.scoring],
    success: t('admin.draftCreated'),
    onDone: (p) => setSelected(p.id),
  });
  const saveDraft = useApiMutation({
    fn: async () => data<ScoringProfile>(await api.PATCH('/v1/scoring-profiles/{id}', { params: { path: { id: profile!.id } }, body: { definition: draft } })),
    invalidate: [keys.scoring],
    success: t('admin.draftSaved'),
    onDone: () => setDraft(null),
  });
  const activate = useApiMutation({
    fn: async () => data<ScoringProfile>(await api.POST('/v1/scoring-profiles/{id}/activate', { params: { path: { id: profile!.id } }, body: from ? { effectiveFrom: from } : {} })),
    invalidate: [keys.scoring, ['heatmap']],
    success: (p) => (p.status === 'scheduled' ? t('admin.profileScheduled') : t('admin.profileActivated')),
    onDone: () => setActivating(false),
  });
  const cancel = useApiMutation({
    fn: async () => data(await api.POST('/v1/scoring-profiles/{id}/cancel-schedule', { params: { path: { id: profile!.id } } })),
    invalidate: [keys.scoring],
    success: t('admin.scheduleCancelled'),
  });

  if (list.isPending || active.isPending) return <Loading />;
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  const isDraft = profile?.status === 'draft';
  const summary = list.data.find((x) => x.id === profile?.id);
  const named = profile ? { ...profile, name: profile.name ?? summary?.name ?? profile.code, version: profile.version ?? summary?.version } : profile;
  const current = draft && named ? { ...named, definition: draft } : named;

  return (
    <>
      <PageHeader title={t('admin.s.scoring')} intro={t('admin.scoringIntro')} />
      <Section title={t('admin.versions')}>
        <DataTable
          caption={t('admin.versions')}
          rows={list.data}
          rowKey={(p) => p.id}
          columns={[
            {
              key: 'name',
              header: t('admin.profile'),
              width: '45%',
              render: (p) => (
                <button type="button" className="linkish" aria-pressed={profile?.id === p.id} onClick={() => setSelected(p.id)}>
                  {p.name} <span className="muted num">v{p.version}</span>
                </button>
              ),
            },
            { key: 'status', header: t('work.state'), render: (p) => (p.status === 'active' ? <SeverityChip status band="LOW" label={t('admin.active')} /> : t(`admin.pstatus.${p.status}`, { defaultValue: p.status })) },
            { key: 'from', header: t('admin.effectiveFrom'), render: (p) => (p.effectiveFrom ? f.date(p.effectiveFrom) : '—') },
          ]}
        />
      </Section>
      {current && (
        <>
          <div className="section-head" style={{ marginBottom: 24 }}>
            <h2>
              {current.name} <span className="muted num">v{current.version}</span>
            </h2>
            {canChange && (
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                {!isDraft && current.status !== 'scheduled' && (
                  <Button onClick={() => newVersion.mutate(undefined)} busy={newVersion.isPending}>
                    {t('admin.newVersion')}
                  </Button>
                )}
                {isDraft && draft && (
                  <Button onClick={() => saveDraft.mutate(undefined)} busy={saveDraft.isPending}>
                    {t('admin.saveDraft')}
                  </Button>
                )}
                {isDraft && (
                  <Button variant="primary" disabled={!!draft} onClick={() => setActivating(true)} title={draft ? t('admin.saveFirst') : undefined}>
                    {t('admin.activate')}
                  </Button>
                )}
                {current.status === 'scheduled' && (
                  <Button onClick={() => cancel.mutate(undefined)} busy={cancel.isPending}>
                    {t('admin.cancelSchedule')}
                  </Button>
                )}
              </div>
            )}
          </div>
          {(saveDraft.formError || newVersion.formError) && (
            <p className="form-error" role="alert" style={{ marginBottom: 16 }}>
              {saveDraft.formError ?? newVersion.formError}
            </p>
          )}
          {!isDraft && canChange && <p className="muted" style={{ marginBottom: 16 }}>{t('admin.immutableNote')}</p>}
          <ProfileView profile={current} editable={isDraft && canChange} onChange={setDraft} />
          <Preview def={current.definition} />
        </>
      )}
      <FormDialog
        open={activating}
        title={t('admin.activateTitle')}
        description={t('admin.activateIntro')}
        submitLabel={from ? t('admin.schedule') : t('admin.activateNow')}
        busy={activate.isPending}
        error={activate.formError}
        onClose={() => setActivating(false)}
        onSubmit={() => activate.mutate(undefined)}
      >
        <TextField label={t('admin.effectiveFrom')} type="date" hint={t('admin.effectiveHint')} value={from} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setFrom(e.target.value)} />
      </FormDialog>
    </>
  );
}

// ---------------------------------------------------------------- custom fields and number ranges

const OBJECT_TYPES = ['RISK', 'CONTROL', 'ISSUE', 'INCIDENT', 'ACTION_PLAN', 'INDICATOR', 'VENDOR', 'POLICY'];

function FieldDialog({ field, onClose }: { field?: CustomFieldDef; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({
    objectType: field?.objectType ?? 'RISK',
    key: field?.key ?? '',
    label: field?.label ?? '',
    dataType: field?.dataType ?? ('text' as CustomFieldDef['dataType']),
    required: field?.required ?? false,
    options: (field?.options ?? []).join('\n'),
    active: field?.active ?? true,
  });
  const [tried, setTried] = useState(false);
  const options = v.options.split('\n').map((s) => s.trim()).filter(Boolean);
  const m = useApiMutation({
    fn: async () =>
      field
        ? data(
            await api.PATCH('/v1/config/custom-fields/{id}', {
              params: { path: { id: field.id } },
              headers: ifMatch(field.version ?? 1),
              body: { label: v.label.trim(), required: v.required, options: v.dataType === 'select' ? options : undefined, active: v.active },
            }),
          )
        : data(await api.POST('/v1/config/custom-fields', { body: { objectType: v.objectType, key: v.key.trim(), label: v.label.trim(), dataType: v.dataType, required: v.required, options: v.dataType === 'select' ? options : [] } })),
    invalidate: [keys.fields, ['metadata']],
    success: field ? t('admin.fieldSaved') : t('admin.fieldAdded'),
    onDone: onClose,
  });
  const missing = (ok: boolean, label: string) => (tried && !ok ? t('field.required', { label: label.toLowerCase() }) : undefined);
  return (
    <FormDialog
      open
      title={field ? t('admin.editField', { label: field.label }) : t('admin.newField')}
      description={field ? undefined : t('admin.newFieldIntro')}
      submitLabel={field ? t('action.save') : t('admin.addField')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (v.label.trim() && (field || v.key.trim()) && (v.dataType !== 'select' || options.length)) m.mutate(undefined);
      }}
    >
      {!field && (
        <div className="form-row">
          <SelectField label={t('admin.objectType')} required options={OBJECT_TYPES.map((o) => ({ value: o, label: t(`objects.${o}`, { defaultValue: pretty(o) }) }))} value={v.objectType} onChange={(e) => setV({ ...v, objectType: e.target.value })} />
          <SelectField
            label={t('admin.dataType')}
            required
            options={(['text', 'number', 'date', 'boolean', 'select'] as const).map((d) => ({ value: d, label: t(`admin.dtype.${d}`) }))}
            value={v.dataType}
            onChange={(e) => setV({ ...v, dataType: e.target.value as CustomFieldDef['dataType'] })}
          />
        </div>
      )}
      <TextField label={t('admin.fieldLabel')} required maxLength={120} value={v.label} onChange={(e) => setV({ ...v, label: e.target.value, key: field || v.key ? v.key : '' })} error={missing(!!v.label.trim(), t('admin.fieldLabel')) ?? m.fieldErrors.label} />
      {!field && (
        <TextField
          label={t('admin.fieldKey')}
          hint={t('admin.fieldKeyHint')}
          required
          value={v.key}
          placeholder={v.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40)}
          onChange={(e) => setV({ ...v, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })}
          error={missing(!!v.key.trim(), t('admin.fieldKey')) ?? m.fieldErrors.key}
        />
      )}
      {v.dataType === 'select' && (
        <TextAreaField label={t('admin.fieldOptions')} hint={t('admin.fieldOptionsHint')} required value={v.options} onChange={(e) => setV({ ...v, options: e.target.value })} error={tried && !options.length ? t('admin.fieldOptionsNeeded') : m.fieldErrors.options} />
      )}
      <CheckboxField label={t('admin.fieldRequired')} checked={v.required} onChange={(e) => setV({ ...v, required: e.target.checked })} />
      {field && <CheckboxField label={t('admin.fieldActive')} checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />}
    </FormDialog>
  );
}

function RangeDialog({ range, onClose }: { range: NumberRange; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({ prefix: range.prefix, padding: String(range.padding), nextValue: '' });
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/config/number-ranges/{objectType}', {
          params: { path: { objectType: range.objectType } },
          body: { prefix: v.prefix.trim(), padding: Number(v.padding), nextValue: v.nextValue ? Number(v.nextValue) : undefined },
        }),
      ),
    invalidate: [keys.ranges],
    success: t('admin.rangeSaved'),
    onDone: onClose,
  });
  const sample = `${v.prefix}${String(v.nextValue || range.nextValue).padStart(Number(v.padding) || 1, '0')}`;
  return (
    <FormDialog open title={t('admin.editRange', { type: t(`objects.${range.objectType}`, { defaultValue: pretty(range.objectType) }) })} submitLabel={t('action.save')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => m.mutate(undefined)}>
      <div className="form-row">
        <TextField label={t('admin.prefix')} hint={t('admin.prefixHint')} required value={v.prefix} onChange={(e) => setV({ ...v, prefix: e.target.value.toUpperCase() })} error={m.fieldErrors.prefix} />
        <TextField label={t('admin.padding')} inputMode="numeric" required value={v.padding} onChange={(e) => setV({ ...v, padding: e.target.value })} error={m.fieldErrors.padding} />
      </div>
      <TextField label={t('admin.nextValue')} hint={t('admin.nextValueHint', { n: range.nextValue })} inputMode="numeric" value={v.nextValue} onChange={(e) => setV({ ...v, nextValue: e.target.value })} error={m.fieldErrors.nextValue} />
      <p className="field__hint" role="status">
        {t('admin.nextNumber')} <b className="num">{sample}</b>
      </p>
    </FormDialog>
  );
}

export function FieldsPage() {
  const { t } = useTranslation();
  const perms = usePermissions();
  const canChange = perms.can('CONFIG', 'CHANGE');
  const fields = useAllCustomFields();
  const ranges = useNumberRanges();
  const [fieldDialog, setFieldDialog] = useState<{ field?: CustomFieldDef } | null>(null);
  const [range, setRange] = useState<NumberRange | null>(null);
  return (
    <>
      <PageHeader title={t('admin.s.fields')} intro={t('admin.fieldsIntro')} />
      <Section
        title={t('admin.customFields')}
        actions={
          canChange && (
            <Button variant="primary" onClick={() => setFieldDialog({})}>
              {t('admin.newField')}
            </Button>
          )
        }
      >
        {fields.isError ? (
          <ErrorState error={fields.error} />
        ) : (
          <DataTable
            caption={t('admin.customFields')}
            loading={fields.isPending}
            rows={fields.data ?? []}
            rowKey={(x) => x.id}
            empty={<Empty title={t('admin.noFields')} body={t('admin.noFieldsBody')} />}
            columns={[
              {
                key: 'label',
                header: t('admin.fieldLabel'),
                width: '35%',
                sortValue: (x) => x.label,
                render: (x) => (
                  <>
                    <span style={{ fontWeight: 600, opacity: x.active ? 1 : 0.6 }}>{x.label}</span>
                    <span className="t__sub num">{x.key}</span>
                  </>
                ),
              },
              { key: 'obj', header: t('admin.objectType'), sortValue: (x) => x.objectType, render: (x) => t(`objects.${x.objectType}`, { defaultValue: pretty(x.objectType) }) },
              { key: 'type', header: t('admin.dataType'), render: (x) => t(`admin.dtype.${x.dataType}`) },
              { key: 'req', header: t('admin.fieldRequired'), render: (x) => (x.required ? t('field.yes') : '—') },
              { key: 'state', header: t('work.state'), render: (x) => (x.active ? t('admin.active') : t('admin.retired')) },
              {
                key: 'act',
                header: t('home.action'),
                hideHeader: true,
                align: 'end',
                render: (x) =>
                  canChange && (
                    <Button size="small" variant="quiet" onClick={() => setFieldDialog({ field: x })} aria-label={`${t('admin.edit')}: ${x.label}`}>
                      {t('admin.edit')}
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Section>
      <Section title={t('admin.numberRanges')}>
        <p className="muted" style={{ marginBottom: 12, maxWidth: '70ch' }}>
          {t('admin.rangesIntro')}
        </p>
        <DataTable
          caption={t('admin.numberRanges')}
          loading={ranges.isPending}
          rows={ranges.data ?? []}
          rowKey={(r) => r.objectType}
          columns={[
            { key: 'obj', header: t('admin.objectType'), sortValue: (r) => r.objectType, render: (r) => t(`objects.${r.objectType}`, { defaultValue: pretty(r.objectType) }) },
            { key: 'next', header: t('admin.nextNumber'), render: (r) => <span className="num">{`${r.prefix}${String(r.nextValue).padStart(r.padding, '0')}`}</span> },
            {
              key: 'act',
              header: t('home.action'),
              hideHeader: true,
              align: 'end',
              render: (r) =>
                canChange && (
                  <Button size="small" variant="quiet" onClick={() => setRange(r)} aria-label={`${t('admin.edit')}: ${r.objectType}`}>
                    {t('admin.edit')}
                  </Button>
                ),
            },
          ]}
        />
      </Section>
      {fieldDialog && <FieldDialog field={fieldDialog.field} onClose={() => setFieldDialog(null)} />}
      {range && <RangeDialog range={range} onClose={() => setRange(null)} />}
    </>
  );
}

// ---------------------------------------------------------------- tenant settings

const ZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function SettingsPage() {
  const { t } = useTranslation();
  const settings = useTenantSettings();
  const perms = usePermissions();
  const canChange = perms.can('TENANT', 'CHANGE');
  const [v, setV] = useState<{ timeZone: string; fiscalYearStartMonth: number } | null>(null);
  useEffect(() => {
    if (settings.data) setV({ timeZone: settings.data.timeZone, fiscalYearStartMonth: settings.data.fiscalYearStartMonth });
  }, [settings.data]);
  const save = useApiMutation({
    fn: async () => data<TenantSettings>(await api.PATCH('/v1/tenant/settings', { body: v! })),
    invalidate: [keys.settings],
    success: t('admin.settingsSaved'),
  });
  if (settings.isPending || !v) return <Loading />;
  if (settings.isError) return <ErrorState error={settings.error} />;
  const s = settings.data;
  const zones = ZONES.includes(v.timeZone) ? ZONES : [v.timeZone, ...ZONES];
  return (
    <>
      <PageHeader title={t('admin.s.settings')} intro={t('admin.settingsIntro')} />
      <div className="panel" style={{ marginBottom: 32 }}>
        <Facts
          items={[
            [t('admin.workspace'), s.name],
            [t('admin.workspaceCode'), <span key="c" className="num">{s.code}</span>],
            [t('admin.residency'), t('admin.residencyValue', { region: (s.dataResidency ?? s.region).toUpperCase() })],
            [t('admin.currentPeriods'), <span key="p" className="num">{`${s.calendar.quarter} · ${s.calendar.year}`}</span>],
          ]}
        />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
        style={{ display: 'grid', gap: 16, maxWidth: 520 }}
      >
        {save.formError && (
          <p className="form-error" role="alert">
            {save.formError}
          </p>
        )}
        <SelectField label={t('admin.timeZone')} hint={t('admin.timeZoneHint')} disabled={!canChange} options={zones.map((z) => ({ value: z, label: z }))} value={v.timeZone} onChange={(e) => setV({ ...v, timeZone: e.target.value })} />
        <SelectField
          label={t('admin.fiscalStart')}
          hint={t('admin.fiscalStartHint')}
          disabled={!canChange}
          options={MONTHS.map((m, i) => ({ value: String(i + 1), label: t(`months.${i}`, { defaultValue: m }) }))}
          value={String(v.fiscalYearStartMonth)}
          onChange={(e) => setV({ ...v, fiscalYearStartMonth: Number(e.target.value) })}
        />
        {canChange && (
          <div>
            <Button type="submit" variant="primary" busy={save.isPending}>
              {t('action.save')}
            </Button>
          </div>
        )}
      </form>
    </>
  );
}

// ---------------------------------------------------------------- workflows

/** Workflow definitions viewer (UAD-04): read-only, because workflows are defined in code and versioned. */
export function WorkflowsPage() {
  const { t } = useTranslation();
  const defs = useWorkflowDefinitions();
  const roles = useRoles(usePermissions().can('IAM_ROLE', 'DISPLAY'));
  const roleName = (code: string) => roles.data?.find((r) => r.code === code)?.name ?? pretty(code);
  if (defs.isPending) return <Loading />;
  if (defs.isError) return <ErrorState error={defs.error} onRetry={() => void defs.refetch()} />;
  return (
    <>
      <PageHeader title={t('admin.s.workflows')} intro={t('admin.workflowsIntro')} />
      {defs.data.map((d) => (
        <Section key={d.objectType} title={`${t(`objects.${d.objectType}`, { defaultValue: pretty(d.objectType) })} · v${d.version}`}>
          <ol className="flow" aria-label={t('admin.statesOf', { name: pretty(d.objectType) })}>
            {Object.entries(d.states).map(([state, def]) => (
              <li key={state} className={`flow__state${state === d.initial ? ' flow__state--start' : ''}${def.final ? ' flow__state--end' : ''}`}>
                <b>{pretty(state)}</b>
                {state === d.initial && <span className="field__hint">{t('admin.flowStart')}</span>}
                {def.final && <span className="field__hint">{t('admin.flowEnd')}</span>}
                {def.approval && (
                  <span className="field__hint">
                    {t('admin.flowApproval', { role: roleName(def.approval.approverRole), hours: def.approval.slaHours })}
                  </span>
                )}
              </li>
            ))}
          </ol>
          <table className="t" style={{ marginTop: 16 }}>
            <caption className="visually-hidden">{t('admin.transitions')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('admin.from')}</th>
                <th scope="col">{t('admin.action')}</th>
                <th scope="col">{t('admin.to')}</th>
              </tr>
            </thead>
            <tbody>
              {d.transitions.map((tr) => (
                <tr key={`${tr.from}-${tr.action}`}>
                  <td>{pretty(tr.from)}</td>
                  <td className="num">{tr.action}</td>
                  <td>{pretty(tr.to)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ))}
    </>
  );
}
