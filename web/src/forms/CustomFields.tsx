import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { CustomFieldDef } from '../api/models';
import { useCustomFields } from '../api/queries';
import { CheckboxField, SelectField, TextField } from '../ui/Field';
import { Loading } from '../ui/States';

export type ExtValues = Record<string, string | number | boolean | null>;

/** Client-side check mirroring the server's validateExt, so people see mistakes before saving. The server stays the judge. */
export function validateExt(defs: CustomFieldDef[], values: ExtValues, t: TFunction): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const d of defs) {
    const v = values[d.key];
    const blank = v === undefined || v === null || v === '';
    if (d.required && blank && d.dataType !== 'boolean') errors[d.key] = t('field.required', { label: d.label.toLowerCase() });
    else if (!blank && d.dataType === 'number' && !Number.isFinite(Number(v))) errors[d.key] = t('field.number', { label: d.label });
  }
  return errors;
}

/** Converts form strings to the types the API stores in `ext`. */
export function toExt(defs: CustomFieldDef[], values: ExtValues): ExtValues {
  const out: ExtValues = {};
  for (const d of defs) {
    const v = values[d.key];
    if (v === undefined || v === '') continue;
    out[d.key] = d.dataType === 'number' ? Number(v) : v;
  }
  return out;
}

/**
 * Metadata-driven fields (UFN-07): renders a tenant's custom fields for an object type from their definitions,
 * so new fields appear on forms without a release.
 */
export function CustomFields({
  objectType,
  values,
  onChange,
  errors = {},
}: {
  objectType: string;
  values: ExtValues;
  onChange: (next: ExtValues) => void;
  errors?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const defs = useCustomFields(objectType);
  if (defs.isPending) return <Loading lines={2} />;
  if (!defs.data?.length) return null;
  const set = (k: string, v: string | boolean) => onChange({ ...values, [k]: v });

  return (
    <>
      {defs.data.map((d) => {
        const v = values[d.key];
        const common = { key: d.key, label: d.label, required: d.required, error: errors[d.key] ?? errors[`ext.${d.key}`] };
        switch (d.dataType) {
          case 'boolean':
            return <CheckboxField key={d.key} label={d.label} error={common.error} checked={v === true} onChange={(e) => set(d.key, e.target.checked)} />;
          case 'select':
            return (
              <SelectField
                {...common}
                key={d.key}
                placeholder={t('field.choose')}
                options={d.options.map((o) => ({ value: o, label: o }))}
                value={typeof v === 'string' ? v : ''}
                onChange={(e) => set(d.key, e.target.value)}
              />
            );
          case 'number':
            return <TextField {...common} key={d.key} inputMode="decimal" value={v == null ? '' : String(v)} onChange={(e) => set(d.key, e.target.value)} />;
          case 'date':
            return <TextField {...common} key={d.key} type="date" value={typeof v === 'string' ? v : ''} onChange={(e) => set(d.key, e.target.value)} />;
          default:
            return <TextField {...common} key={d.key} value={typeof v === 'string' ? v : ''} maxLength={2000} onChange={(e) => set(d.key, e.target.value)} />;
        }
      })}
    </>
  );
}
