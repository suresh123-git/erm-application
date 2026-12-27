import { useState } from 'react';
import { Link, Navigate, Outlet, useNavigate, useParams } from 'react-router';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useOrgTree } from '../../api/admin-queries';
import type { Bia, ExerciseKind, ImpactPoint, Plan, PlanContent, PlanKind, ProcessDetail } from '../../api/models';
import { useMe } from '../../api/queries';
import {
  useAssets,
  useBcmMetrics,
  useBia,
  useBias,
  useExercise,
  useExercises,
  usePlan,
  usePlans,
  useProcess,
  useProcesses,
  useResilience,
  useVendor,
  useVendors,
  vk,
} from '../../api/resilience-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, Section, SubNav } from '../../ui/Page';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { orgOptions } from '../admin/People';
import { TierChip } from '../vendors/Vendors';

const DIMS = ['financial', 'regulatory', 'customer', 'reputation'] as const;
const KINDS: PlanKind[] = ['bcp', 'drp', 'crisis', 'pandemic'];
const EX_KINDS: ExerciseKind[] = ['tabletop', 'walkthrough', 'simulation', 'dr_failover', 'full_interruption'];
const today = () => new Date().toISOString().slice(0, 10);

export function ContinuityLayout() {
  const { t } = useTranslation();
  return (
    <div className="area">
      <SubNav
        label={t('bc.nav.label')}
        items={[
          { to: '/continuity', label: t('bc.nav.overview'), end: true },
          { to: '/continuity/processes', label: t('bc.nav.processes') },
          { to: '/continuity/plans', label: t('bc.nav.plans') },
          { to: '/continuity/exercises', label: t('bc.nav.exercises') },
        ]}
      />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

/** Hours as people say them: "30 min", "8 h", "3 days". */
export function useHours() {
  const { t } = useTranslation();
  return (h: number | null | undefined) =>
    h === null || h === undefined ? '—' : h < 1 ? t('bc.minutes', { count: Math.round(h * 60) }) : h < 48 || h % 24 ? t('bc.hours', { count: h }) : t('bc.days', { count: h / 24 });
}

/** UTP-05: resilience at a glance, worded the way a regulator asks. */
export function ContinuityOverview() {
  const { t } = useTranslation();
  const f = useFormat();
  const hours = useHours();
  const m = useBcmMetrics();
  const rs = useResilience();
  if (m.isPending) return <Loading />;
  if (m.isError) return <ErrorState error={m.error} onRetry={() => void m.refetch()} />;
  const x = m.data;
  const pct = (v: number | null) => (v === null ? '—' : `${v}%`);
  return (
    <>
      <PageHeader title={t('bc.overviewTitle')} intro={t('bc.overviewIntro', { count: x.keyProcesses })} />
      <div className="stats">
        <Stat
          value={pct(x.pctKeyWithPlan)}
          label={t('bc.withPlan')}
          note={t('bc.ofKey', { n: x.keyWithPlan, of: x.keyProcesses })}
          tone={x.pctKeyWithPlan !== null && x.pctKeyWithPlan < 100 ? 'high' : undefined}
        />
        <Stat
          value={pct(x.pctKeyExercised12m)}
          label={t('bc.exercised')}
          note={t('bc.ofKey', { n: x.keyExercised12m, of: x.keyProcesses })}
          tone={x.pctKeyExercised12m !== null && x.pctKeyExercised12m < 100 ? 'high' : undefined}
        />
        <Stat
          value={pct(x.pctKeyMetRtoLastExercise)}
          label={t('bc.metRto')}
          note={x.keyMissedRtoLastExercise ? t('bc.missedRto', { count: x.keyMissedRtoLastExercise }) : undefined}
          tone={x.keyMissedRtoLastExercise ? 'critical' : undefined}
        />
        <Stat value={x.withoutBia} label={t('bc.withoutBia')} note={t('bc.ofProcesses', { count: x.processes })} />
      </div>
      {(x.plansOverdueReview > 0 || x.exercisesOverdue > 0 || x.keyBiaOlderThan12m > 0 || x.openExerciseIssues > 0) && (
        <Banner>
          <ul style={{ margin: 0 }}>
            {x.plansOverdueReview > 0 && <li>{t('bc.plansOverdue', { count: x.plansOverdueReview })}</li>}
            {x.exercisesOverdue > 0 && <li>{t('bc.exercisesOverdue', { count: x.exercisesOverdue })}</li>}
            {x.keyBiaOlderThan12m > 0 && <li>{t('bc.biaOld', { count: x.keyBiaOlderThan12m })}</li>}
            {x.openExerciseIssues > 0 && <li>{t('bc.openIssues', { count: x.openExerciseIssues })}</li>}
          </ul>
        </Banner>
      )}
      <Section title={t('bc.summaryTitle')}>
        {rs.isPending ? (
          <Loading lines={2} />
        ) : rs.isError ? (
          <ErrorState error={rs.error} />
        ) : rs.data.length === 0 ? (
          <p className="muted">{t('bc.noProcesses')}</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('bc.summaryTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('bc.process')}</th>
                  <th scope="col">{t('bc.criticality')}</th>
                  <th scope="col">{t('bc.rto')}</th>
                  <th scope="col">{t('bc.rpo')}</th>
                  <th scope="col">{t('bc.approvedPlans')}</th>
                  <th scope="col">{t('bc.lastExercise')}</th>
                </tr>
              </thead>
              <tbody>
                {rs.data.map((r) => (
                  <tr key={r.processNo}>
                    <td>
                      <b>{r.name}</b>
                      <span className="t__sub num">{r.processNo}</span>
                    </td>
                    <td>{r.criticality ? <TierChip tier={r.criticality} /> : <span className="muted">{t('bc.noBiaYet')}</span>}</td>
                    <td>{hours(r.rtoHours)}</td>
                    <td>{hours(r.rpoHours)}</td>
                    <td>{r.approvedPlans ?? <span className={r.criticality === 'critical' || r.criticality === 'high' ? 'tag-late' : 'muted'}>{t('bc.none')}</span>}</td>
                    <td>
                      {r.lastExercisedOn ? (
                        <>
                          {f.date(r.lastExercisedOn)}
                          <span className="t__sub">{t(`bc.outcome.${r.lastOutcome}`)}</span>
                        </>
                      ) : (
                        <span className="muted">{t('bc.never')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

export function ProcessesPage() {
  const { t } = useTranslation();
  const hours = useHours();
  const perms = usePermissions();
  const list = useProcesses();
  const names = usePeopleNames((list.data ?? []).map((p) => p.ownerId));
  const [creating, setCreating] = useState(false);
  const order = ['critical', 'high', 'medium', 'low', null];
  const rows = [...(list.data ?? [])].sort((a, b) => order.indexOf(a.criticality) - order.indexOf(b.criticality) || a.processNo.localeCompare(b.processNo));
  return (
    <>
      <PageHeader
        title={t('bc.processesTitle')}
        intro={t('bc.processesIntro')}
        actions={
          perms.can('BCM', 'CHANGE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('bc.newProcess')}
            </Button>
          )
        }
      />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : rows.length === 0 ? (
        <Empty title={t('bc.noProcesses')} body={t('bc.noProcessesBody')} />
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('bc.processesTitle')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '36%' }}>
                  {t('bc.process')}
                </th>
                <th scope="col">{t('bc.criticality')}</th>
                <th scope="col">{t('bc.rto')}</th>
                <th scope="col">{t('bc.rpo')}</th>
                <th scope="col">{t('bc.owner')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/continuity/processes/${p.id}`} style={{ fontWeight: 600 }}>
                      {p.name}
                    </Link>
                    <span className="t__sub num">{p.processNo}</span>
                  </td>
                  <td>{p.criticality ? <TierChip tier={p.criticality} /> : <span className="muted">{t('bc.noBiaYet')}</span>}</td>
                  <td>{hours(p.rtoHours)}</td>
                  <td>{hours(p.rpoHours)}</td>
                  <td>{names(p.ownerId)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && <ProcessDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function ProcessDialog({ process, onClose }: { process?: ProcessDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const names = usePeopleNames([process?.ownerId]);
  const [v, setV] = useState({
    name: process?.name ?? '',
    description: process?.description ?? '',
    orgUnitId: process?.orgUnitId ?? '',
    retired: process?.status === 'retired',
  });
  const [owner, setOwner] = useState<Person | null>(
    process
      ? {
          id: process.ownerId,
          name: names(process.ownerId),
          email: '',
          status: 'active',
        }
      : null,
  );
  const [problem, setProblem] = useState('');
  const body = {
    name: v.name.trim(),
    description: v.description.trim() || undefined,
    orgUnitId: v.orgUnitId,
    ownerId: owner?.id ?? '',
  };
  const m = useApiMutation({
    fn: async () =>
      process
        ? data<ProcessDetail>(
            await api.PATCH('/v1/processes/{id}', {
              params: { path: { id: process.id } },
              headers: ifMatch(process.version),
              body: { ...body, status: v.retired ? 'retired' : 'active' },
            }),
          )
        : data<ProcessDetail>(await api.POST('/v1/processes', { body })),
    invalidate: [vk.processes, vk.bcmMetrics, vk.resilience],
    success: process ? t('bc.processSaved') : t('bc.processCreated'),
    onDone: (r) => {
      onClose();
      if (!process) nav(`/continuity/processes/${r.id}`);
    },
  });
  const submit = () => {
    const p =
      v.name.trim().length < 3
        ? t('field.required', { label: t('bc.processName') })
        : !v.orgUnitId
          ? t('field.required', { label: t('vd.unit') })
          : !owner
            ? t('field.required', { label: t('bc.owner') })
            : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={process ? t('bc.editProcess') : t('bc.newProcess')}
      description={process ? undefined : t('bc.newProcessIntro')}
      submitLabel={process ? t('risk.saveChanges') : t('bc.createProcess')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('bc.processName')} required value={v.name} maxLength={200} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <TextAreaField label={t('vd.description')} rows={2} maxLength={4000} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
      <SelectField label={t('vd.unit')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} />
      <PersonPicker label={t('bc.owner')} required value={owner} onChange={setOwner} />
      {process && <CheckboxField label={t('bc.retired')} checked={v.retired} onChange={(e) => setV({ ...v, retired: e.target.checked })} />}
    </FormDialog>
  );
}

function AddDependency({ process, onClose }: { process: ProcessDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const [type, setType] = useState<'process' | 'vendor_service' | 'asset'>('process');
  const [vendorId, setVendor] = useState('');
  const [dependsId, setDepends] = useState('');
  const [note, setNote] = useState('');
  const procs = useProcesses();
  const vendors = useVendors();
  const vendor = useVendor(vendorId);
  const assets = useAssets({}, type === 'asset');
  const options =
    type === 'process'
      ? (procs.data ?? []).filter((p) => p.id !== process.id).map((p) => ({ value: p.id, label: `${p.processNo} ${p.name}` }))
      : type === 'asset'
        ? (assets.data ?? []).map((a) => ({
            value: a.id,
            label: `${a.assetNo} ${a.name}`,
          }))
        : vendorId && vendor.data
          ? vendor.data.services.filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))
          : [];
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/processes/{id}/dependencies', {
          params: { path: { id: process.id } },
          body: {
            dependsType: type,
            dependsId,
            note: note.trim() || undefined,
          },
        }),
      ),
    invalidate: [vk.process(process.id), vk.vendors],
    success: t('bc.dependencyAdded'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('bc.addDependency')}
      description={t('bc.addDependencyIntro')}
      submitLabel={t('bc.addDependency')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => dependsId && m.mutate(undefined)}
    >
      <SelectField
        label={t('bc.dependsOn')}
        required
        options={(['process', 'vendor_service', 'asset'] as const).map((x) => ({
          value: x,
          label: t(`bc.depType.${x}`),
        }))}
        value={type}
        onChange={(e) => {
          setType(e.target.value as 'process');
          setDepends('');
        }}
      />
      {type === 'vendor_service' && (
        <SelectField
          label={t('vd.vendor')}
          required
          placeholder={t('field.choose')}
          options={(vendors.data ?? []).map((v) => ({
            value: v.id,
            label: v.name,
          }))}
          value={vendorId}
          onChange={(e) => {
            setVendor(e.target.value);
            setDepends('');
          }}
        />
      )}
      <SelectField
        label={t(`bc.depType.${type}`)}
        required
        placeholder={type === 'vendor_service' && !vendorId ? t('bc.chooseVendorFirst') : options.length ? t('field.choose') : t('bc.nothingToPick')}
        options={options}
        value={dependsId}
        onChange={(e) => setDepends(e.target.value)}
      />
      <TextField label={t('bc.depNote')} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
      {type === 'vendor_service' && <p className="field__hint">{t('bc.vendorRetier')}</p>}
    </FormDialog>
  );
}

/** UTP-04: one process, what it relies on, its BIA history and the plans that cover it. */
export function ProcessPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const hours = useHours();
  const perms = usePermissions();
  const p = useProcess(id);
  const bias = useBias(id);
  const units = useOrgTree();
  const names = usePeopleNames([p.data?.ownerId, ...(bias.data ?? []).flatMap((b) => [b.preparedBy, b.approvedBy])]);
  const [dialog, setDialog] = useState<'edit' | 'dep' | null>(null);
  const remove = useApiMutation({
    fn: async (d: { type: string; id: string }) =>
      data(
        await api.DELETE('/v1/processes/{id}/dependencies/{type}/{dependsId}', {
          params: { path: { id, type: d.type as 'process', dependsId: d.id } },
        }),
      ),
    invalidate: [vk.process(id), vk.vendors],
    success: t('bc.dependencyRemoved'),
  });
  if (p.isPending) return <Loading />;
  if (p.isError) return <ErrorState error={p.error} onRetry={() => void p.refetch()} />;
  const x = p.data;
  const canChange = perms.canAt('BCM', 'CHANGE', x.orgUnitId);
  const open = (bias.data ?? []).find((b) => b.status === 'draft' || b.status === 'in_review');
  return (
    <>
      <PageHeader
        back={<Link to="/continuity/processes">{t('bc.nav.processes')}</Link>}
        title={x.name}
        intro={
          <>
            <span className="num">{x.processNo}</span> · {byId(units.data).get(x.orgUnitId)?.name ?? ''} · {t('vd.ownedBy', { name: names(x.ownerId) })}
            {x.status === 'retired' && ` · ${t('bc.retired')}`}
          </>
        }
        actions={
          canChange && (
            <>
              <Button onClick={() => setDialog('edit')}>{t('bc.editProcess')}</Button>
              {open ? (
                <Link className="btn btn--primary" to={`/continuity/bias/${open.id}`}>
                  {t('bc.openBia', { v: open.version })}
                </Link>
              ) : (
                <Link className="btn btn--primary" to={`/continuity/processes/${x.id}/bia`}>
                  {x.currentBiaId ? t('bc.newBiaVersion') : t('bc.startBia')}
                </Link>
              )}
            </>
          )
        }
      />
      {x.gaps.length > 0 && (
        <Banner tone="critical">
          {t('bc.gapsLead')}
          <ul style={{ margin: '6px 0 0' }}>
            {x.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </Banner>
      )}
      <div className="assess">
        <Facts
          items={[
            [t('bc.criticality'), x.criticality ? <TierChip key="c" tier={x.criticality} /> : t('bc.noBiaYet')],
            [t('bc.rtoLong'), hours(x.rtoHours)],
            [t('bc.rpoLong'), hours(x.rpoHours)],
            [t('bc.mtpdLong'), hours(x.mtpdHours)],
          ]}
        />
        <div className="stack">
          {x.description && <p className="prose">{x.description}</p>}
          <p className="field__hint">{t('bc.targetsFromBia')}</p>
        </div>
      </div>
      <Section
        title={t('bc.dependencies')}
        actions={
          canChange && (
            <Button size="small" onClick={() => setDialog('dep')}>
              {t('bc.addDependency')}
            </Button>
          )
        }
      >
        {remove.formError && <Banner tone="critical">{remove.formError}</Banner>}
        {x.dependencies.length === 0 ? (
          <p className="muted">{t('bc.noDependencies')}</p>
        ) : (
          <ul className="plain rows">
            {x.dependencies.map((d) => (
              <li key={`${d.dependsType}-${d.dependsId}`}>
                <span>
                  <b>{d.name}</b>
                  <span className="t__sub">
                    {t(`bc.depType.${d.dependsType}`)}
                    {d.dependsType === 'process' && ` · ${t('bc.recoversIn', { h: hours(d.rtoHours) })}`}
                    {d.note && ` · ${d.note}`}
                  </span>
                </span>
                {d.dependsType === 'process' && <Link to={`/continuity/processes/${d.dependsId}`}>{t('bc.open')}</Link>}
                {d.dependsType === 'asset' && <Link to={`/cyber/assets/${d.dependsId}`}>{t('bc.open')}</Link>}
                {canChange && (
                  <Button size="small" variant="quiet" aria-label={t('bc.removeDepNamed', { name: d.name ?? '' })} onClick={() => remove.mutate({ type: d.dependsType, id: d.dependsId })}>
                    {t('vd.remove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('bc.biaHistory')}>
        {bias.isPending ? (
          <Loading lines={2} />
        ) : (bias.data ?? []).length === 0 ? (
          <p className="muted">{t('bc.noBias')}</p>
        ) : (
          <ul className="plain rows">
            {bias.data!.map((b) => (
              <li key={b.id}>
                <span>
                  <Link to={`/continuity/bias/${b.id}`} style={{ fontWeight: 600 }}>
                    {t('bc.biaV', { v: b.version })}
                  </Link>
                  <span className="t__sub">
                    {t(`bc.biaStatus.${b.status}`)} · {t('bc.rtoShortVal', { h: hours(b.proposedRtoHours) })} · {t('bc.preparedBy', { name: names(b.preparedBy) })}
                    {b.approvedBy && ` · ${t('bc.approvedByOn', { name: names(b.approvedBy), date: f.date(b.approvedAt!) })}`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('bc.coveringPlans')}>
        {x.plans.length === 0 ? (
          <p className="muted">{t('bc.noPlans')}</p>
        ) : (
          <ul className="plain rows">
            {x.plans.map((pl) => (
              <li key={pl.id}>
                <span>
                  <Link to={`/continuity/plans/${pl.id}`}>{pl.title}</Link>
                  <span className="t__sub">
                    <span className="num">{pl.planNo}</span> v{pl.version} · {t(`bc.kind.${pl.kind}`)} · {t(`bc.planStatus.${pl.status}`)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {dialog === 'edit' && <ProcessDialog process={x} onClose={() => setDialog(null)} />}
      {dialog === 'dep' && <AddDependency process={x} onClose={() => setDialog(null)} />}
    </>
  );
}

/** The same checks the API makes, so a BIA can be corrected before it is saved. */
export function biaProblems(
  b: {
    impacts: ImpactPoint[];
    rto: number;
    rpo: number;
    mtpd: number;
    rationale: string;
  },
  t: TFunction,
): string[] {
  const p: string[] = [];
  if (b.impacts.length < 2) p.push(t('bc.needTwoPoints'));
  for (let i = 1; i < b.impacts.length; i++) {
    const [a, c] = [b.impacts[i - 1]!, b.impacts[i]!];
    if (c.afterHours <= a.afterHours) p.push(t('bc.pointsInOrder', { n: i + 1 }));
    for (const k of DIMS) if (c[k] < a[k]) p.push(t('bc.cannotFall', { dim: t(`bc.dim.${k}`), n: i + 1 }));
  }
  if (!(b.rto > 0)) p.push(t('bc.rtoNeeded'));
  if (!(b.mtpd > 0)) p.push(t('bc.mtpdNeeded'));
  if (b.rto > b.mtpd) p.push(t('bc.rtoOverMtpd'));
  const severe = b.impacts.find((x) => Math.max(...DIMS.map((k) => x[k])) >= 4);
  if (severe && b.mtpd > severe.afterHours) p.push(t('bc.mtpdTooLong', { h: severe.afterHours }));
  if (b.rationale.trim().length < 10) p.push(t('bc.rationaleShort'));
  return p;
}

/** Criticality the API will set on approval, worked out the same way (the 24-hour point, or MTPD of 4 h or less). */
export function criticalityFrom(impacts: ImpactPoint[], mtpd: number) {
  if (mtpd <= 4) return 'critical' as const;
  const at = impacts.find((p) => p.afterHours >= 24) ?? impacts[impacts.length - 1];
  if (!at) return null;
  const worst = Math.max(...DIMS.map((k) => at[k]));
  return worst >= 5 ? ('critical' as const) : worst === 4 ? ('high' as const) : worst === 3 ? ('medium' as const) : ('low' as const);
}

function ImpactGrid({ impacts, editable, onChange }: { impacts: ImpactPoint[]; editable: boolean; onChange?: (i: ImpactPoint[]) => void }) {
  const { t } = useTranslation();
  const hours = useHours();
  const set = (i: number, k: keyof ImpactPoint, v: number) => onChange?.(impacts.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
  return (
    <div className="table-wrap">
      <table className="t impact">
        <caption>{t('bc.impactCaption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('bc.after')}</th>
            {DIMS.map((k) => (
              <th key={k} scope="col">
                {t(`bc.dim.${k}`)}
              </th>
            ))}
            {editable && (
              <th scope="col">
                <span className="visually-hidden">{t('bc.actions')}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {impacts.map((p, i) => (
            <tr key={i}>
              <th scope="row">
                {editable ? (
                  <TextField
                    hideLabel
                    required
                    label={t('bc.afterHoursN', { n: i + 1 })}
                    type="number"
                    min={0.25}
                    step={0.25}
                    value={String(p.afterHours)}
                    onChange={(e) => set(i, 'afterHours', Number(e.target.value))}
                  />
                ) : (
                  hours(p.afterHours)
                )}
              </th>
              {DIMS.map((k) => (
                <td key={k} className={`impact__cell impact__cell--${p[k]}`}>
                  {editable ? (
                    <SelectField
                      hideLabel
                      required
                      label={t('bc.ratingFor', {
                        dim: t(`bc.dim.${k}`),
                        h: hours(p.afterHours),
                      })}
                      options={[1, 2, 3, 4, 5].map((n) => ({
                        value: String(n),
                        label: t(`bc.rating.${n}`),
                      }))}
                      value={String(p[k])}
                      onChange={(e) => set(i, k, Number(e.target.value))}
                    />
                  ) : (
                    <span>{t(`bc.rating.${p[k]}`)}</span>
                  )}
                </td>
              ))}
              {editable && (
                <td>
                  {impacts.length > 2 && (
                    <Button size="small" variant="quiet" aria-label={t('bc.removePointN', { n: i + 1 })} onClick={() => onChange?.(impacts.filter((_, j) => j !== i))}>
                      {t('vd.remove')}
                    </Button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** UTP-04: a new BIA for a process, checked as it is written. */
export function NewBiaPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const nav = useNavigate();
  const hours = useHours();
  const p = useProcess(id);
  const current = useBia(p.data?.currentBiaId ?? undefined);
  const start = current.data;
  const [v, setV] = useState<{
    impacts: ImpactPoint[];
    rto: string;
    rpo: string;
    mtpd: string;
    peak: string;
    staff: string;
    rationale: string;
  } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const form =
    v ??
    (p.data && (!p.data.currentBiaId || current.isFetched)
      ? {
          impacts: start?.impacts ?? [
            {
              afterHours: 4,
              financial: 1,
              regulatory: 1,
              customer: 1,
              reputation: 1,
            },
            {
              afterHours: 24,
              financial: 2,
              regulatory: 2,
              customer: 2,
              reputation: 2,
            },
            {
              afterHours: 72,
              financial: 3,
              regulatory: 3,
              customer: 3,
              reputation: 3,
            },
          ],
          rto: String(start?.proposedRtoHours ?? ''),
          rpo: String(start?.proposedRpoHours ?? ''),
          mtpd: String(start?.mtpdHours ?? ''),
          peak: start?.peakPeriods ?? '',
          staff: start?.minimumStaff ? String(start.minimumStaff) : '',
          rationale: '',
        }
      : null);
  const m = useApiMutation({
    fn: async () =>
      data<Bia>(
        await api.POST('/v1/processes/{id}/bias', {
          params: { path: { id } },
          body: {
            impacts: form!.impacts,
            proposedRtoHours: Number(form!.rto),
            proposedRpoHours: Number(form!.rpo || 0),
            mtpdHours: Number(form!.mtpd),
            peakPeriods: form!.peak.trim() || undefined,
            minimumStaff: form!.staff ? Number(form!.staff) : undefined,
            rationale: form!.rationale.trim(),
          },
        }),
      ),
    invalidate: [vk.bias(id), vk.process(id)],
    success: t('bc.biaSaved'),
    onDone: (b) => nav(`/continuity/bias/${b.id}`, { replace: true }),
  });
  if (p.isPending || !form) return p.isError ? <ErrorState error={p.error} /> : <Loading />;
  const set = (patch: Partial<typeof form>) => setV({ ...form, ...patch });
  const crit = Number(form.mtpd) > 0 ? criticalityFrom(form.impacts, Number(form.mtpd)) : null;
  const severe = form.impacts.find((x) => Math.max(...DIMS.map((k) => x[k])) >= 4);
  return (
    <>
      <PageHeader
        back={<Link to={`/continuity/processes/${id}`}>{p.data!.name}</Link>}
        title={t('bc.biaFor', { name: p.data!.name })}
        intro={start ? t('bc.biaFromCurrent', { v: start.version }) : t('bc.biaIntro')}
      />
      {problems.length > 0 && (
        <Banner tone="critical">
          {t('vd.fixBeforeSaving')}
          <ul style={{ margin: '6px 0 0' }}>
            {problems.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Banner>
      )}
      {m.formError && <Banner tone="critical">{m.formError}</Banner>}
      <form
        className="stack form-page"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const pr = biaProblems(
            {
              impacts: form.impacts,
              rto: Number(form.rto),
              rpo: Number(form.rpo || 0),
              mtpd: Number(form.mtpd),
              rationale: form.rationale,
            },
            t,
          );
          setProblems(pr);
          if (!pr.length) m.mutate(undefined);
        }}
      >
        <p className="field__hint">{t('bc.impactHint')}</p>
        <ImpactGrid impacts={form.impacts} editable onChange={(impacts) => set({ impacts })} />
        {form.impacts.length < 12 && (
          <div>
            <Button
              size="small"
              onClick={() => {
                const last = form.impacts[form.impacts.length - 1]!;
                set({
                  impacts: [...form.impacts, { ...last, afterHours: last.afterHours * 2 }],
                });
              }}
            >
              {t('bc.addPoint')}
            </Button>
          </div>
        )}
        <div className="form-row">
          <TextField label={t('bc.rtoLong')} type="number" required min={0.25} step={0.25} value={form.rto} onChange={(e) => set({ rto: e.target.value })} hint={t('bc.inHours')} />
          <TextField label={t('bc.rpoLong')} type="number" min={0} step={0.25} value={form.rpo} onChange={(e) => set({ rpo: e.target.value })} hint={t('bc.rpoHint')} />
          <TextField
            label={t('bc.mtpdLong')}
            type="number"
            required
            min={0.25}
            step={0.25}
            value={form.mtpd}
            onChange={(e) => set({ mtpd: e.target.value })}
            hint={severe ? t('bc.mtpdAtMost', { h: hours(severe.afterHours) }) : t('bc.inHours')}
          />
        </div>
        {crit && <p>{t('bc.wouldBeCritical', { crit: t(`vd.tier.${crit}`) })}</p>}
        <div className="form-row">
          <TextField label={t('bc.peak')} value={form.peak} maxLength={1000} onChange={(e) => set({ peak: e.target.value })} />
          <TextField label={t('bc.minStaff')} type="number" min={0} value={form.staff} onChange={(e) => set({ staff: e.target.value })} />
        </div>
        <TextAreaField label={t('bc.rationale')} required rows={3} maxLength={4000} value={form.rationale} onChange={(e) => set({ rationale: e.target.value })} hint={t('bc.rationaleHint')} />
        <div className="form-actions">
          <Button type="submit" variant="primary" busy={m.isPending}>
            {t('bc.saveBia')}
          </Button>
          <Link to={`/continuity/processes/${id}`} className="btn btn--quiet">
            {t('action.cancel')}
          </Link>
        </div>
      </form>
    </>
  );
}

export function BiaPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const hours = useHours();
  const perms = usePermissions();
  const me = useMe();
  const b = useBia(id);
  const p = useProcess(b.data?.processId ?? '');
  const names = usePeopleNames([b.data?.preparedBy, b.data?.approvedBy]);
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
  const [comment, setComment] = useState('');
  const inv = [vk.bia(id), vk.bias(b.data?.processId ?? ''), vk.process(b.data?.processId ?? ''), vk.processes, vk.bcmMetrics, vk.resilience, vk.vendors];
  const submit = useApiMutation({
    fn: async () => data(await api.POST('/v1/bias/{id}/submit', { params: { path: { id } } })),
    invalidate: inv,
    success: t('bc.biaSubmitted'),
  });
  const decide = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/bias/{id}/decision', {
          params: { path: { id } },
          body: { decision: deciding!, comment: comment.trim() || undefined },
        }),
      ),
    invalidate: inv,
    success: deciding === 'approve' ? t('bc.biaApproved') : t('bc.biaRejected'),
    onDone: () => setDeciding(null),
  });
  if (b.isPending || (b.data && p.isPending)) return <Loading />;
  if (b.isError) return <ErrorState error={b.error} onRetry={() => void b.refetch()} />;
  const x = b.data;
  const proc = p.data!;
  const canChange = perms.canAt('BCM', 'CHANGE', proc.orgUnitId);
  const canApprove = perms.canAt('BCM', 'APPROVE', proc.orgUnitId);
  const mine = me.data?.user.id === x.preparedBy;
  const crit = criticalityFrom(x.impacts, x.mtpdHours);
  return (
    <>
      <PageHeader
        back={<Link to={`/continuity/processes/${proc.id}`}>{proc.name}</Link>}
        title={t('bc.biaVFor', { v: x.version, name: proc.name })}
        intro={
          <>
            {t(`bc.biaStatus.${x.status}`)} · {t('bc.preparedBy', { name: names(x.preparedBy) })} · {f.date(x.createdAt)}
            {x.approvedBy && ` · ${t('bc.approvedByOn', { name: names(x.approvedBy), date: f.date(x.approvedAt!) })}`}
          </>
        }
        actions={
          <>
            {x.status === 'draft' && canChange && (
              <Button variant="primary" busy={submit.isPending} onClick={() => submit.mutate(undefined)}>
                {t('bc.sendForApproval')}
              </Button>
            )}
            {x.status === 'in_review' && canApprove && !mine && (
              <>
                <Button onClick={() => setDeciding('reject')}>{t('vd.reject')}</Button>
                <Button variant="primary" onClick={() => setDeciding('approve')}>
                  {t('vd.approve')}
                </Button>
              </>
            )}
          </>
        }
      />
      {submit.formError && <Banner tone="critical">{submit.formError}</Banner>}
      {x.status === 'in_review' && mine && <Banner>{t('bc.preparerCannotApprove')}</Banner>}
      <div className="assess">
        <Facts
          items={[
            [t('bc.rtoLong'), hours(x.proposedRtoHours)],
            [t('bc.rpoLong'), hours(x.proposedRpoHours)],
            [t('bc.mtpdLong'), hours(x.mtpdHours)],
            [t('bc.criticalityOnApproval'), crit ? <TierChip key="c" tier={crit} /> : '—'],
            [t('bc.peak'), x.peakPeriods ?? '—'],
            [t('bc.minStaff'), x.minimumStaff ?? '—'],
          ]}
        />
        <Section title={t('bc.rationale')}>
          <p className="prose">{x.rationale}</p>
          {x.status === 'in_review' && <p className="field__hint">{t('bc.approvalSets')}</p>}
        </Section>
      </div>
      <ImpactGrid impacts={x.impacts} editable={false} />
      {deciding && (
        <FormDialog
          open
          title={deciding === 'approve' ? t('bc.approveBia') : t('bc.rejectBia')}
          description={
            deciding === 'approve'
              ? t('bc.approveBiaIntro', {
                  rto: hours(x.proposedRtoHours),
                  crit: crit ? t(`vd.tier.${crit}`) : '—',
                })
              : undefined
          }
          submitLabel={deciding === 'approve' ? t('vd.approve') : t('vd.reject')}
          busy={decide.isPending}
          error={decide.formError}
          onClose={() => setDeciding(null)}
          onSubmit={() => decide.mutate(undefined)}
        >
          <TextAreaField label={t('bc.comment')} rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} required={deciding === 'reject'} />
        </FormDialog>
      )}
    </>
  );
}

export function PlansPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const list = usePlans();
  const names = usePeopleNames((list.data ?? []).map((p) => p.ownerId));
  return (
    <>
      <PageHeader
        title={t('bc.plansTitle')}
        intro={t('bc.plansIntro')}
        actions={
          perms.can('BCM', 'CHANGE') && (
            <Link className="btn btn--primary" to="/continuity/plans/new">
              {t('bc.newPlan')}
            </Link>
          )
        }
      />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('bc.noPlansYet')} body={t('bc.noPlansBody')} />
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('bc.plansTitle')}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '40%' }}>
                  {t('bc.plan')}
                </th>
                <th scope="col">{t('bc.kindLabel')}</th>
                <th scope="col">{t('work.state')}</th>
                <th scope="col">{t('bc.nextReview')}</th>
                <th scope="col">{t('bc.owner')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/continuity/plans/${p.id}`} style={{ fontWeight: 600 }}>
                      {p.title}
                    </Link>
                    <span className="t__sub">
                      <span className="num">{p.planNo}</span> v{p.version}
                    </span>
                  </td>
                  <td>{t(`bc.kind.${p.kind}`)}</td>
                  <td>{t(`bc.planStatus.${p.status}`)}</td>
                  <td>
                    {p.nextReviewOn ? (
                      <>
                        {f.date(p.nextReviewOn)}
                        {p.nextReviewOn < today() && <span className="t__sub tag-late">{t('vd.overdue')}</span>}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{names(p.ownerId)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const blankContent: PlanContent = {
  scope: '',
  activation: '',
  roles: [{ role: '' }],
  steps: [{ order: 1, action: '' }],
  contacts: [],
  workarounds: '',
};

/** Write a plan, or a draft version of one. Approved versions are never changed in place. */
export function PlanEditorPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const procs = useProcesses();
  const existing = usePlan(id ?? '');
  const ready = !id || existing.data;
  const [v, setV] = useState<{
    kind: PlanKind;
    title: string;
    processIds: string[];
    orgUnitId: string;
    content: PlanContent;
  } | null>(null);
  const [owner, setOwner] = useState<Person | null>(null);
  const [problem, setProblem] = useState('');
  const names = usePeopleNames([existing.data?.ownerId]);
  const form =
    v ??
    (ready
      ? {
          kind: existing.data?.kind ?? 'bcp',
          title: existing.data?.title ?? '',
          processIds: existing.data?.processIds ?? [],
          orgUnitId: existing.data?.orgUnitId ?? '',
          content: existing.data ? structuredClone(existing.data.content) : structuredClone(blankContent),
        }
      : null);
  const m = useApiMutation({
    fn: async () => {
      const content = {
        ...form!.content,
        roles: form!.content.roles.filter((r) => r.role.trim()),
        steps: form!.content.steps.filter((s) => s.action.trim()).map((s, i) => ({ ...s, order: i + 1 })),
        contacts: form!.content.contacts.filter((c) => c.name.trim()),
        workarounds: form!.content.workarounds?.trim() || undefined,
      };
      return id
        ? data<Plan>(
            await api.PATCH('/v1/continuity-plans/{id}', {
              params: { path: { id } },
              body: {
                title: form!.title.trim(),
                processIds: form!.processIds,
                content,
              },
            }),
          )
        : data<Plan>(
            await api.POST('/v1/continuity-plans', {
              body: {
                kind: form!.kind,
                title: form!.title.trim(),
                processIds: form!.processIds,
                content,
                ownerId: owner!.id,
                orgUnitId: form!.orgUnitId,
              },
            }),
          );
    },
    invalidate: [vk.plans, ...(id ? [vk.plan(id)] : [])],
    success: id ? t('bc.planSaved') : t('bc.planCreated'),
    onDone: (p) => nav(`/continuity/plans/${p.id}`, { replace: true }),
  });
  if (!form) return existing.isError ? <ErrorState error={existing.error} /> : <Loading />;
  if (id && existing.data && existing.data.status !== 'draft') return <Navigate to={`/continuity/plans/${id}`} replace />;
  const set = (patch: Partial<typeof form>) => setV({ ...form, ...patch });
  const setC = (patch: Partial<PlanContent>) => set({ content: { ...form.content, ...patch } });
  const submit = () => {
    const c = form.content;
    const p =
      form.title.trim().length < 3
        ? t('field.required', { label: t('bc.planTitle') })
        : !id && !form.orgUnitId
          ? t('field.required', { label: t('vd.unit') })
          : !id && !owner
            ? t('field.required', { label: t('bc.owner') })
            : c.scope.trim().length < 10
              ? t('bc.scopeShort')
              : c.activation.trim().length < 10
                ? t('bc.activationShort')
                : !c.roles.some((r) => r.role.trim().length >= 2)
                  ? t('bc.needRole')
                  : !c.steps.some((s) => s.action.trim().length >= 3)
                    ? t('bc.needStep')
                    : c.contacts.some((x) => x.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.email))
                      ? t('bc.contactEmail')
                      : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <>
      <PageHeader
        back={<Link to={id ? `/continuity/plans/${id}` : '/continuity/plans'}>{id ? form.title : t('bc.nav.plans')}</Link>}
        title={id ? t('bc.editDraft', { v: existing.data!.version }) : t('bc.newPlan')}
        intro={t('bc.planEditorIntro')}
      />
      {(problem || m.formError) && <Banner tone="critical">{problem || m.formError}</Banner>}
      <form
        className="stack form-page"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="form-row">
          {!id && (
            <SelectField
              label={t('bc.kindLabel')}
              required
              options={KINDS.map((k) => ({
                value: k,
                label: t(`bc.kind.${k}`),
              }))}
              value={form.kind}
              onChange={(e) => set({ kind: e.target.value as PlanKind })}
            />
          )}
          <TextField label={t('bc.planTitle')} required value={form.title} maxLength={300} onChange={(e) => set({ title: e.target.value })} />
        </div>
        {!id && (
          <div className="form-row">
            <SelectField label={t('vd.unit')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={form.orgUnitId} onChange={(e) => set({ orgUnitId: e.target.value })} />
            <PersonPicker
              label={t('bc.owner')}
              required
              value={
                owner ??
                (existing.data
                  ? {
                      id: existing.data.ownerId,
                      name: names(existing.data.ownerId),
                      email: '',
                      status: 'active',
                    }
                  : null)
              }
              onChange={setOwner}
            />
          </div>
        )}
        <fieldset className="checks">
          <legend>{t('bc.coversProcesses')}</legend>
          {(procs.data ?? []).length === 0 && <p className="muted">{t('bc.noProcesses')}</p>}
          {(procs.data ?? []).map((p) => (
            <CheckboxField
              key={p.id}
              label={`${p.name}${p.criticality ? ` (${t(`vd.tier.${p.criticality}`)})` : ''}`}
              checked={form.processIds.includes(p.id)}
              onChange={(e) =>
                set({
                  processIds: e.target.checked ? [...form.processIds, p.id] : form.processIds.filter((x) => x !== p.id),
                })
              }
            />
          ))}
        </fieldset>
        <TextAreaField label={t('bc.scope')} required rows={3} maxLength={10000} value={form.content.scope} onChange={(e) => setC({ scope: e.target.value })} />
        <TextAreaField
          label={t('bc.activation')}
          required
          rows={3}
          maxLength={10000}
          value={form.content.activation}
          onChange={(e) => setC({ activation: e.target.value })}
          hint={t('bc.activationHint')}
        />
        <fieldset className="checks">
          <legend>{t('bc.roles')}</legend>
          {form.content.roles.map((r, i) => (
            <div key={i} className="form-row">
              <TextField
                label={t('bc.roleN', { n: i + 1 })}
                required
                value={r.role}
                onChange={(e) =>
                  setC({
                    roles: form.content.roles.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)),
                  })
                }
              />
              <TextField
                label={t('bc.roleHolder')}
                value={r.name ?? ''}
                onChange={(e) =>
                  setC({
                    roles: form.content.roles.map((x, j) => (j === i ? { ...x, name: e.target.value || undefined } : x)),
                  })
                }
              />
              <TextField
                label={t('bc.deputy')}
                value={r.deputy ?? ''}
                onChange={(e) =>
                  setC({
                    roles: form.content.roles.map((x, j) => (j === i ? { ...x, deputy: e.target.value || undefined } : x)),
                  })
                }
              />
            </div>
          ))}
          <div>
            <Button size="small" onClick={() => setC({ roles: [...form.content.roles, { role: '' }] })}>
              {t('bc.addRole')}
            </Button>
          </div>
        </fieldset>
        <fieldset className="checks">
          <legend>{t('bc.steps')}</legend>
          {form.content.steps.map((s, i) => (
            <div key={i} className="form-row">
              <TextField
                label={t('bc.stepN', { n: i + 1 })}
                required
                value={s.action}
                onChange={(e) =>
                  setC({
                    steps: form.content.steps.map((x, j) => (j === i ? { ...x, action: e.target.value } : x)),
                  })
                }
              />
              <TextField
                label={t('bc.stepOwner')}
                value={s.owner ?? ''}
                onChange={(e) =>
                  setC({
                    steps: form.content.steps.map((x, j) => (j === i ? { ...x, owner: e.target.value || undefined } : x)),
                  })
                }
              />
              <TextField
                label={t('bc.within')}
                type="number"
                min={0.25}
                step={0.25}
                value={s.withinHours === undefined ? '' : String(s.withinHours)}
                onChange={(e) =>
                  setC({
                    steps: form.content.steps.map((x, j) =>
                      j === i
                        ? {
                            ...x,
                            withinHours: e.target.value ? Number(e.target.value) : undefined,
                          }
                        : x,
                    ),
                  })
                }
                hint={t('bc.inHours')}
              />
            </div>
          ))}
          <div>
            <Button
              size="small"
              onClick={() =>
                setC({
                  steps: [...form.content.steps, { order: form.content.steps.length + 1, action: '' }],
                })
              }
            >
              {t('bc.addStep')}
            </Button>
          </div>
        </fieldset>
        <fieldset className="checks">
          <legend>{t('bc.contacts')}</legend>
          {form.content.contacts.map((c, i) => (
            <div key={i} className="form-row">
              <TextField
                label={t('bc.contactN', { n: i + 1 })}
                required
                value={c.name}
                onChange={(e) =>
                  setC({
                    contacts: form.content.contacts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                  })
                }
              />
              <TextField
                label={t('bc.phone')}
                type="tel"
                value={c.phone ?? ''}
                onChange={(e) =>
                  setC({
                    contacts: form.content.contacts.map((x, j) => (j === i ? { ...x, phone: e.target.value || undefined } : x)),
                  })
                }
              />
              <TextField
                label={t('vd.email')}
                type="email"
                value={c.email ?? ''}
                onChange={(e) =>
                  setC({
                    contacts: form.content.contacts.map((x, j) => (j === i ? { ...x, email: e.target.value || undefined } : x)),
                  })
                }
              />
            </div>
          ))}
          <div>
            <Button size="small" onClick={() => setC({ contacts: [...form.content.contacts, { name: '' }] })}>
              {t('bc.addContact')}
            </Button>
          </div>
        </fieldset>
        <TextAreaField label={t('bc.workarounds')} rows={3} maxLength={10000} value={form.content.workarounds ?? ''} onChange={(e) => setC({ workarounds: e.target.value })} />
        <div className="form-actions">
          <Button type="submit" variant="primary" busy={m.isPending}>
            {id ? t('risk.saveChanges') : t('bc.createPlan')}
          </Button>
        </div>
      </form>
    </>
  );
}

export function PlanPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const hours = useHours();
  const nav = useNavigate();
  const perms = usePermissions();
  const me = useMe();
  const pl = usePlan(id);
  const procs = useProcesses();
  const exs = useExercises();
  const names = usePeopleNames([pl.data?.ownerId, pl.data?.createdBy, pl.data?.approvedBy]);
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'exercise' | null>(null);
  const [comment, setComment] = useState('');
  const [ex, setEx] = useState<{
    kind: ExerciseKind;
    date: string;
    lead: Person | null;
  }>({ kind: 'tabletop', date: today(), lead: null });
  const inv = [vk.plan(id), vk.plans, vk.processes, vk.bcmMetrics, vk.resilience];
  const submit = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/continuity-plans/{id}/submit', {
          params: { path: { id } },
        }),
      ),
    invalidate: inv,
    success: t('bc.planSubmitted'),
  });
  const decide = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/continuity-plans/{id}/decision', {
          params: { path: { id } },
          body: {
            decision: dialog as 'approve',
            comment: comment.trim() || undefined,
          },
        }),
      ),
    invalidate: inv,
    success: dialog === 'approve' ? t('bc.planApproved') : t('bc.planRejected'),
    onDone: () => setDialog(null),
  });
  const revise = useApiMutation({
    fn: async () =>
      data<Plan>(
        await api.POST('/v1/continuity-plans/{id}/revisions', {
          params: { path: { id } },
          body: {},
        }),
      ),
    invalidate: [vk.plans],
    success: t('bc.newVersionStarted'),
    onDone: (p) => nav(`/continuity/plans/${p.id}/edit`),
  });
  const schedule = useApiMutation({
    fn: async () =>
      data<{ id: string }>(
        await api.POST('/v1/bcm-exercises', {
          body: {
            planId: id,
            kind: ex.kind,
            scheduledFor: ex.date,
            leadId: ex.lead!.id,
          },
        }),
      ),
    invalidate: [vk.exercises, vk.bcmMetrics],
    success: t('bc.exerciseScheduled'),
    onDone: (r) => nav(`/continuity/exercises/${r.id}`),
  });
  if (pl.isPending) return <Loading />;
  if (pl.isError) return <ErrorState error={pl.error} onRetry={() => void pl.refetch()} />;
  const x = pl.data;
  const canChange = perms.canAt('BCM', 'CHANGE', x.orgUnitId);
  const canApprove = perms.canAt('BCM', 'APPROVE', x.orgUnitId);
  const mine = me.data?.user.id === x.createdBy;
  const covered = (procs.data ?? []).filter((p) => x.processIds.includes(p.id));
  const planExercises = (exs.data ?? []).filter((e) => e.planNo === x.planNo);
  const err = submit.formError || revise.formError;
  return (
    <>
      <PageHeader
        back={<Link to="/continuity/plans">{t('bc.nav.plans')}</Link>}
        title={x.title}
        intro={
          <>
            <span className="num">{x.planNo}</span> v{x.version} · {t(`bc.kind.${x.kind}`)} · {t(`bc.planStatus.${x.status}`)} · {t('vd.ownedBy', { name: names(x.ownerId) })}
            {x.approvedAt && ` · ${t('bc.approvedByOn', { name: names(x.approvedBy), date: f.date(x.approvedAt) })}`}
          </>
        }
        actions={
          <>
            {x.status === 'draft' && canChange && (
              <>
                <Link className="btn" to={`/continuity/plans/${x.id}/edit`}>
                  {t('bc.editDraftShort')}
                </Link>
                <Button variant="primary" busy={submit.isPending} onClick={() => submit.mutate(undefined)}>
                  {t('bc.sendForApproval')}
                </Button>
              </>
            )}
            {x.status === 'in_review' && canApprove && !mine && (
              <>
                <Button onClick={() => setDialog('reject')}>{t('vd.reject')}</Button>
                <Button variant="primary" onClick={() => setDialog('approve')}>
                  {t('vd.approve')}
                </Button>
              </>
            )}
            {x.status === 'approved' && canChange && (
              <>
                <Button busy={revise.isPending} onClick={() => revise.mutate(undefined)}>
                  {t('bc.startNewVersion')}
                </Button>
                <Button variant="primary" onClick={() => setDialog('exercise')}>
                  {t('bc.scheduleExercise')}
                </Button>
              </>
            )}
          </>
        }
      />
      {err && <Banner tone="critical">{err}</Banner>}
      {x.status === 'in_review' && mine && <Banner>{t('bc.authorCannotApprove')}</Banner>}
      {x.status === 'superseded' && <Banner>{t('bc.superseded')}</Banner>}
      <div className="assess">
        <Facts
          items={[
            [t('bc.nextReview'), x.nextReviewOn ? f.date(x.nextReviewOn) : '—'],
            [t('bc.coversProcesses'), covered.length ? covered.map((p) => p.name).join(', ') : t('bc.none')],
            [t('bc.writtenBy'), names(x.createdBy)],
          ]}
        />
        <Section title={t('bc.scope')}>
          <p className="prose">{x.content.scope}</p>
        </Section>
      </div>
      <Section title={t('bc.activation')}>
        <p className="prose">{x.content.activation}</p>
      </Section>
      <Section title={t('bc.steps')}>
        <ol className="plan-steps">
          {x.content.steps.map((s) => (
            <li key={s.order}>
              {s.action}
              <span className="t__sub">{[s.owner, s.withinHours !== undefined && t('bc.withinH', { h: hours(s.withinHours) })].filter(Boolean).join(' · ')}</span>
            </li>
          ))}
        </ol>
      </Section>
      <div className="assess">
        <Section title={t('bc.roles')}>
          <ul className="plain rows">
            {x.content.roles.map((r) => (
              <li key={r.role}>
                <span>
                  <b>{r.role}</b>
                  <span className="t__sub">{[r.name, r.deputy && t('bc.deputyIs', { name: r.deputy })].filter(Boolean).join(' · ') || t('bc.unfilled')}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
        <Section title={t('bc.contacts')}>
          {x.content.contacts.length === 0 ? (
            <p className="muted">{t('bc.noContacts')}</p>
          ) : (
            <ul className="plain rows">
              {x.content.contacts.map((c) => (
                <li key={c.name}>
                  <span>
                    <b>{c.name}</b>
                    <span className="t__sub">{[c.phone, c.email].filter(Boolean).join(' · ')}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      {x.content.workarounds && (
        <Section title={t('bc.workarounds')}>
          <p className="prose">{x.content.workarounds}</p>
        </Section>
      )}
      <Section title={t('bc.nav.exercises')}>
        {planExercises.length === 0 ? (
          <p className="muted">{t('bc.noExercises')}</p>
        ) : (
          <ul className="plain rows">
            {planExercises.map((e) => (
              <li key={e.id}>
                <span>
                  <Link to={`/continuity/exercises/${e.id}`}>{t(`bc.exKind.${e.kind}`)}</Link>
                  <span className="t__sub">
                    <span className="num">{e.exerciseNo}</span> · {f.date(e.scheduledFor)} · {e.outcome ? t(`bc.outcome.${e.outcome}`) : t(`bc.exStatus.${e.status}`)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {(dialog === 'approve' || dialog === 'reject') && (
        <FormDialog
          open
          title={dialog === 'approve' ? t('bc.approvePlan') : t('bc.rejectPlan')}
          description={dialog === 'approve' ? t('bc.approvePlanIntro') : undefined}
          submitLabel={dialog === 'approve' ? t('vd.approve') : t('vd.reject')}
          busy={decide.isPending}
          error={decide.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => decide.mutate(undefined)}
        >
          <TextAreaField label={t('bc.comment')} rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
        </FormDialog>
      )}
      {dialog === 'exercise' && (
        <FormDialog
          open
          title={t('bc.scheduleExercise')}
          description={t('bc.scheduleIntro')}
          submitLabel={t('bc.schedule')}
          busy={schedule.isPending}
          error={schedule.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => ex.lead && ex.date && schedule.mutate(undefined)}
        >
          <SelectField
            label={t('bc.exKindLabel')}
            required
            options={EX_KINDS.map((k) => ({
              value: k,
              label: t(`bc.exKind.${k}`),
            }))}
            value={ex.kind}
            onChange={(e) => setEx({ ...ex, kind: e.target.value as ExerciseKind })}
          />
          <TextField label={t('bc.scheduledFor')} type="date" required value={ex.date} onChange={(e) => setEx({ ...ex, date: e.target.value })} />
          <PersonPicker label={t('bc.lead')} required value={ex.lead} onChange={(lead) => setEx({ ...ex, lead })} />
        </FormDialog>
      )}
    </>
  );
}

export function ExercisesPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const list = useExercises();
  return (
    <>
      <PageHeader title={t('bc.exercisesTitle')} intro={t('bc.exercisesIntro')} />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.length === 0 ? (
        <Empty title={t('bc.noExercises')} body={t('bc.noExercisesBody')} />
      ) : (
        <div className="table-wrap">
          <table className="t">
            <caption className="visually-hidden">{t('bc.exercisesTitle')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('bc.exercise')}</th>
                <th scope="col">{t('bc.plan')}</th>
                <th scope="col">{t('bc.scheduledFor')}</th>
                <th scope="col">{t('bc.result')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link to={`/continuity/exercises/${e.id}`} style={{ fontWeight: 600 }}>
                      {t(`bc.exKind.${e.kind}`)}
                    </Link>
                    <span className="t__sub num">{e.exerciseNo}</span>
                  </td>
                  <td>
                    {e.planTitle}
                    <span className="t__sub num">{e.planNo}</span>
                  </td>
                  <td>
                    {f.date(e.scheduledFor)}
                    {e.status === 'planned' && e.scheduledFor < today() && <span className="t__sub tag-late">{t('vd.overdue')}</span>}
                  </td>
                  <td>{e.outcome ? <span className={e.outcome === 'passed' ? undefined : 'tag-late'}>{t(`bc.outcome.${e.outcome}`)}</span> : t(`bc.exStatus.${e.status}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** UTP-08: record an exercise and see each result against the process's approved targets. */
export function ExercisePage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const hours = useHours();
  const perms = usePermissions();
  const e = useExercise(id);
  const pl = usePlan(e.data?.planId ?? '');
  const procs = useProcesses();
  const names = usePeopleNames([e.data?.leadId]);
  const [recording, setRecording] = useState(false);
  const [v, setV] = useState({
    conductedOn: today(),
    participants: '',
    lessons: '',
    gaps: [''] as string[],
    results: {} as Record<string, { rto: string; rpo: string }>,
  });
  const [problem, setProblem] = useState('');
  const inv = [vk.exercise(id), vk.exercises, vk.bcmMetrics, vk.resilience];
  const complete = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/bcm-exercises/{id}/complete', {
          params: { path: { id } },
          headers: ifMatch(e.data!.version),
          body: {
            conductedOn: v.conductedOn,
            participants: Number(v.participants || 0),
            results: Object.entries(v.results)
              .filter(([, r]) => r.rto !== '')
              .map(([processId, r]) => ({
                processId,
                achievedRtoHours: Number(r.rto),
                achievedRpoHours: r.rpo === '' ? undefined : Number(r.rpo),
              })),
            lessons: v.lessons.trim(),
            gapsFound: v.gaps.map((g) => g.trim()).filter(Boolean),
          },
        }),
      ),
    invalidate: inv,
    success: t('bc.exerciseRecorded'),
    onDone: () => setRecording(false),
  });
  const cancel = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/bcm-exercises/{id}/cancel', {
          params: { path: { id } },
        }),
      ),
    invalidate: inv,
    success: t('bc.exerciseCancelled'),
  });
  if (e.isPending || (e.data && pl.isPending)) return <Loading />;
  if (e.isError) return <ErrorState error={e.error} onRetry={() => void e.refetch()} />;
  const x = e.data;
  const plan = pl.data!;
  const canChange = perms.canAt('BCM', 'CHANGE', plan.orgUnitId);
  const inScope = (procs.data ?? []).filter((p) => plan.processIds.includes(p.id));
  const pname = (pid: string) => (procs.data ?? []).find((p) => p.id === pid)?.name ?? pid;
  const submit = () => {
    const p = v.lessons.trim().length < 10 ? t('bc.lessonsShort') : v.gaps.some((g) => g.trim() && g.trim().length < 5) ? t('bc.gapShort') : v.conductedOn > today() ? t('bc.notFuture') : '';
    setProblem(p);
    if (!p) complete.mutate(undefined);
  };
  return (
    <>
      <PageHeader
        back={<Link to="/continuity/exercises">{t('bc.nav.exercises')}</Link>}
        title={t('bc.exerciseOf', {
          kind: t(`bc.exKind.${x.kind}`),
          plan: plan.title,
        })}
        intro={
          <>
            <span className="num">{x.exerciseNo}</span> · {t('bc.scheduledOn', { date: f.date(x.scheduledFor) })} · {t('bc.ledBy', { name: names(x.leadId) })} ·{' '}
            {x.outcome ? t(`bc.outcome.${x.outcome}`) : t(`bc.exStatus.${x.status}`)}
          </>
        }
        actions={
          canChange &&
          x.status === 'planned' && (
            <>
              <Button busy={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
                {t('bc.cancelExercise')}
              </Button>
              <Button variant="primary" onClick={() => setRecording(true)}>
                {t('bc.recordResults')}
              </Button>
            </>
          )
        }
      />
      {cancel.formError && <Banner tone="critical">{cancel.formError}</Banner>}
      {x.status === 'completed' && (
        <>
          {x.outcome !== 'passed' && <Banner tone={x.outcome === 'failed' ? 'critical' : 'warning'}>{t(`bc.outcomeNote.${x.outcome}`)}</Banner>}
          <Section title={t('bc.results')}>
            <div className="table-wrap">
              <table className="t">
                <caption className="visually-hidden">{t('bc.results')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('bc.process')}</th>
                    <th scope="col">{t('bc.rtoAchieved')}</th>
                    <th scope="col">{t('bc.rpoAchieved')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(x.results ?? []).map((r) => (
                    <tr key={r.processId}>
                      <td>
                        <Link to={`/continuity/processes/${r.processId}`}>{pname(r.processId)}</Link>
                      </td>
                      <td>
                        {hours(r.achievedRtoHours)} <span className="muted">{t('bc.target', { h: hours(r.targetRtoHours) })}</span>
                        <span className={`t__sub${r.rtoMet === false ? ' tag-late' : ''}`}>{r.rtoMet === null ? t('bc.noTarget') : r.rtoMet ? t('bc.met') : t('bc.missed')}</span>
                      </td>
                      <td>
                        {r.achievedRpoHours === undefined ? '—' : hours(r.achievedRpoHours)} <span className="muted">{t('bc.target', { h: hours(r.targetRpoHours) })}</span>
                        <span className={`t__sub${r.rpoMet === false ? ' tag-late' : ''}`}>{r.rpoMet === null ? t('bc.noTarget') : r.rpoMet ? t('bc.met') : t('bc.missed')}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
          <div className="assess">
            <Facts
              items={[
                [t('bc.conductedOn'), x.conductedOn ? f.date(x.conductedOn) : '—'],
                [t('bc.participants'), x.participants ?? '—'],
              ]}
            />
            <Section title={t('bc.lessons')}>
              <p className="prose">{x.lessons}</p>
            </Section>
          </div>
          {x.issues.length > 0 && (
            <Section title={t('vd.raisedIssues')}>
              <ul className="plain rows">
                {x.issues.map((i) => (
                  <li key={i.id}>
                    <span>
                      <span className="num muted">{i.issueNo}</span> <Link to={`/events/issues/${i.id}`}>{i.title}</Link>
                    </span>
                    <span>{t(`ev.sev.${i.severity}`)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
      {x.status === 'planned' && <p className="muted">{t('bc.plannedNote', { n: inScope.length })}</p>}
      {recording && (
        <FormDialog
          open
          title={t('bc.recordResults')}
          description={t('bc.recordIntro')}
          submitLabel={t('bc.saveResults')}
          busy={complete.isPending}
          error={problem || complete.formError}
          onClose={() => setRecording(false)}
          onSubmit={submit}
        >
          <div className="form-row">
            <TextField label={t('bc.conductedOn')} type="date" required max={today()} value={v.conductedOn} onChange={(ev) => setV({ ...v, conductedOn: ev.target.value })} />
            <TextField label={t('bc.participants')} type="number" min={0} value={v.participants} onChange={(ev) => setV({ ...v, participants: ev.target.value })} />
          </div>
          {inScope.map((p) => (
            <fieldset key={p.id} className="checks">
              <legend>{p.name}</legend>
              <div className="form-row">
                <TextField
                  label={t('bc.rtoAchievedFor', { name: p.name })}
                  type="number"
                  min={0}
                  step={0.25}
                  value={v.results[p.id]?.rto ?? ''}
                  onChange={(ev) =>
                    setV({
                      ...v,
                      results: {
                        ...v.results,
                        [p.id]: {
                          rpo: v.results[p.id]?.rpo ?? '',
                          rto: ev.target.value,
                        },
                      },
                    })
                  }
                  hint={t('bc.targetHint', { h: hours(p.rtoHours) })}
                />
                <TextField
                  label={t('bc.rpoAchievedFor', { name: p.name })}
                  type="number"
                  min={0}
                  step={0.25}
                  value={v.results[p.id]?.rpo ?? ''}
                  onChange={(ev) =>
                    setV({
                      ...v,
                      results: {
                        ...v.results,
                        [p.id]: {
                          rto: v.results[p.id]?.rto ?? '',
                          rpo: ev.target.value,
                        },
                      },
                    })
                  }
                  hint={t('bc.targetHint', { h: hours(p.rpoHours) })}
                />
              </div>
            </fieldset>
          ))}
          <TextAreaField label={t('bc.lessons')} required rows={3} maxLength={10000} value={v.lessons} onChange={(ev) => setV({ ...v, lessons: ev.target.value })} />
          <fieldset className="checks">
            <legend>{t('bc.gapsFound')}</legend>
            {v.gaps.map((g, i) => (
              <TextField
                key={i}
                label={t('bc.gapN', { n: i + 1 })}
                value={g}
                maxLength={500}
                onChange={(ev) =>
                  setV({
                    ...v,
                    gaps: v.gaps.map((x2, j) => (j === i ? ev.target.value : x2)),
                  })
                }
              />
            ))}
            <div>
              <Button size="small" onClick={() => setV({ ...v, gaps: [...v.gaps, ''] })}>
                {t('bc.addGap')}
              </Button>
            </div>
          </fieldset>
          <p className="field__hint">{t('bc.outcomeRule')}</p>
        </FormDialog>
      )}
    </>
  );
}
