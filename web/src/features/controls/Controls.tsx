import { useMemo, useState } from 'react';
import { AiAssist } from '../ai/Suggestions';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useOrgTree } from '../../api/admin-queries';
import { ck, currentQuarter, PERIOD_RE, useControl, useControlLinks, useControls, useFrameworks, useMatrix, useRequirements, useTests, type ControlFilter } from '../../api/control-queries';
import type { Control } from '../../api/models';
import { useMe } from '../../api/queries';
import { fetchRisks, rk } from '../../api/risk-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { Can, usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';
import { RecordHistory } from '../admin/RecordHistory';
import { orgOptions } from '../admin/People';
import { EvidencePanel } from '../evidence/EvidencePanel';
import { RequestEvidence } from '../compliance/Compliance';

/** Effectiveness as a word with a mark, never colour alone. */
export function Eff({ value }: { value: string | null | undefined }) {
  const { t } = useTranslation();
  const v = value ?? 'not_tested';
  return <span className={`eff eff--${v}`}>{t(`ctl.eff.${v}`, { defaultValue: v })}</span>;
}

export function ControlsLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/controls', label: t('ctl.nav.library'), end: true },
    { to: '/controls/matrix', label: t('ctl.nav.matrix'), show: p.can('RISK', 'DISPLAY') },
    { to: '/controls/tests', label: t('ctl.nav.tests'), show: p.can('CONTROL_TEST', 'DISPLAY') || p.can('CONTROL_TEST', 'EXECUTE') },
  ].filter((i) => i.show !== false);
  return (
    <div className="area">
      <SubNav label={t('ctl.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

const TYPES = ['preventive', 'detective', 'corrective'] as const;
const NATURES = ['manual', 'automated', 'it_dependent_manual'] as const;
const FREQS = ['event', 'multiple_daily', 'daily', 'weekly', 'monthly', 'quarterly', 'annual'] as const;

/** Create or edit a control. Owners can't be changed to someone inactive; the API checks that too. */
export function ControlDialog({ existing, onClose }: { existing?: Control; onClose: (id?: string) => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const units = useOrgTree();
  const names = usePeopleNames([existing?.ownerId]);
  const [v, setV] = useState({
    title: existing?.title ?? '',
    description: existing?.description ?? '',
    type: existing?.type ?? 'preventive',
    nature: existing?.nature ?? 'manual',
    frequency: existing?.frequency ?? 'monthly',
    keyControl: existing?.keyControl ?? false,
    orgUnitId: existing?.orgUnitId ?? me.data?.user.orgUnitId ?? '',
  });
  const [owner, setOwner] = useState<Person | null>(existing ? { id: existing.ownerId, name: names(existing.ownerId), email: '', status: 'active' } : null);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const m = useApiMutation({
    fn: async () =>
      existing
        ? data<Control>(
            await api.PATCH('/v1/controls/{id}', {
              params: { path: { id: existing.id } },
              headers: ifMatch(existing.version),
              body: { title: v.title.trim(), description: v.description, type: v.type, nature: v.nature, frequency: v.frequency, keyControl: v.keyControl, ownerId: owner!.id } as never,
            }),
          )
        : data<Control>(await api.POST('/v1/controls', { body: { ...v, title: v.title.trim(), description: v.description || undefined, ownerId: owner!.id, ext: {} } as never })),
    invalidate: [ck.controls],
    success: existing ? t('ctl.saved') : t('ctl.created'),
    onDone: (c) => onClose(c.id),
  });
  const ok = v.title.trim().length >= 3 && owner && v.orgUnitId;
  return (
    <FormDialog open title={existing ? t('ctl.editTitle', { no: existing.controlNo }) : t('ctl.new')} description={existing ? undefined : t('ctl.newIntro')} submitLabel={existing ? t('risk.saveChanges') : t('ctl.create')} busy={m.isPending} error={m.formError} onClose={() => onClose()} onSubmit={() => ok && m.mutate(undefined)}>
      <TextField label={t('ctl.title')} required maxLength={300} value={v.title} onChange={set('title')} hint={t('ctl.titleHint')} error={m.fieldErrors.title} />
      <TextAreaField label={t('risk.description')} rows={3} maxLength={8000} value={v.description} onChange={set('description')} />
      <div className="form-row">
        <SelectField label={t('ctl.type')} required options={TYPES.map((x) => ({ value: x, label: t(`ctl.types.${x}`) }))} value={v.type} onChange={set('type')} />
        <SelectField label={t('ctl.nature')} required options={NATURES.map((x) => ({ value: x, label: t(`ctl.natures.${x}`) }))} value={v.nature} onChange={set('nature')} />
      </div>
      <div className="form-row">
        <SelectField label={t('ctl.frequency')} required hint={t('ctl.frequencyHint')} options={FREQS.map((x) => ({ value: x, label: t(`ctl.freqs.${x}`) }))} value={v.frequency} onChange={set('frequency')} />
        {!existing && <SelectField label={t('admin.user.orgUnitId')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={set('orgUnitId')} />}
      </div>
      <PersonPicker label={t('risk.owner')} required value={owner} onChange={setOwner} hint={t('ctl.ownerHint')} />
      <CheckboxField label={t('ctl.keyLong')} checked={v.keyControl} onChange={(e) => setV({ ...v, keyControl: e.target.checked })} />
    </FormDialog>
  );
}

/** The control library (UCT-01): search, unit, key controls, status; each control with how it is operating. */
export function LibraryPage() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(['q', 'orgUnitId', 'key', 'status', 'ownerId'].map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v)) as ControlFilter;
  const filter: ControlFilter = { status: 'active', ...f };
  const set = (next: ControlFilter) => setParams(Object.fromEntries(Object.entries(next).filter(([, x]) => x)) as Record<string, string>, { replace: true });
  const list = useControls(filter);
  const units = useOrgTree();
  const unitMap = byId(units.data);
  const names = usePeopleNames(list.data?.map((c) => c.ownerId) ?? []);
  const [creating, setCreating] = useState(false);
  const rows = list.data ?? [];
  const failing = rows.filter((c) => c.operating === 'ineffective').length;
  const untested = rows.filter((c) => c.keyControl && c.operating === 'not_tested').length;

  return (
    <>
      <PageHeader
        title={t('ctl.library')}
        intro={list.data ? t('ctl.libraryIntro', { count: rows.length, failing, untested }) : t('ctl.libraryLead')}
        actions={
          <>
          <Can object="IMPORT" activity="RUN">
            <Link to="/import" className="btn">
              {t('imp.fromSpreadsheet')}
            </Link>
          </Can>
          <Can object="CONTROL" activity="CREATE">
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('ctl.new')}
            </Button>
          </Can>
          </>
        }
      />
      <div className="pills" role="group" aria-label={t('risk.views')}>
        {[
          { id: 'all', label: t('ctl.viewAll'), q: { status: 'active' } as ControlFilter },
          { id: 'mine', label: t('risk.viewMine'), q: { status: 'active', ownerId: me.data?.user.id } as ControlFilter },
          { id: 'key', label: t('ctl.viewKey'), q: { status: 'active', key: 'true' } as ControlFilter },
        ].map((p) => (
          <button key={p.id} type="button" className="pill" aria-pressed={JSON.stringify(p.q) === JSON.stringify(Object.fromEntries(Object.entries(filter).filter(([k]) => k !== 'q' && k !== 'orgUnitId')))} onClick={() => set({ ...p.q, q: filter.q, orgUnitId: filter.orgUnitId })}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="panel filters">
        <div className="filters__row">
          <TextField filter label={t('risk.search')} type="search" defaultValue={filter.q} placeholder={t('ctl.searchHint')} onChange={(e) => set({ ...filter, q: e.target.value || undefined })} />
          <SelectField filter label={t('admin.user.orgUnitId')} placeholder={t('risk.any')} options={orgOptions(units.data)} value={filter.orgUnitId ?? ''} onChange={(e) => set({ ...filter, orgUnitId: e.target.value || undefined })} />
          <SelectField filter label={t('work.state')} options={['active', 'draft', 'retired'].map((s) => ({ value: s, label: t(`ctl.status.${s}`) }))} value={filter.status ?? 'active'} onChange={(e) => set({ ...filter, status: e.target.value as ControlFilter['status'] })} />
        </div>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.isPending && rows.length === 0 ? (
          <Empty title={t('ctl.noneMatch')} body={t('risk.noneMatchBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t" aria-busy={list.isPending || undefined}>
              <caption className="visually-hidden">{t('ctl.library')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '42%' }}>{t('ctl.control')}</th>
                  <th scope="col">{t('risk.owner')}</th>
                  <th scope="col">{t('ctl.frequency')}</th>
                  <th scope="col">{t('ctl.operating')}</th>
                </tr>
              </thead>
              <tbody>
                {list.isPending
                  ? [0, 1, 2, 3].map((i) => (
                      <tr key={i}>
                        {[0, 1, 2, 3].map((c) => (
                          <td key={c}>
                            <span className="skeleton" style={{ height: 14, width: '60%' }} />
                          </td>
                        ))}
                      </tr>
                    ))
                  : rows.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <Link to={`/controls/${c.id}`} style={{ fontWeight: 600 }}>
                            {c.title}
                          </Link>
                          {c.keyControl && <span className="tag">{t('risk.keyControl')}</span>}
                          <span className="t__sub">
                            <span className="num">{c.controlNo}</span> · {t(`ctl.types.${c.type}`)}, {t(`ctl.natures.${c.nature}`)} · {unitMap.get(c.orgUnitId)?.name ?? ''}
                          </span>
                        </td>
                        <td>{c.ownerId === me.data?.user.id ? t('risk.you') : names(c.ownerId)}</td>
                        <td>{t(`ctl.freqs.${c.frequency}`)}</td>
                        <td>
                          <Eff value={c.operating} />
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && (
        <ControlDialog
          onClose={(id) => {
            setCreating(false);
            if (id) nav(`/controls/${id}`);
          }}
        />
      )}
    </>
  );
}

function Attest({ c, onClose }: { c: Control; onClose: () => void }) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState(currentQuarter());
  const [result, setResult] = useState<'operating' | 'not_operating'>('operating');
  const [comment, setComment] = useState('');
  const m = useApiMutation({
    fn: async () => data<{ issue: { id: string } | null }>(await api.POST('/v1/controls/{id}/attestations', { params: { path: { id: c.id } }, body: { period, result, comment: comment.trim() || undefined } })),
    invalidate: [ck.controls, ck.links(c.id), rk.risks],
    success: (r) => (r.issue ? t('ctl.attestedIssue') : t('ctl.attested')),
    onDone: onClose,
  });
  const bad = !PERIOD_RE.test(period);
  return (
    <FormDialog open title={t('ctl.attestTitle', { no: c.controlNo })} description={t('ctl.attestIntro')} submitLabel={t('ctl.attest')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => !bad && (result === 'operating' || comment.trim()) && m.mutate(undefined)}>
      <TextField label={t('ctl.period')} required value={period} onChange={(e) => setPeriod(e.target.value.toUpperCase().replace('-M', '-M').replace(/^(\d{4})-(q|h|fy)/i, (_, y: string, p: string) => `${y}-${p.toUpperCase()}`))} hint={t('ctl.periodHint')} error={bad ? t('ctl.periodBad') : m.fieldErrors.period} />
      <fieldset className="checks">
        <legend>{t('ctl.didItOperate')}</legend>
        {(['operating', 'not_operating'] as const).map((r) => (
          <label key={r} className="check">
            <input type="radio" name="att" checked={result === r} onChange={() => setResult(r)} />
            <span>{t(`ctl.att.${r}`)}</span>
          </label>
        ))}
      </fieldset>
      <TextAreaField label={t('risk.comment')} required={result === 'not_operating'} rows={3} maxLength={4000} hint={result === 'not_operating' ? t('ctl.notOperatingHint') : undefined} value={comment} onChange={(e) => setComment(e.target.value)} />
    </FormDialog>
  );
}

const DESIGN = ['effective', 'partially_effective', 'ineffective', 'not_rated'] as const;

function MapRisk({ controlId, onClose }: { controlId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [riskId, setRiskId] = useState('');
  const [design, setDesign] = useState<string>('not_rated');
  const [rationale, setRationale] = useState('');
  const found = useQuery({ queryKey: ['risks', 'pick', q], enabled: q.trim().length >= 2, queryFn: () => fetchRisks({ q: q.trim(), status: 'active', sort: 'riskNo', order: 'asc' }, undefined, 20) });
  const m = useApiMutation({
    fn: async () => data(await api.PUT('/v1/risks/{riskId}/controls/{controlId}', { params: { path: { riskId, controlId } }, body: { designRating: design as 'effective', rationale: rationale.trim() || undefined } })),
    invalidate: [ck.links(controlId), ck.matrix, rk.risks],
    success: t('ctl.riskLinked'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('ctl.linkRisk')} description={t('ctl.linkRiskIntro')} submitLabel={t('ctl.link')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => riskId && m.mutate(undefined)}>
      <TextField label={t('ctl.findRisk')} type="search" value={q} onChange={(e) => setQ(e.target.value)} hint={t('risk.searchHint')} />
      <SelectField
        label={t('risk.risk')}
        required
        placeholder={q.trim().length < 2 ? t('ctl.typeToFind') : found.data?.items.length ? t('field.choose') : t('ctl.noRiskFound')}
        options={(found.data?.items ?? []).map((r) => ({ value: r.id, label: `${r.riskNo} ${r.title}` }))}
        value={riskId}
        onChange={(e) => setRiskId(e.target.value)}
      />
      <SelectField label={t('ctl.design')} hint={t('ctl.designHint')} options={DESIGN.map((d) => ({ value: d, label: t(`ctl.eff.${d}`) }))} value={design} onChange={(e) => setDesign(e.target.value)} />
      <TextAreaField label={t('risk.rationale')} rows={2} maxLength={4000} value={rationale} onChange={(e) => setRationale(e.target.value)} />
    </FormDialog>
  );
}

function MapRequirement({ controlId, onClose }: { controlId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const fw = useFrameworks();
  const [frameworkId, setFw] = useState('');
  const reqs = useRequirements(frameworkId || undefined);
  const [requirementId, setReq] = useState('');
  const [coverage, setCoverage] = useState<'full' | 'partial'>('full');
  const [rationale, setRationale] = useState('');
  const parents = useMemo(() => new Set((reqs.data ?? []).map((r) => r.parentId).filter(Boolean)), [reqs.data]);
  const m = useApiMutation({
    fn: async () => data(await api.PUT('/v1/controls/{controlId}/requirements/{requirementId}', { params: { path: { controlId, requirementId } }, body: { coverage, rationale: rationale.trim() || undefined } })),
    invalidate: [ck.links(controlId), ck.coverage],
    success: t('ctl.reqLinked'),
    onDone: onClose,
  });
  return (
    <FormDialog open title={t('ctl.linkReq')} description={t('ctl.linkReqIntro')} submitLabel={t('ctl.link')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => requirementId && m.mutate(undefined)}>
      <SelectField label={t('cmp.framework')} required placeholder={t('field.choose')} options={(fw.data ?? []).filter((f) => f.status !== 'superseded').map((f) => ({ value: f.id, label: `${f.code}: ${f.name}` }))} value={frameworkId} onChange={(e) => { setFw(e.target.value); setReq(''); }} />
      <SelectField
        label={t('cmp.requirement')}
        required
        disabled={!frameworkId}
        placeholder={t('field.choose')}
        options={(reqs.data ?? []).filter((r) => !parents.has(r.id)).map((r) => ({ value: r.id, label: `${r.ref} ${r.title}` }))}
        value={requirementId}
        onChange={(e) => setReq(e.target.value)}
      />
      <SelectField label={t('ctl.coverage')} options={[{ value: 'full', label: t('ctl.cov.full') }, { value: 'partial', label: t('ctl.cov.partial') }]} value={coverage} onChange={(e) => setCoverage(e.target.value as 'full')} />
      <TextAreaField label={t('risk.rationale')} rows={2} maxLength={4000} hint={t('ctl.reqRationaleHint')} value={rationale} onChange={(e) => setRationale(e.target.value)} />
    </FormDialog>
  );
}

export function PlanTest({ control, onClose }: { control: Control; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [period, setPeriod] = useState(currentQuarter());
  const [tester, setTester] = useState<Person | null>(null);
  const [due, setDue] = useState('');
  const [method, setMethod] = useState('inspection');
  const m = useApiMutation({
    fn: async () => data<{ id: string }>(await api.POST('/v1/control-tests', { body: { controlId: control.id, period, testerId: tester!.id, dueDate: due, method: method as 'inspection' } })),
    invalidate: [ck.tests],
    success: t('ctl.testPlanned'),
    onDone: (r) => nav(`/controls/tests/${r.id}`),
  });
  const own = tester?.id === control.ownerId;
  return (
    <FormDialog open title={t('ctl.planTest')} description={t('ctl.planTestIntro')} submitLabel={t('ctl.planTest')} busy={m.isPending} error={m.formError} onClose={onClose} onSubmit={() => PERIOD_RE.test(period) && tester && !own && due && m.mutate(undefined)}>
      <TextField label={t('ctl.period')} required value={period} onChange={(e) => setPeriod(e.target.value)} hint={t('ctl.periodHint')} error={PERIOD_RE.test(period) ? undefined : t('ctl.periodBad')} />
      <PersonPicker label={t('ctl.tester')} required value={tester} onChange={setTester} error={own ? t('ctl.ownerCantTest') : undefined} hint={t('ctl.testerHint')} />
      <TextField label={t('risk.dueDate')} type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
      <SelectField label={t('ctl.method')} options={['inspection', 'reperformance', 'observation', 'inquiry'].map((x) => ({ value: x, label: t(`ctl.methods.${x}`) }))} value={method} onChange={(e) => setMethod(e.target.value)} />
    </FormDialog>
  );
}

/** AI suggestions of framework requirements a control meets (AIA-02), choosing among the framework's real ones. */
function RequirementsAi({ controlId, orgUnitId }: { controlId: string; orgUnitId: string }) {
  const { t } = useTranslation();
  const fws = useFrameworks();
  const [fw, setFw] = useState('');
  const frameworkId = fw || fws.data?.[0]?.id || '';
  return (
    <AiAssist
      targetId={controlId}
      orgUnitId={orgUnitId}
      title={t('ai.reqPanel')}
      invalidate={[ck.links(controlId), ck.control(controlId)]}
      extra={
        <SelectField label={t('ai.framework')} hideLabel value={frameworkId} onChange={(e) => setFw(e.target.value)} options={(fws.data ?? []).map((f) => ({ value: f.id, label: f.name }))} />
      }
      asks={
        frameworkId
          ? [{ task: 'control_requirements', label: t('ai.askRequirements'), run: async () => data(await api.POST('/v1/ai/suggest/control-requirements', { body: { controlId, frameworkId } as never })) }]
          : []
      }
    />
  );
}

export function ControlPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const me = useMe();
  const perms = usePermissions();
  const c = useControl(id);
  const links = useControlLinks(id);
  const tests = useTests({ controlId: id });
  const units = useOrgTree();
  const names = usePeopleNames([c.data?.ownerId, ...(links.data?.attestations.map((a) => a.attestedBy) ?? []), ...(tests.data?.map((x) => x.testerId) ?? [])]);
  const [dialog, setDialog] = useState<'edit' | 'attest' | 'risk' | 'req' | 'test' | 'request' | null>(null);
  const unmapRisk = useApiMutation({
    fn: async (riskId: string) => data(await api.DELETE('/v1/risks/{riskId}/controls/{controlId}', { params: { path: { riskId, controlId: id } } })),
    invalidate: [ck.links(id), ck.matrix, rk.risks],
    success: t('ctl.unlinked'),
  });
  const unmapReq = useApiMutation({
    fn: async (requirementId: string) => data(await api.DELETE('/v1/controls/{controlId}/requirements/{requirementId}', { params: { path: { controlId: id, requirementId } } })),
    invalidate: [ck.links(id), ck.coverage],
    success: t('ctl.unlinked'),
  });

  if (c.isPending) return <Loading />;
  if (c.isError) return <ErrorState error={c.error} onRetry={() => void c.refetch()} />;
  const x = c.data;
  const mine = x.ownerId === me.data?.user.id;
  const canChange = perms.canAt('CONTROL', 'CHANGE', x.orgUnitId);
  const canAttest = x.status === 'active' && (mine ? perms.can('CONTROL', 'ATTEST') : perms.canAt('CONTROL', 'ATTEST', x.orgUnitId));
  const l = links.data;

  return (
    <>
      <PageHeader
        back={<Link to="/controls">{t('ctl.library')}</Link>}
        title={x.title}
        intro={
          <>
            <span className="num">{x.controlNo}</span> · {byId(units.data).get(x.orgUnitId)?.name ?? ''} · {t('risk.ownedBy', { name: mine ? t('risk.you').toLowerCase() : names(x.ownerId) })}
            {x.keyControl && <span className="tag">{t('risk.keyControl')}</span>}
            {x.status !== 'active' && ` · ${t(`ctl.status.${x.status}`)}`}
          </>
        }
        actions={
          <>
            {canChange && x.status !== 'retired' && <Button onClick={() => setDialog('edit')}>{t('risk.edit')}</Button>}
            {canAttest && (
              <Button variant="primary" onClick={() => setDialog('attest')}>
                {t('ctl.attest')}
              </Button>
            )}
          </>
        }
      />
      {x.operating === 'ineffective' && <Banner tone="critical">{t('ctl.failingBanner')}</Banner>}

      <section className="panel ctl-facts" aria-label={t('ctl.summary')}>
        <Facts
          items={[
            [t('ctl.operating'), <Eff key="e" value={x.operating} />],
            [t('ctl.type'), `${t(`ctl.types.${x.type}`)}, ${t(`ctl.natures.${x.nature}`)}`],
            [t('ctl.frequency'), t(`ctl.freqs.${x.frequency}`)],
            [t('ctl.lastAttestation'), l?.attestations[0] ? `${t(`ctl.att.${l.attestations[0].result}`)}, ${l.attestations[0].period}` : t('ctl.never')],
          ]}
        />
        {x.description && <p className="prose" style={{ marginTop: 12 }}>{x.description}</p>}
      </section>

      <Tabs
        label={t('ctl.sections')}
        tabs={[
          {
            id: 'risks',
            label: t('ctl.tab.risks', { count: l?.risks.length ?? 0 }),
            content: (
              <div className="stack" style={{ gap: 12 }}>
                {canChange && (
                  <div>
                    <Button size="small" onClick={() => setDialog('risk')}>
                      {t('ctl.linkRisk')}
                    </Button>
                  </div>
                )}
                {!l ? (
                  <Loading lines={2} />
                ) : l.risks.length === 0 ? (
                  <Empty title={t('ctl.noRisks')} body={t('ctl.noRisksBody')} />
                ) : (
                  <ul className="plain rows">
                    {l.risks.map((r) => (
                      <li key={r.riskId}>
                        <span>
                          <Link to={`/risks/${r.riskId}`}>
                            <span className="num muted">{r.riskNo}</span> {r.title}
                          </Link>
                          {r.rationale && <span className="t__sub">{r.rationale}</span>}
                        </span>
                        <span>
                          {t('ctl.designIs')} <Eff value={r.designRating} />
                        </span>
                        {canChange && (
                          <Button size="small" variant="quiet" aria-label={t('ctl.unlinkRisk', { no: r.riskNo })} onClick={() => unmapRisk.mutate(r.riskId)}>
                            {t('ctl.unlink')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ),
          },
          {
            id: 'requirements',
            label: t('ctl.tab.requirements', { count: l?.requirements.length ?? 0 }),
            content: (
              <div className="stack" style={{ gap: 12 }}>
                <RequirementsAi controlId={x.id} orgUnitId={x.orgUnitId} />
                <Can object="COMPLIANCE" activity="CHANGE" orgUnitId={x.orgUnitId}>
                  <div>
                    <Button size="small" onClick={() => setDialog('req')}>
                      {t('ctl.linkReq')}
                    </Button>
                  </div>
                </Can>
                {!l ? (
                  <Loading lines={2} />
                ) : l.requirements.length === 0 ? (
                  <Empty title={t('ctl.noReqs')} body={t('ctl.noReqsBody')} />
                ) : (
                  <ul className="plain rows">
                    {l.requirements.map((r) => (
                      <li key={r.requirementId}>
                        <span>
                          <Link to={`/compliance/frameworks/${r.frameworkId}`}>
                            <span className="num muted">
                              {r.frameworkCode} {r.ref}
                            </span>{' '}
                            {r.title}
                          </Link>
                          {r.rationale && <span className="t__sub">{r.rationale}</span>}
                        </span>
                        <span className="muted">{t(`ctl.cov.${r.coverage}`)}</span>
                        {perms.canAt('COMPLIANCE', 'CHANGE', x.orgUnitId) && (
                          <Button size="small" variant="quiet" aria-label={t('ctl.unlinkReq', { ref: r.ref })} onClick={() => unmapReq.mutate(r.requirementId)}>
                            {t('ctl.unlink')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ),
          },
          {
            id: 'tests',
            label: t('ctl.tab.tests', { count: tests.data?.length ?? 0 }),
            content: (
              <div className="stack" style={{ gap: 12 }}>
                {x.status === 'active' && (
                  <Can object="CONTROL_TEST" activity="PLAN" orgUnitId={x.orgUnitId}>
                    <div>
                      <Button size="small" onClick={() => setDialog('test')}>
                        {t('ctl.planTest')}
                      </Button>
                    </div>
                  </Can>
                )}
                {tests.isError ? (
                  <ErrorState error={tests.error} />
                ) : (tests.data ?? []).length === 0 ? (
                  <Empty title={t('ctl.noTests')} body={t('ctl.noTestsBody')} />
                ) : (
                  <ul className="plain rows">
                    {tests.data!.map((tt) => (
                      <li key={tt.id}>
                        <span>
                          <Link to={`/controls/tests/${tt.id}`}>
                            <span className="num muted">{tt.testNo}</span> {tt.period}
                          </Link>
                          <span className="t__sub">
                            {t('ctl.testedBy', { name: names(tt.testerId) })} · {t(`ctl.testStatus.${tt.status}`)}
                          </span>
                        </span>
                        {tt.status === 'signed_off' ? <Eff value={tt.result} /> : <span className="muted">{tt.dueDate ? t('risk.dueOn', { date: f.shortDate(tt.dueDate) }) : ''}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {l && l.attestations.length > 0 && (
                  <Section title={t('ctl.attestations')}>
                    <ul className="plain rows">
                      {l.attestations.map((a) => (
                        <li key={a.id}>
                          <span>
                            <b className="num">{a.period}</b> {t(`ctl.att.${a.result}`)}
                            {a.comment && <span className="t__sub">{a.comment}</span>}
                          </span>
                          <span className="muted">
                            {names(a.attestedBy)}, {f.date(a.attestedAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Section>
                )}
              </div>
            ),
          },
          {
            id: 'evidence',
            label: t('ctl.tab.evidence'),
            content: (
              <div className="stack" style={{ gap: 12 }}>
                <EvidencePanel objectType="CONTROL" objectId={x.id} canUpload={mine || perms.canAt('EVIDENCE', 'UPLOAD', x.orgUnitId)} />
                <Can object="EVIDENCE" activity="REQUEST" orgUnitId={x.orgUnitId}>
                  <div>
                    <Button size="small" variant="quiet" onClick={() => setDialog('request')}>
                      {t('evidence.requestFromOwner')}
                    </Button>
                  </div>
                </Can>
              </div>
            ),
          },
          ...(perms.can('AUDIT_LOG', 'DISPLAY') ? [{ id: 'history', label: t('risk.tab.history'), content: <RecordHistory objectType="CONTROL" id={x.id} /> }] : []),
        ]}
      />

      {dialog === 'edit' && <ControlDialog existing={x} onClose={() => setDialog(null)} />}
      {dialog === 'attest' && <Attest c={x} onClose={() => setDialog(null)} />}
      {dialog === 'risk' && <MapRisk controlId={x.id} onClose={() => setDialog(null)} />}
      {dialog === 'req' && <MapRequirement controlId={x.id} onClose={() => setDialog(null)} />}
      {dialog === 'test' && <PlanTest control={x} onClose={() => setDialog(null)} />}
      {dialog === 'request' && <RequestEvidence objectType="CONTROL" objectId={x.id} defaultAssignee={x.ownerId} onClose={() => setDialog(null)} />}
    </>
  );
}

/**
 * The risk and control matrix (UCT-01): risks down the side, their controls across, each cell showing design
 * and operation. A list on narrow screens; the same rows are always available as a table for screen readers.
 */
export function MatrixPage() {
  const { t } = useTranslation();
  const units = useOrgTree();
  const [orgUnitId, setOrg] = useState('');
  const m = useMatrix(orgUnitId || undefined);
  const grouped = useMemo(() => {
    const byRisk = new Map<string, { riskId: string; riskNo: string; riskTitle: string; controls: typeof m.data }>();
    for (const r of m.data ?? []) {
      const g = byRisk.get(r.riskId) ?? { riskId: r.riskId, riskNo: r.riskNo, riskTitle: r.riskTitle, controls: [] };
      g.controls!.push(r);
      byRisk.set(r.riskId, g);
    }
    return [...byRisk.values()];
  }, [m.data]);
  const failing = (m.data ?? []).filter((r) => r.operating === 'ineffective' || r.designRating === 'ineffective').length;

  return (
    <>
      <PageHeader title={t('ctl.matrix')} intro={m.data ? t('ctl.matrixIntro', { risks: grouped.length, links: m.data.length, failing }) : t('ctl.matrixLead')} />
      <div className="panel filters">
        <div className="filters__row">
          <SelectField filter label={t('admin.user.orgUnitId')} placeholder={t('risk.any')} options={orgOptions(units.data)} value={orgUnitId} onChange={(e) => setOrg(e.target.value)} />
        </div>
        {m.isPending ? (
          <Loading />
        ) : m.isError ? (
          <ErrorState error={m.error} onRetry={() => void m.refetch()} />
        ) : grouped.length === 0 ? (
          <Empty title={t('ctl.noMatrix')} body={t('ctl.noMatrixBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t matrix">
              <caption className="visually-hidden">{t('ctl.matrix')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '34%' }}>{t('risk.risk')}</th>
                  <th scope="col">{t('ctl.control')}</th>
                  <th scope="col">{t('ctl.design')}</th>
                  <th scope="col">{t('ctl.operating')}</th>
                </tr>
              </thead>
              <tbody>
                {grouped.map((g) =>
                  g.controls!.map((r, i) => (
                    <tr key={`${r.riskId}-${r.controlId}`} className={i === 0 ? 'matrix__first' : undefined}>
                      {i === 0 && (
                        <th scope="rowgroup" rowSpan={g.controls!.length} className="matrix__risk">
                          <Link to={`/risks/${g.riskId}`}>
                            <span className="num muted">{g.riskNo}</span> {g.riskTitle}
                          </Link>
                        </th>
                      )}
                      <td>
                        <Link to={`/controls/${r.controlId}`}>
                          <span className="num muted">{r.controlNo}</span> {r.controlTitle}
                        </Link>
                        {r.keyControl && <span className="tag">{t('risk.keyControl')}</span>}
                      </td>
                      <td>
                        <Eff value={r.designRating} />
                      </td>
                      <td>
                        <Eff value={r.operating} />
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
