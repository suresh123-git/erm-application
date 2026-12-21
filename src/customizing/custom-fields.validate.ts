export type FieldType = 'text' | 'number' | 'date' | 'boolean' | 'select';

export interface FieldDef {
  key: string;
  label: string;
  dataType: FieldType;
  required: boolean;
  options: string[];
  active: boolean;
}

export interface FieldError {
  path: string;
  message: string;
}

/**
 * Validates a record's `ext` object against the tenant's custom field definitions.
 * Unknown keys are rejected so nothing unvalidated is stored.
 */
export function validateExt(defs: FieldDef[], ext: Record<string, unknown> | null | undefined): FieldError[] {
  const errors: FieldError[] = [];
  const value = ext ?? {};
  const active = new Map(defs.filter((d) => d.active).map((d) => [d.key, d]));
  for (const key of Object.keys(value)) {
    if (!active.has(key)) errors.push({ path: `ext.${key}`, message: 'Unknown custom field' });
  }
  for (const d of active.values()) {
    const v = value[d.key];
    if (v === undefined || v === null || v === '') {
      if (d.required) errors.push({ path: `ext.${d.key}`, message: `${d.label} is required` });
      continue;
    }
    const bad = (m: string) => errors.push({ path: `ext.${d.key}`, message: m });
    switch (d.dataType) {
      case 'text':
        if (typeof v !== 'string' || v.length > 4000) bad('Must be text up to 4000 characters');
        break;
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) bad('Must be a number');
        break;
      case 'boolean':
        if (typeof v !== 'boolean') bad('Must be true or false');
        break;
      case 'date':
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) bad('Must be a date (YYYY-MM-DD)');
        break;
      case 'select':
        if (typeof v !== 'string' || !d.options.includes(v)) bad(`Must be one of: ${d.options.join(', ')}`);
        break;
    }
  }
  return errors;
}
