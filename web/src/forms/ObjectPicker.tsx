import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, data } from '../api/client';
import { useFrameworks, useRequirements } from '../api/control-queries';
import type { Asset, Control, Process, Vendor } from '../api/models';
import { fetchRisks } from '../api/risk-queries';
import { SelectField, TextField } from '../ui/Field';

const usePickList = <T,>(path: '/v1/controls' | '/v1/processes' | '/v1/vendors' | '/v1/assets', enabled: boolean) =>
  useQuery({ queryKey: ['pick', path], enabled, queryFn: async () => data<T[]>(await api.GET(path)) });

export type PickType = 'RISK' | 'CONTROL' | 'PROCESS' | 'VENDOR' | 'ASSET' | 'REQUIREMENT';
export interface Picked {
  type: PickType;
  id: string;
}

/**
 * Choose a record of one of several kinds: the kind first, then the record. Risks are searched by
 * name or number; other kinds are listed. Each list loads only when its kind is chosen, so a person
 * is never asked for data their role can't read.
 */
export function ObjectPicker({ types, value, onChange }: { types: PickType[]; value: Picked; onChange: (v: Picked) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [framework, setFramework] = useState('');
  const is = (k: PickType) => value.type === k;
  const risks = useQuery({
    queryKey: ['risks', 'pick', q],
    enabled: is('RISK') && q.trim().length >= 2,
    queryFn: () => fetchRisks({ q: q.trim(), sort: 'riskNo', order: 'asc' }, undefined, 20),
  });
  const controls = usePickList<Control>('/v1/controls', is('CONTROL'));
  const processes = usePickList<Process>('/v1/processes', is('PROCESS'));
  const vendors = usePickList<Vendor>('/v1/vendors', is('VENDOR'));
  const assets = usePickList<Asset>('/v1/assets', is('ASSET'));
  const frameworks = useFrameworks(is('REQUIREMENT'));
  const reqs = useRequirements(is('REQUIREMENT') ? framework || undefined : undefined);
  const parents = new Set((reqs.data ?? []).map((r) => r.parentId));

  const options = is('RISK')
    ? (risks.data?.items ?? []).map((r) => ({ value: r.id, label: `${r.riskNo} ${r.title}` }))
    : is('CONTROL')
      ? (controls.data ?? []).map((c) => ({ value: c.id, label: `${c.controlNo} ${c.title}` }))
      : is('PROCESS')
        ? (processes.data ?? []).map((p) => ({ value: p.id, label: `${p.processNo} ${p.name}` }))
        : is('VENDOR')
          ? (vendors.data ?? []).map((v) => ({ value: v.id, label: `${v.vendorNo} ${v.name}` }))
          : is('ASSET')
            ? (assets.data ?? []).map((a) => ({ value: a.id, label: `${a.assetNo} ${a.name}` }))
            : (reqs.data ?? []).filter((r) => !parents.has(r.id)).map((r) => ({ value: r.id, label: `${r.ref} ${r.title}` }));
  const waiting = is('RISK') ? q.trim().length < 2 : is('REQUIREMENT') && !framework;
  return (
    <>
      {types.length > 1 && (
        <SelectField
          label={t('pick.kind')}
          required
          options={types.map((k) => ({ value: k, label: t(`pick.type.${k}`) }))}
          value={value.type}
          onChange={(e) => onChange({ type: e.target.value as PickType, id: '' })}
        />
      )}
      {is('RISK') && <TextField label={t('pick.findRisk')} type="search" value={q} onChange={(e) => setQ(e.target.value)} hint={t('pick.findRiskHint')} />}
      {is('REQUIREMENT') && (
        <SelectField
          label={t('pick.framework')}
          required
          placeholder={t('field.choose')}
          options={(frameworks.data ?? []).map((f) => ({ value: f.id, label: f.name }))}
          value={framework}
          onChange={(e) => {
            setFramework(e.target.value);
            onChange({ ...value, id: '' });
          }}
        />
      )}
      <SelectField
        label={t(`pick.type.${value.type}`)}
        required
        placeholder={waiting ? (is('RISK') ? t('pick.typeToFind') : t('pick.chooseFramework')) : options.length ? t('field.choose') : t('pick.noneFound')}
        options={options}
        value={value.id}
        onChange={(e) => onChange({ ...value, id: e.target.value })}
      />
    </>
  );
}
