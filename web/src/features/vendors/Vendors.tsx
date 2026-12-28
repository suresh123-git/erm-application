import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { api, data, ifMatch } from '../../api/client';
import { byId, useOrgTree } from '../../api/admin-queries';
import { downloadFile } from '../../api/event-queries';
import type { Contract, Tier, Vendor, VendorDetail, VendorService } from '../../api/models';
import { useMe } from '../../api/queries';
import { useContract, useOutsourcingRegister, usePortalUsers, useQuestionnaires, useSignals, useVendor, useVendors, vk } from '../../api/resilience-queries';
import { fetchRisks, rk } from '../../api/risk-queries';
import { PersonPicker, usePeopleNames, type Person } from '../../forms/PersonPicker';
import { useFormat } from '../../lib/format';
import { useApiMutation } from '../../lib/mutate';
import { usePermissions } from '../../perm/permissions';
import { Button } from '../../ui/Button';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../ui/Field';
import { Banner, Stat } from '../../ui/Misc';
import { Facts, FormDialog, PageHeader, SecretOnce, Section, SubNav } from '../../ui/Page';
import { SeverityChip } from '../../ui/SeverityChip';
import { Empty, ErrorState, Loading } from '../../ui/States';
import { Tabs } from '../../ui/Tabs';
import { orgOptions } from '../admin/People';

export const TIERS: Tier[] = ['critical', 'high', 'medium', 'low'];
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/** A tier or rating shown with its word, so colour is never the only signal. */
export function TierChip({ tier }: { tier: Tier | null | undefined }) {
  const { t } = useTranslation();
  if (!tier) return <span className="muted">{t('vd.notRated')}</span>;
  return <SeverityChip band={tier.toUpperCase()} label={t(`vd.tier.${tier}`)} />;
}

export function VendorsLayout() {
  const { t } = useTranslation();
  const p = usePermissions();
  const items = [
    { to: '/vendors', label: t('vd.nav.vendors'), end: true },
    { to: '/vendors/assessments', label: t('vd.nav.assessments') },
    ...(p.can('VENDOR', 'ASSESS') ? [{ to: '/vendors/questionnaires', label: t('vd.nav.questionnaires') }] : []),
    { to: '/vendors/outsourcing-register', label: t('vd.nav.register') },
  ];
  return (
    <div className="area">
      <SubNav label={t('vd.nav.label')} items={items} />
      <div style={{ minWidth: 0 }}>
        <Outlet />
      </div>
    </div>
  );
}

/** UTP-03: the vendor register, ranked by tier, with reviews that are due. */
export function VendorsPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const [params, setParams] = useSearchParams();
  const filter = {
    tier: params.get('tier') ?? undefined,
    status: params.get('status') ?? undefined,
    search: params.get('q') ?? undefined,
  };
  const list = useVendors(filter);
  const names = usePeopleNames((list.data ?? []).map((v) => v.ownerId));
  const [creating, setCreating] = useState(false);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const rows = [...(list.data ?? [])].sort((a, b) => TIERS.indexOf(a.effectiveTier ?? 'low') - TIERS.indexOf(b.effectiveTier ?? 'low') || a.name.localeCompare(b.name));
  return (
    <>
      <PageHeader
        title={t('vd.vendorsTitle')}
        intro={t('vd.vendorsIntro')}
        actions={
          perms.can('VENDOR', 'CREATE') && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t('vd.newVendor')}
            </Button>
          )
        }
      />
      <div className="panel filters">
        <div className="filters__row">
          <TextField label={t('vd.find')} filter type="search" value={filter.search ?? ''} onChange={(e) => set('q', e.target.value)} />
          <SelectField
            label={t('vd.tierLabel')}
            filter
            placeholder={t('vd.any')}
            options={TIERS.map((x) => ({ value: x, label: t(`vd.tier.${x}`) }))}
            value={filter.tier ?? ''}
            onChange={(e) => set('tier', e.target.value)}
          />
          <SelectField
            label={t('work.state')}
            filter
            placeholder={t('vd.any')}
            options={['prospective', 'active', 'offboarding', 'exited'].map((x) => ({ value: x, label: t(`vd.status.${x}`) }))}
            value={filter.status ?? ''}
            onChange={(e) => set('status', e.target.value)}
          />
        </div>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : rows.length === 0 ? (
          <Empty title={t('vd.noVendors')} body={t('vd.noVendorsBody')} />
        ) : (
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('vd.vendorsTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={{ width: '34%' }}>
                    {t('vd.vendor')}
                  </th>
                  <th scope="col">{t('vd.tierLabel')}</th>
                  <th scope="col">{t('vd.residual')}</th>
                  <th scope="col">{t('vd.nextReview')}</th>
                  <th scope="col">{t('vd.owner')}</th>
                  <th scope="col">{t('work.state')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => {
                  const due = v.status === 'active' && (!v.nextReviewOn || v.nextReviewOn < today());
                  return (
                    <tr key={v.id}>
                      <td>
                        <Link to={`/vendors/${v.id}`} style={{ fontWeight: 600 }}>
                          {v.name}
                        </Link>
                        <span className="t__sub">
                          <span className="num">{v.vendorNo}</span> · {v.country}
                          {v.tierOverride && ` · ${t('vd.overridden')}`}
                        </span>
                      </td>
                      <td>
                        <TierChip tier={v.effectiveTier} />
                      </td>
                      <td>
                        <TierChip tier={v.residualRating} />
                      </td>
                      <td>
                        {v.nextReviewOn ? f.date(v.nextReviewOn) : <span className="muted">{t('vd.neverAssessed')}</span>}
                        {due && <span className="t__sub tag-late">{t('vd.reviewDue')}</span>}
                      </td>
                      <td>{names(v.ownerId)}</td>
                      <td>{t(`vd.status.${v.status}`)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {creating && <VendorDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function VendorDialog({ vendor, onClose }: { vendor?: Vendor; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const units = useOrgTree();
  const names = usePeopleNames([vendor?.ownerId]);
  const [v, setV] = useState({
    name: vendor?.name ?? '',
    legalName: vendor?.legalName ?? '',
    country: vendor?.country ?? 'IN',
    website: vendor?.website ?? '',
    orgUnitId: vendor?.orgUnitId ?? '',
    annualSpend: vendor?.annualSpend ? String(Number(vendor.annualSpend)) : '',
    status: vendor?.status ?? 'prospective',
    tierOverride: vendor?.tierOverride ?? '',
    tierOverrideReason: vendor?.tierOverrideReason ?? '',
  });
  const [owner, setOwner] = useState<Person | null>(
    vendor
      ? {
          id: vendor.ownerId,
          name: names(vendor.ownerId),
          email: '',
          status: 'active',
        }
      : null,
  );
  const [problem, setProblem] = useState('');
  const body = {
    name: v.name.trim(),
    legalName: v.legalName.trim() || undefined,
    country: v.country.trim().toUpperCase(),
    website: v.website.trim() || undefined,
    orgUnitId: v.orgUnitId,
    ownerId: owner?.id ?? '',
    annualSpend: v.annualSpend ? Number(v.annualSpend) : undefined,
  };
  const m = useApiMutation({
    fn: async () =>
      vendor
        ? data<Vendor>(
            await api.PATCH('/v1/vendors/{id}', {
              params: { path: { id: vendor.id } },
              headers: ifMatch(vendor.version),
              body: {
                ...body,
                status: v.status as 'active',
                ...(v.tierOverride !== (vendor.tierOverride ?? '')
                  ? {
                      tierOverride: (v.tierOverride || null) as 'high',
                      tierOverrideReason: v.tierOverride ? v.tierOverrideReason.trim() : undefined,
                    }
                  : {}),
              },
            }),
          )
        : data<Vendor>(await api.POST('/v1/vendors', { body })),
    invalidate: [vk.vendors],
    success: vendor ? t('vd.vendorSaved') : t('vd.vendorCreated'),
    onDone: (r) => {
      onClose();
      if (!vendor) nav(`/vendors/${r.id}`);
    },
  });
  const submit = () => {
    const p =
      v.name.trim().length < 2
        ? t('field.required', { label: t('vd.name') })
        : !v.orgUnitId
          ? t('field.required', { label: t('vd.unit') })
          : !owner
            ? t('field.required', { label: t('vd.owner') })
            : !/^[A-Za-z]{2}$/.test(v.country.trim())
              ? t('vd.countryCode')
              : v.website.trim() && !/^https?:\/\//.test(v.website.trim())
                ? t('vd.websiteFormat')
                : vendor && v.tierOverride && v.tierOverride !== (vendor.tierOverride ?? '') && v.tierOverrideReason.trim().length < 10
                  ? t('vd.overrideReasonShort')
                  : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={vendor ? t('vd.editVendor') : t('vd.newVendor')}
      description={vendor ? undefined : t('vd.newVendorIntro')}
      submitLabel={vendor ? t('risk.saveChanges') : t('vd.createVendor')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('vd.name')} required value={v.name} maxLength={200} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <TextField label={t('vd.legalName')} value={v.legalName} maxLength={300} onChange={(e) => setV({ ...v, legalName: e.target.value })} />
      <div className="form-row">
        <TextField label={t('vd.country')} required value={v.country} maxLength={2} hint={t('vd.countryHint')} onChange={(e) => setV({ ...v, country: e.target.value })} />
        <TextField label={t('vd.website')} type="url" value={v.website} placeholder="https://" onChange={(e) => setV({ ...v, website: e.target.value })} hint={t('vd.websiteHint')} />
      </div>
      <SelectField label={t('vd.unit')} required placeholder={t('field.choose')} options={orgOptions(units.data)} value={v.orgUnitId} onChange={(e) => setV({ ...v, orgUnitId: e.target.value })} />
      <PersonPicker label={t('vd.owner')} required value={owner} onChange={setOwner} hint={t('vd.ownerHint')} />
      <TextField label={t('vd.annualSpend')} type="number" min={0} value={v.annualSpend} onChange={(e) => setV({ ...v, annualSpend: e.target.value })} hint={t('vd.annualSpendHint')} />
      {vendor && (
        <>
          <SelectField
            label={t('work.state')}
            required
            options={['prospective', 'active', 'offboarding', 'exited'].map((x) => ({ value: x, label: t(`vd.status.${x}`) }))}
            value={v.status}
            onChange={(e) => setV({ ...v, status: e.target.value as 'active' })}
          />
          <SelectField
            label={t('vd.tierOverride')}
            placeholder={t('vd.noOverride')}
            options={TIERS.map((x) => ({ value: x, label: t(`vd.tier.${x}`) }))}
            value={v.tierOverride}
            onChange={(e) => setV({ ...v, tierOverride: e.target.value })}
            hint={t('vd.tierOverrideHint')}
          />
          {v.tierOverride && v.tierOverride !== (vendor.tierOverride ?? '') && (
            <TextAreaField label={t('vd.overrideReason')} required rows={2} value={v.tierOverrideReason} maxLength={2000} onChange={(e) => setV({ ...v, tierOverrideReason: e.target.value })} />
          )}
        </>
      )}
    </FormDialog>
  );
}

const DATA = ['none', 'internal', 'confidential', 'personal', 'sensitive_personal'] as const;

function ServiceDialog({ vendorId, service, onClose }: { vendorId: string; service?: VendorService; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({
    name: service?.name ?? '',
    description: service?.description ?? '',
    dataAccess: service?.dataAccess ?? 'none',
    materialOutsourcing: service?.materialOutsourcing ?? false,
    itService: service?.itService ?? false,
    cloud: service?.cloud ?? false,
    dataLocation: service?.dataLocation ?? 'IN',
    substitutability: service?.substitutability ?? 'moderate',
    customerFacing: service?.customerFacing ?? false,
    active: service?.active ?? true,
  });
  const body = {
    ...v,
    name: v.name.trim(),
    description: v.description.trim() || undefined,
    dataLocation: v.dataLocation.trim().toUpperCase(),
  };
  const m = useApiMutation({
    fn: async () =>
      service
        ? data<{ tier: { tier: Tier } }>(
            await api.PATCH('/v1/vendors/{id}/services/{serviceId}', {
              params: { path: { id: vendorId, serviceId: service.id } },
              body,
            }),
          )
        : data<{ tier: { tier: Tier } }>(
            await api.POST('/v1/vendors/{id}/services', {
              params: { path: { id: vendorId } },
              body,
            }),
          ),
    invalidate: [vk.vendor(vendorId), vk.vendors],
    success: (r) => t('vd.serviceSaved', { tier: t(`vd.tier.${r.tier.tier}`) }),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={service ? t('vd.editService') : t('vd.addService')}
      description={t('vd.serviceIntro')}
      submitLabel={service ? t('risk.saveChanges') : t('vd.addService')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => v.name.trim().length >= 2 && m.mutate(undefined)}
    >
      <TextField label={t('vd.serviceName')} required value={v.name} maxLength={200} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <TextAreaField label={t('vd.description')} rows={2} value={v.description} maxLength={4000} onChange={(e) => setV({ ...v, description: e.target.value })} />
      <div className="form-row">
        <SelectField
          label={t('vd.dataAccess')}
          required
          options={DATA.map((x) => ({ value: x, label: t(`vd.data.${x}`) }))}
          value={v.dataAccess}
          onChange={(e) => setV({ ...v, dataAccess: e.target.value as 'none' })}
        />
        <TextField label={t('vd.dataLocation')} required maxLength={2} value={v.dataLocation} onChange={(e) => setV({ ...v, dataLocation: e.target.value })} hint={t('vd.countryHint')} />
      </div>
      <SelectField
        label={t('vd.substitutability')}
        required
        options={['easy', 'moderate', 'hard'].map((x) => ({
          value: x,
          label: t(`vd.subst.${x}`),
        }))}
        value={v.substitutability}
        onChange={(e) => setV({ ...v, substitutability: e.target.value as 'easy' })}
      />
      <fieldset className="checks">
        <legend>{t('vd.serviceFacts')}</legend>
        <CheckboxField label={t('vd.materialOutsourcing')} checked={v.materialOutsourcing} onChange={(e) => setV({ ...v, materialOutsourcing: e.target.checked })} />
        <CheckboxField label={t('vd.itService')} checked={v.itService} onChange={(e) => setV({ ...v, itService: e.target.checked })} />
        <CheckboxField label={t('vd.cloud')} checked={v.cloud} onChange={(e) => setV({ ...v, cloud: e.target.checked })} />
        <CheckboxField label={t('vd.customerFacing')} checked={v.customerFacing} onChange={(e) => setV({ ...v, customerFacing: e.target.checked })} />
        {service && <CheckboxField label={t('vd.serviceActive')} checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />}
      </fieldset>
      <p className="field__hint">{t('vd.materialHint')}</p>
    </FormDialog>
  );
}

function ContractDialog({ vendor, contract, onClose }: { vendor: VendorDetail; contract?: Contract; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const [v, setV] = useState({
    title: contract?.title ?? '',
    serviceIds: contract?.serviceIds ?? vendor.services.filter((s) => s.active).map((s) => s.id),
    startDate: contract?.startDate ?? today(),
    endDate: contract?.endDate ?? '',
    renewalNoticeDays: String(contract?.renewalNoticeDays ?? 90),
    annualValue: contract?.annualValue ? String(Number(contract.annualValue)) : '',
    auditRights: contract?.auditRights ?? false,
    regulatorAccess: contract?.regulatorAccess ?? false,
    dataLocalisation: contract?.dataLocalisation ?? false,
    subcontractingNeedsApproval: contract?.subcontractingNeedsApproval ?? false,
    breachNoticeHours: contract?.breachNoticeHours ? String(contract.breachNoticeHours) : '',
    exitPlan: contract?.exitPlan ?? '',
    exitPlanTestedOn: contract?.exitPlanTestedOn ?? '',
    status: contract?.status ?? 'active',
  });
  const [problem, setProblem] = useState('');
  const clauses = {
    auditRights: v.auditRights,
    regulatorAccess: v.regulatorAccess,
    dataLocalisation: v.dataLocalisation,
    subcontractingNeedsApproval: v.subcontractingNeedsApproval,
    breachNoticeHours: v.breachNoticeHours ? Number(v.breachNoticeHours) : undefined,
    exitPlan: v.exitPlan.trim() || undefined,
    exitPlanTestedOn: v.exitPlanTestedOn || undefined,
    endDate: v.endDate || null,
    renewalNoticeDays: Number(v.renewalNoticeDays || 0),
  };
  const m = useApiMutation({
    fn: async () =>
      contract
        ? data<Contract>(
            await api.PATCH('/v1/contracts/{id}', {
              params: { path: { id: contract.id } },
              headers: ifMatch(contract.version),
              body: { ...clauses, title: v.title.trim(), status: v.status },
            }),
          )
        : data<Contract>(
            await api.POST('/v1/vendors/{id}/contracts', {
              params: { path: { id: vendor.id } },
              body: {
                ...clauses,
                title: v.title.trim(),
                serviceIds: v.serviceIds,
                startDate: v.startDate,
                annualValue: v.annualValue ? Number(v.annualValue) : undefined,
                currency: 'INR',
                slas: [],
              },
            }),
          ),
    invalidate: [vk.vendor(vendor.id), vk.register, ...(contract ? [vk.contract(contract.id)] : [])],
    success: contract ? t('vd.contractSaved') : t('vd.contractCreated'),
    onDone: (r) => {
      onClose();
      if (!contract) nav(`/vendors/contracts/${r.id}`);
    },
  });
  const submit = () => {
    const p = v.title.trim().length < 3 ? t('field.required', { label: t('vd.contractTitle') }) : v.endDate && v.endDate < v.startDate ? t('vd.endBeforeStart') : '';
    setProblem(p);
    if (!p) m.mutate(undefined);
  };
  return (
    <FormDialog
      open
      title={contract ? t('vd.editContract') : t('vd.newContract')}
      description={t('vd.contractIntro')}
      submitLabel={contract ? t('risk.saveChanges') : t('vd.createContract')}
      busy={m.isPending}
      error={problem || m.formError}
      onClose={onClose}
      onSubmit={submit}
    >
      <TextField label={t('vd.contractTitle')} required value={v.title} maxLength={300} onChange={(e) => setV({ ...v, title: e.target.value })} />
      {!contract && vendor.services.length > 0 && (
        <fieldset className="checks">
          <legend>{t('vd.coversServices')}</legend>
          {vendor.services.map((s) => (
            <CheckboxField
              key={s.id}
              label={s.name}
              checked={v.serviceIds.includes(s.id)}
              onChange={(e) =>
                setV({
                  ...v,
                  serviceIds: e.target.checked ? [...v.serviceIds, s.id] : v.serviceIds.filter((x) => x !== s.id),
                })
              }
            />
          ))}
        </fieldset>
      )}
      <div className="form-row">
        {!contract && <TextField label={t('vd.startDate')} type="date" required value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} />}
        <TextField label={t('vd.endDate')} type="date" value={v.endDate} onChange={(e) => setV({ ...v, endDate: e.target.value })} hint={t('vd.endDateHint')} />
      </div>
      <div className="form-row">
        <TextField
          label={t('vd.renewalNotice')}
          type="number"
          min={0}
          max={730}
          value={v.renewalNoticeDays}
          onChange={(e) => setV({ ...v, renewalNoticeDays: e.target.value })}
          hint={t('vd.renewalNoticeHint')}
        />
        {!contract && <TextField label={t('vd.annualValue')} type="number" min={0} value={v.annualValue} onChange={(e) => setV({ ...v, annualValue: e.target.value })} />}
      </div>
      <fieldset className="checks">
        <legend>{t('vd.clauses')}</legend>
        <CheckboxField label={t('vd.clause.auditRights')} checked={v.auditRights} onChange={(e) => setV({ ...v, auditRights: e.target.checked })} />
        <CheckboxField label={t('vd.clause.regulatorAccess')} checked={v.regulatorAccess} onChange={(e) => setV({ ...v, regulatorAccess: e.target.checked })} />
        <CheckboxField label={t('vd.clause.dataLocalisation')} checked={v.dataLocalisation} onChange={(e) => setV({ ...v, dataLocalisation: e.target.checked })} />
        <CheckboxField label={t('vd.clause.subcontracting')} checked={v.subcontractingNeedsApproval} onChange={(e) => setV({ ...v, subcontractingNeedsApproval: e.target.checked })} />
      </fieldset>
      <TextField
        label={t('vd.breachNotice')}
        type="number"
        min={1}
        max={720}
        value={v.breachNoticeHours}
        onChange={(e) => setV({ ...v, breachNoticeHours: e.target.value })}
        hint={t('vd.breachNoticeHint')}
      />
      <TextAreaField label={t('vd.exitPlan')} rows={3} maxLength={10000} value={v.exitPlan} onChange={(e) => setV({ ...v, exitPlan: e.target.value })} />
      <TextField label={t('vd.exitTested')} type="date" value={v.exitPlanTestedOn} onChange={(e) => setV({ ...v, exitPlanTestedOn: e.target.value })} />
      {contract && (
        <SelectField
          label={t('work.state')}
          required
          options={['draft', 'active', 'expired', 'terminated'].map((x) => ({
            value: x,
            label: t(`vd.contractStatus.${x}`),
          }))}
          value={v.status}
          onChange={(e) => setV({ ...v, status: e.target.value as 'active' })}
        />
      )}
    </FormDialog>
  );
}

function StartAssessment({ vendor, onClose }: { vendor: VendorDetail; onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const qns = useQuestionnaires();
  const published = (qns.data ?? []).filter((q) => q.status === 'published');
  const [code, setCode] = useState('');
  const [due, setDue] = useState(plusDays(21));
  const chosen = code || published[0]?.code || '';
  const m = useApiMutation({
    fn: async () =>
      data<{ id: string }>(
        await api.POST('/v1/vendors/{id}/assessments', {
          params: { path: { id: vendor.id } },
          body: { questionnaireCode: chosen, dueDate: due },
        }),
      ),
    invalidate: [vk.vendor(vendor.id), vk.assessments],
    success: t('vd.assessmentStarted'),
    onDone: (r) => {
      onClose();
      nav(`/vendors/assessments/${r.id}`);
    },
  });
  return (
    <FormDialog
      open
      title={t('vd.startAssessment')}
      description={t('vd.startAssessmentIntro', {
        tier: t(`vd.tier.${vendor.effectiveTier ?? 'low'}`),
      })}
      submitLabel={t('vd.startAssessment')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => chosen && m.mutate(undefined)}
    >
      <SelectField
        label={t('vd.questionnaire')}
        required
        options={published.map((q) => ({
          value: q.code,
          label: `${q.name} (v${q.version})`,
        }))}
        value={chosen}
        onChange={(e) => setCode(e.target.value)}
      />
      <TextField label={t('vd.dueDate')} type="date" required min={today()} value={due} onChange={(e) => setDue(e.target.value)} />
    </FormDialog>
  );
}

function InvitePerson({ vendorId, onClose }: { vendorId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [v, setV] = useState({ name: '', email: '' });
  const [invite, setInvite] = useState('');
  const m = useApiMutation({
    fn: async () =>
      data<{ invite: string }>(
        await api.POST('/v1/vendors/{id}/portal-users', {
          params: { path: { id: vendorId } },
          body: { name: v.name.trim(), email: v.email.trim() },
        }),
      ),
    invalidate: [vk.portalUsers(vendorId)],
    success: t('vd.invited'),
    onDone: (r) => setInvite(r.invite),
  });
  if (invite)
    return (
      <FormDialog open title={t('vd.invitedTitle')} submitLabel={t('action.close')} onClose={onClose} onSubmit={onClose}>
        <p>{t('vd.invitedBody', { email: v.email })}</p>
        <SecretOnce label={t('vd.inviteLink')} value={`${window.location.origin}/vendor?invite=${invite}`} note={t('vd.inviteOnce')} />
      </FormDialog>
    );
  return (
    <FormDialog
      open
      title={t('vd.invitePerson')}
      description={t('vd.invitePersonIntro')}
      submitLabel={t('vd.sendInvite')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => v.name.trim() && v.email.includes('@') && m.mutate(undefined)}
    >
      <TextField label={t('vd.personName')} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <TextField label={t('vd.email')} type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
    </FormDialog>
  );
}

function LinkRisk({ vendorId, onClose }: { vendorId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [riskId, setRisk] = useState('');
  const risks = useQuery({
    queryKey: ['risks', 'pick', q],
    enabled: q.trim().length >= 2,
    queryFn: () => fetchRisks({ q: q.trim(), sort: 'riskNo', order: 'asc' }, undefined, 20),
  });
  const options = (risks.data?.items ?? []).map((r) => ({
    value: r.id,
    label: `${r.riskNo} ${r.title}`,
  }));
  const m = useApiMutation({
    fn: async () =>
      data(
        await api.PUT('/v1/vendors/{id}/risks', {
          params: { path: { id: vendorId } },
          body: { riskId, linked: true },
        }),
      ),
    invalidate: [vk.vendor(vendorId), rk.risks],
    success: t('vd.riskLinked'),
    onDone: onClose,
  });
  return (
    <FormDialog
      open
      title={t('vd.linkRisk')}
      description={t('vd.linkRiskIntro')}
      submitLabel={t('ctl.link')}
      busy={m.isPending}
      error={m.formError}
      onClose={onClose}
      onSubmit={() => riskId && m.mutate(undefined)}
    >
      <TextField label={t('ev.find')} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      <SelectField
        label={t('risk.risk')}
        required
        placeholder={q.trim().length < 2 ? t('ctl.typeToFind') : options.length ? t('field.choose') : t('ctl.noRiskFound')}
        options={options}
        value={riskId}
        onChange={(e) => setRisk(e.target.value)}
      />
    </FormDialog>
  );
}

/** UTP-03 and UTP-07: one vendor, why it has its tier, and everything held about it. */
export function VendorPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const d = useVendor(id);
  const units = useOrgTree();
  const names = usePeopleNames([d.data?.ownerId]);
  const [dialog, setDialog] = useState<'edit' | 'service' | 'contract' | 'assess' | 'invite' | 'risk' | null>(null);
  const [service, setService] = useState<VendorService | undefined>();
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  const v = d.data;
  const canChange = perms.canAt('VENDOR', 'CHANGE', v.orgUnitId);
  const canAssess = perms.canAt('VENDOR', 'ASSESS', v.orgUnitId);
  const open = v.assessments.find((a) => ['draft', 'sent', 'submitted', 'in_review'].includes(a.status));

  return (
    <>
      <PageHeader
        back={<Link to="/vendors">{t('vd.nav.vendors')}</Link>}
        title={v.name}
        intro={
          <>
            <span className="num">{v.vendorNo}</span> · {byId(units.data).get(v.orgUnitId)?.name ?? ''} · {t('vd.ownedBy', { name: names(v.ownerId) })} · {t(`vd.status.${v.status}`)}
          </>
        }
        actions={
          <>
            {canChange && <Button onClick={() => setDialog('edit')}>{t('vd.editVendor')}</Button>}
            {canAssess && !open && (
              <Button variant="primary" onClick={() => setDialog('assess')}>
                {t('vd.startAssessment')}
              </Button>
            )}
            {open && (
              <Link className="btn btn--primary" to={`/vendors/assessments/${open.id}`}>
                {t('vd.openAssessment', { no: open.assessmentNo })}
              </Link>
            )}
          </>
        }
      />

      <div className="assess">
        <section className="panel" aria-labelledby="tier-h">
          <h2 id="tier-h" className="panel__title">
            {t('vd.whyTier')}
          </h2>
          <p
            style={{
              display: 'flex',
              gap: 12,
              alignItems: 'center',
              flexWrap: 'wrap',
            }}
          >
            <TierChip tier={v.effectiveTier} />
            <span className="muted">{t('vd.points', { count: v.tierBasis?.points ?? 0 })}</span>
          </p>
          {v.tierOverride ? (
            <Banner>
              {t('vd.overrideNote', {
                computed: t(`vd.tier.${v.tier ?? 'low'}`),
                reason: v.tierOverrideReason ?? '',
              })}
            </Banner>
          ) : null}
          {(v.tierBasis?.basis.length ?? 0) === 0 ? (
            <p className="muted">{t('vd.noBasis')}</p>
          ) : (
            <ul className="plain rows">
              {v.tierBasis!.basis.map((b) => (
                <li key={b.factor}>
                  <span>{b.factor}</span>
                  <span className="num">+{b.points}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="field__hint">{t('vd.tierRule')}</p>
        </section>
        <div className="stack">
          <Facts
            items={[
              [t('vd.residual'), <TierChip key="r" tier={v.residualRating} />],
              [t('vd.lastAssessed'), v.lastAssessedOn ? f.date(v.lastAssessedOn) : t('vd.neverAssessed')],
              [t('vd.nextReview'), v.nextReviewOn ? f.date(v.nextReviewOn) : '—'],
              [t('vd.annualSpend'), v.annualSpend ? f.inr(Number(v.annualSpend)) : '—'],
              [t('vd.country'), v.country],
              [
                t('vd.website'),
                v.website ? (
                  <a key="w" href={v.website} target="_blank" rel="noreferrer noopener">
                    {v.website}
                  </a>
                ) : (
                  '—'
                ),
              ],
            ]}
          />
        </div>
      </div>

      <Tabs
        label={t('vd.vendorTabs')}
        tabs={[
          {
            id: 'services',
            label: t('vd.servicesN', { count: v.services.length }),
            content: (
              <Section
                title={t('vd.services')}
                actions={
                  canChange && (
                    <Button
                      size="small"
                      onClick={() => {
                        setService(undefined);
                        setDialog('service');
                      }}
                    >
                      {t('vd.addService')}
                    </Button>
                  )
                }
              >
                {v.services.length === 0 ? (
                  <p className="muted">{t('vd.noServices')}</p>
                ) : (
                  <ul className="plain rows">
                    {v.services.map((s) => (
                      <li key={s.id}>
                        <span>
                          <b>{s.name}</b>
                          {!s.active && ` · ${t('vd.inactive')}`}
                          <span className="t__sub">
                            {[
                              t(`vd.data.${s.dataAccess}`),
                              t('vd.heldIn', { c: s.dataLocation }),
                              s.materialOutsourcing && t('vd.materialOutsourcing'),
                              s.itService && t('vd.itService'),
                              s.cloud && t('vd.cloud'),
                              s.customerFacing && t('vd.customerFacing'),
                              t(`vd.subst.${s.substitutability}`),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                        {canChange && (
                          <Button
                            size="small"
                            variant="quiet"
                            aria-label={t('vd.editServiceNamed', {
                              name: s.name,
                            })}
                            onClick={() => {
                              setService(s);
                              setDialog('service');
                            }}
                          >
                            {t('vd.edit')}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            ),
          },
          {
            id: 'contracts',
            label: t('vd.contractsN', { count: v.contracts.length }),
            content: (
              <Section
                title={t('vd.contracts')}
                actions={
                  canChange && (
                    <Button size="small" onClick={() => setDialog('contract')}>
                      {t('vd.newContract')}
                    </Button>
                  )
                }
              >
                {v.contracts.length === 0 ? (
                  <p className="muted">{t('vd.noContracts')}</p>
                ) : (
                  <ul className="plain rows">
                    {v.contracts.map((c) => (
                      <li key={c.id}>
                        <span>
                          <Link to={`/vendors/contracts/${c.id}`} style={{ fontWeight: 600 }}>
                            {c.title}
                          </Link>
                          <span className="t__sub">
                            <span className="num">{c.contractNo}</span> · {f.date(c.startDate)} – {c.endDate ? f.date(c.endDate) : t('vd.noEnd')} · {t(`vd.contractStatus.${c.status}`)}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            ),
          },
          {
            id: 'assessments',
            label: t('vd.assessmentsN', { count: v.assessments.length }),
            content: (
              <Section title={t('vd.assessments')}>
                {v.assessments.length === 0 ? (
                  <p className="muted">{t('vd.noAssessments')}</p>
                ) : (
                  <ul className="plain rows">
                    {v.assessments.map((a) => (
                      <li key={a.id}>
                        <span>
                          <Link to={`/vendors/assessments/${a.id}`} style={{ fontWeight: 600 }}>
                            {a.assessmentNo}
                          </Link>
                          <span className="t__sub">
                            {t(`vd.aStatus.${a.status}`)} · {t('vd.dueOn', { date: f.date(a.dueDate) })}
                            {a.score !== null && ` · ${t('vd.scoreOf', { score: Math.round(Number(a.score)) })}`}
                          </span>
                        </span>
                        {a.residualRating && <TierChip tier={a.residualRating} />}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            ),
          },
          {
            id: 'signals',
            label: t('vd.monitoring'),
            content: <SignalsPanel vendor={v} canChange={canChange} />,
          },
          {
            id: 'people',
            label: t('vd.portalPeople'),
            content: <PortalPeople vendorId={v.id} canAssess={canAssess} onInvite={() => setDialog('invite')} />,
          },
          {
            id: 'risks',
            label: t('vd.risksN', { count: v.risks.length }),
            content: (
              <Section
                title={t('vd.linkedRisks')}
                actions={
                  canChange && (
                    <Button size="small" onClick={() => setDialog('risk')}>
                      {t('vd.linkRisk')}
                    </Button>
                  )
                }
              >
                {v.risks.length === 0 ? (
                  <p className="muted">{t('vd.noRisks')}</p>
                ) : (
                  <ul className="plain rows">
                    {v.risks.map((r) => (
                      <li key={r.id}>
                        <span>
                          <span className="num muted">{r.riskNo}</span> <Link to={`/risks/${r.id}`}>{r.title}</Link>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            ),
          },
        ]}
      />

      {dialog === 'edit' && <VendorDialog vendor={v} onClose={() => setDialog(null)} />}
      {dialog === 'service' && <ServiceDialog vendorId={v.id} service={service} onClose={() => setDialog(null)} />}
      {dialog === 'contract' && <ContractDialog vendor={v} onClose={() => setDialog(null)} />}
      {dialog === 'assess' && <StartAssessment vendor={v} onClose={() => setDialog(null)} />}
      {dialog === 'invite' && <InvitePerson vendorId={v.id} onClose={() => setDialog(null)} />}
      {dialog === 'risk' && <LinkRisk vendorId={v.id} onClose={() => setDialog(null)} />}
    </>
  );
}

function SignalsPanel({ vendor, canChange }: { vendor: VendorDetail; canChange: boolean }) {
  const { t } = useTranslation();
  const f = useFormat();
  const s = useSignals(vendor.id);
  const ack = useApiMutation({
    fn: async (signalId: string) =>
      data(
        await api.POST('/v1/vendors/{id}/signals/{signalId}/acknowledge', {
          params: { path: { id: vendor.id, signalId } },
        }),
      ),
    invalidate: [vk.signals(vendor.id)],
    success: t('vd.acknowledged'),
  });
  return (
    <Section title={t('vd.monitoring')}>
      <p className="field__hint">{t('vd.monitoringIntro')}</p>
      {ack.formError && <Banner tone="critical">{ack.formError}</Banner>}
      {s.isPending ? (
        <Loading lines={2} />
      ) : s.isError ? (
        <ErrorState error={s.error} onRetry={() => void s.refetch()} />
      ) : s.data.length === 0 ? (
        <p className="muted">{t('vd.noSignals')}</p>
      ) : (
        <ul className="plain rows">
          {s.data.map((x) => (
            <li key={x.id}>
              <span>
                <b>{x.title}</b>
                <span className="t__sub">
                  {t(`vd.signal.${x.kind}`)} · {x.source}
                  {x.score !== null && ` · ${t('vd.signalScore', { score: x.score })}`} · {f.dateTime(x.observedAt)}
                  {x.url && (
                    <>
                      {' · '}
                      <a href={x.url} target="_blank" rel="noreferrer noopener">
                        {t('vd.source')}
                      </a>
                    </>
                  )}
                  {x.acknowledgedAt && ` · ${t('vd.ackedOn', { date: f.date(x.acknowledgedAt) })}`}
                </span>
              </span>
              <SeverityChip band={x.severity === 'info' ? null : x.severity.toUpperCase()} label={t(`ev.sev.${x.severity === 'info' ? 'low' : x.severity}`)} />
              {canChange && !x.acknowledgedAt && (
                <Button size="small" variant="quiet" busy={ack.isPending && ack.variables === x.id} aria-label={t('vd.acknowledgeNamed', { title: x.title })} onClick={() => ack.mutate(x.id)}>
                  {t('vd.acknowledge')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function PortalPeople({ vendorId, canAssess, onInvite }: { vendorId: string; canAssess: boolean; onInvite: () => void }) {
  const { t } = useTranslation();
  const f = useFormat();
  const users = usePortalUsers(vendorId, canAssess);
  const disable = useApiMutation({
    fn: async (userId: string) =>
      data(
        await api.DELETE('/v1/vendors/{id}/portal-users/{userId}', {
          params: { path: { id: vendorId, userId } },
        }),
      ),
    invalidate: [vk.portalUsers(vendorId)],
    success: t('vd.disabled'),
  });
  if (!canAssess) return <p className="muted">{t('vd.portalPeopleRole')}</p>;
  return (
    <Section
      title={t('vd.portalPeople')}
      actions={
        <Button size="small" onClick={onInvite}>
          {t('vd.invitePerson')}
        </Button>
      }
    >
      <p className="field__hint">{t('vd.portalIntro')}</p>
      {users.isPending ? (
        <Loading lines={2} />
      ) : users.isError ? (
        <ErrorState error={users.error} />
      ) : users.data.length === 0 ? (
        <p className="muted">{t('vd.noPortalPeople')}</p>
      ) : (
        <ul className="plain rows">
          {users.data.map((u) => (
            <li key={u.id}>
              <span>
                <b>{u.name}</b>
                <span className="t__sub">
                  {u.email} · {t(`vd.portalStatus.${u.status}`)}
                  {u.lastSignInAt && ` · ${t('vd.lastSignIn', { date: f.dateTime(u.lastSignInAt) })}`}
                </span>
              </span>
              {u.status !== 'disabled' && (
                <Button size="small" variant="quiet" aria-label={t('vd.disableNamed', { name: u.name })} onClick={() => disable.mutate(u.id)}>
                  {t('vd.disable')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** UTP-03: a contract against the outsourcing directions, with its subcontractors. */
export function ContractPage() {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const f = useFormat();
  const perms = usePermissions();
  const me = useMe();
  const c = useContract(id);
  const vendor = useVendor(c.data?.vendorId ?? '');
  const [dialog, setDialog] = useState<'edit' | 'sub' | null>(null);
  const [sub, setSub] = useState({ name: '', service: '', country: 'IN' });
  const decide = useApiMutation({
    fn: async (x: { subId: string; decision: 'approved' | 'rejected' | 'removed' }) =>
      data(
        await api.POST('/v1/contracts/{id}/subcontractors/{subId}/decision', {
          params: { path: { id, subId: x.subId } },
          body: { decision: x.decision },
        }),
      ),
    invalidate: [vk.contract(id), vk.register],
    success: t('vd.subDecided'),
  });
  const propose = useApiMutation({
    fn: async () =>
      data(
        await api.POST('/v1/contracts/{id}/subcontractors', {
          params: { path: { id } },
          body: {
            name: sub.name.trim(),
            service: sub.service.trim(),
            country: sub.country.trim().toUpperCase(),
          },
        }),
      ),
    invalidate: [vk.contract(id), vk.register],
    success: t('vd.subProposed'),
    onDone: () => {
      setDialog(null);
      setSub({ name: '', service: '', country: 'IN' });
    },
  });
  if (c.isPending || (c.data && vendor.isPending)) return <Loading />;
  if (c.isError) return <ErrorState error={c.error} onRetry={() => void c.refetch()} />;
  if (vendor.isError) return <ErrorState error={vendor.error} />;
  const x = c.data;
  const v = vendor.data!;
  const canChange = perms.canAt('VENDOR', 'CHANGE', v.orgUnitId);
  const yes = (b: boolean) => (b ? t('field.yes') : t('vd.no'));
  // Days until the renewal notice window opens: the owner is reminded on that day.
  const noticeOn = x.endDate ? new Date(Date.parse(x.endDate) - x.renewalNoticeDays * 864e5).toISOString().slice(0, 10) : null;
  return (
    <>
      <PageHeader
        back={<Link to={`/vendors/${v.id}`}>{v.name}</Link>}
        title={x.title}
        intro={
          <>
            <span className="num">{x.contractNo}</span> · {t(`vd.contractStatus.${x.status}`)} · {f.date(x.startDate)} – {x.endDate ? f.date(x.endDate) : t('vd.noEnd')}
          </>
        }
        actions={canChange && <Button onClick={() => setDialog('edit')}>{t('vd.editContract')}</Button>}
      />
      {x.gaps.length > 0 ? (
        <Banner tone="critical">
          {t('vd.gapsLead', { count: x.gaps.length })}
          <ul style={{ margin: '6px 0 0' }}>
            {x.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </Banner>
      ) : (
        <p className="muted">{t('vd.noGaps')}</p>
      )}
      <div className="assess" style={{ marginTop: 16 }}>
        <Facts
          items={[
            [t('vd.clause.auditRights'), yes(x.auditRights)],
            [t('vd.clause.regulatorAccess'), yes(x.regulatorAccess)],
            [t('vd.clause.dataLocalisation'), yes(x.dataLocalisation)],
            [t('vd.clause.subcontracting'), yes(x.subcontractingNeedsApproval)],
            [t('vd.breachNotice'), x.breachNoticeHours ? t('vd.hours', { count: x.breachNoticeHours }) : '—'],
            [t('vd.exitTested'), x.exitPlanTestedOn ? f.date(x.exitPlanTestedOn) : t('vd.notTested')],
          ]}
        />
        <Facts
          items={[
            [t('vd.annualValue'), x.annualValue ? f.inr(Number(x.annualValue)) : '—'],
            [t('vd.renewalNotice'), t('vd.days', { count: x.renewalNoticeDays })],
            [t('vd.reminderOn'), noticeOn ? f.date(noticeOn) : '—'],
            [
              t('vd.coversServices'),
              v.services
                .filter((s) => x.serviceIds.includes(s.id))
                .map((s) => s.name)
                .join(', ') || '—',
            ],
          ]}
        />
      </div>
      {x.exitPlan && (
        <Section title={t('vd.exitPlan')}>
          <p className="prose">{x.exitPlan}</p>
        </Section>
      )}
      {x.slas.length > 0 && (
        <Section title={t('vd.slas')}>
          <ul className="plain rows">
            {x.slas.map((s) => (
              <li key={s.metric}>
                <span>
                  <b>{s.metric}</b>
                  {s.penalty && <span className="t__sub">{s.penalty}</span>}
                </span>
                <span>{s.target}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section
        title={t('vd.subcontractors')}
        actions={
          canChange && (
            <Button size="small" onClick={() => setDialog('sub')}>
              {t('vd.proposeSub')}
            </Button>
          )
        }
      >
        {decide.formError && <Banner tone="critical">{decide.formError}</Banner>}
        {x.subcontractingNeedsApproval && <p className="field__hint">{t('vd.subApprovalRule')}</p>}
        {x.subcontractors.length === 0 ? (
          <p className="muted">{t('vd.noSubs')}</p>
        ) : (
          <ul className="plain rows">
            {x.subcontractors.map((s) => (
              <li key={s.id}>
                <span>
                  <b>{s.name}</b> ({s.country})
                  <span className="t__sub">
                    {s.service} · {t(`vd.subStatus.${s.status}`)}
                  </span>
                </span>
                {canChange && s.status === 'proposed' && (
                  <span style={{ display: 'flex', gap: 8 }}>
                    <Button size="small" variant="quiet" aria-label={t('vd.rejectNamed', { name: s.name })} onClick={() => decide.mutate({ subId: s.id, decision: 'rejected' })}>
                      {t('vd.reject')}
                    </Button>
                    <Button size="small" variant="primary" aria-label={t('vd.approveNamed', { name: s.name })} onClick={() => decide.mutate({ subId: s.id, decision: 'approved' })}>
                      {t('vd.approve')}
                    </Button>
                  </span>
                )}
                {canChange && s.status === 'approved' && (
                  <Button size="small" variant="quiet" aria-label={t('vd.removeNamed', { name: s.name })} onClick={() => decide.mutate({ subId: s.id, decision: 'removed' })}>
                    {t('vd.remove')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {me.data && x.subcontractors.some((s) => s.status === 'proposed') && <p className="field__hint">{t('vd.subNotSelf')}</p>}
      </Section>
      {dialog === 'edit' && <ContractDialog vendor={v} contract={x} onClose={() => setDialog(null)} />}
      {dialog === 'sub' && (
        <FormDialog
          open
          title={t('vd.proposeSub')}
          description={x.subcontractingNeedsApproval ? t('vd.subNeedsApproval') : t('vd.subRecorded')}
          submitLabel={t('vd.proposeSub')}
          busy={propose.isPending}
          error={propose.formError}
          onClose={() => setDialog(null)}
          onSubmit={() => sub.name.trim().length >= 2 && sub.service.trim().length >= 2 && propose.mutate(undefined)}
        >
          <TextField label={t('vd.subName')} required value={sub.name} onChange={(e) => setSub({ ...sub, name: e.target.value })} />
          <TextField label={t('vd.subService')} required value={sub.service} onChange={(e) => setSub({ ...sub, service: e.target.value })} />
          <TextField label={t('vd.country')} required maxLength={2} value={sub.country} onChange={(e) => setSub({ ...sub, country: e.target.value })} hint={t('vd.countryHint')} />
        </FormDialog>
      )}
    </>
  );
}

/** UTP-07: the register RBI-regulated entities keep and review half-yearly. */
export function RegisterPage() {
  const { t } = useTranslation();
  const f = useFormat();
  const r = useOutsourcingRegister();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const yn = (b: boolean | null) => (b === null ? <span className="muted">{t('vd.noContract')}</span> : b ? t('field.yes') : <b className="tag-late">{t('vd.no')}</b>);
  return (
    <>
      <PageHeader
        title={t('vd.registerTitle')}
        intro={t('vd.registerIntro')}
        actions={
          <Button
            busy={busy}
            onClick={async () => {
              setBusy(true);
              setProblem('');
              try {
                await downloadFile('/v1/vendors/outsourcing-register.xlsx', `outsourcing-register-${today()}.xlsx`);
              } catch (e) {
                setProblem((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('vd.downloadXlsx')}
          </Button>
        }
      />
      {problem && <Banner tone="critical">{problem}</Banner>}
      {r.isPending ? (
        <Loading />
      ) : r.isError ? (
        <ErrorState error={r.error} onRetry={() => void r.refetch()} />
      ) : r.data.length === 0 ? (
        <Empty title={t('vd.registerEmpty')} body={t('vd.registerEmptyBody')} />
      ) : (
        <>
          <div className="stats" style={{ marginBottom: 16 }}>
            <Stat value={r.data.length} label={t('vd.materialServices')} />
            <Stat value={r.data.filter((x) => !x.contractNo).length} label={t('vd.withoutContract')} tone={r.data.some((x) => !x.contractNo) ? 'high' : undefined} />
            <Stat
              value={r.data.filter((x) => x.contractNo && (!x.auditRights || !x.regulatorAccess || !x.exitPlan)).length}
              label={t('vd.withClauseGaps')}
              tone={r.data.some((x) => x.contractNo && (!x.auditRights || !x.regulatorAccess || !x.exitPlan)) ? 'high' : undefined}
            />
            <Stat value={r.data.filter((x) => x.nextReviewOn && x.nextReviewOn < today()).length} label={t('vd.reviewOverdue')} />
          </div>
          <div className="table-wrap">
            <table className="t">
              <caption className="visually-hidden">{t('vd.registerTitle')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('vd.vendorAndService')}</th>
                  <th scope="col">{t('vd.tierLabel')}</th>
                  <th scope="col">{t('vd.contract')}</th>
                  <th scope="col">{t('vd.clause.auditShort')}</th>
                  <th scope="col">{t('vd.clause.regulatorShort')}</th>
                  <th scope="col">{t('vd.clause.dataShort')}</th>
                  <th scope="col">{t('vd.exitPlan')}</th>
                  <th scope="col">{t('vd.nextReview')}</th>
                </tr>
              </thead>
              <tbody>
                {r.data.map((x) => (
                  <tr key={`${x.vendorNo}-${x.service}`}>
                    <td>
                      <b>{x.vendor}</b>
                      <span className="t__sub">
                        {x.service} · {t(`vd.data.${x.dataAccess}`)} · {t('vd.heldIn', { c: x.dataLocation })}
                        {x.subcontractors && ` · ${t('vd.subsList', { list: x.subcontractors })}`}
                      </span>
                    </td>
                    <td>
                      <TierChip tier={x.tier} />
                    </td>
                    <td>
                      {x.contractNo ? <span className="num">{x.contractNo}</span> : <b className="tag-late">{t('vd.noContract')}</b>}
                      {x.endDate && <span className="t__sub">{t('vd.endsOn', { date: f.date(x.endDate) })}</span>}
                    </td>
                    <td>{yn(x.auditRights)}</td>
                    <td>{yn(x.regulatorAccess)}</td>
                    <td>{yn(x.dataLocalisation)}</td>
                    <td>
                      {x.contractNo ? (
                        x.exitPlan ? (
                          x.exitPlanTestedOn ? (
                            t('vd.testedOn', {
                              date: f.date(x.exitPlanTestedOn),
                            })
                          ) : (
                            t('vd.notTested')
                          )
                        ) : (
                          <b className="tag-late">{t('vd.no')}</b>
                        )
                      ) : (
                        <span className="muted">{t('vd.noContract')}</span>
                      )}
                    </td>
                    <td>{x.nextReviewOn ? f.date(x.nextReviewOn) : <span className="muted">{t('vd.neverAssessed')}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="field__hint">{t('vd.registerFoot')}</p>
        </>
      )}
    </>
  );
}
