import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { fetchRisks } from '../api/risk-queries';
import { Button } from '../ui/Button';
import { TextField } from '../ui/Field';
import { Loading } from '../ui/States';

export type PickedRisk = { id: string; label: string };

/** Pick a risk by number or title; only risks the person can see are offered. */
export function RiskSearch({
  value,
  onChange,
  error,
  label,
  exclude = [],
}: {
  value: PickedRisk | null;
  onChange: (v: PickedRisk | null) => void;
  error?: string;
  label?: string;
  exclude?: string[];
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const found = useQuery({ queryKey: ['risks', 'pick', q], enabled: q.trim().length >= 2, queryFn: () => fetchRisks({ q: q.trim(), sort: 'riskNo', order: 'asc' }, undefined, 20) });
  if (value)
    return (
      <div className="form-row">
        <p style={{ margin: 0 }}>
          <span className="muted">{label ?? t('qn.risk')}: </span>
          <b>{value.label}</b>
        </p>
        <Button size="small" variant="quiet" onClick={() => onChange(null)}>
          {t('qn.changeRisk')}
        </Button>
      </div>
    );
  const items = (found.data?.items ?? []).filter((r) => !exclude.includes(r.id));
  return (
    <div className="stack">
      <TextField label={label ?? t('qn.findRisk')} type="search" required value={q} onChange={(e) => setQ(e.target.value)} hint={t('qn.findRiskHint')} error={error} />
      {q.trim().length >= 2 &&
        (found.isPending ? (
          <Loading lines={1} />
        ) : items.length === 0 ? (
          <p className="muted small">{t('qn.noRiskMatch')}</p>
        ) : (
          <ul className="plain rows">
            {items.map((r) => (
              <li key={r.id}>
                <Button size="small" variant="quiet" onClick={() => onChange({ id: r.id, label: `${r.riskNo} ${r.title}` })}>
                  {t('qn.useRisk', { risk: `${r.riskNo} ${r.title}` })}
                </Button>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
