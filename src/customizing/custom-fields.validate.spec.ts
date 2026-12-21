import { describe, expect, it } from 'vitest';
import { validateExt, type FieldDef } from './custom-fields.validate.js';

const defs: FieldDef[] = [
  { key: 'region', label: 'Region', dataType: 'select', required: true, options: ['north', 'south'], active: true },
  { key: 'budget', label: 'Budget', dataType: 'number', required: false, options: [], active: true },
  { key: 'review_on', label: 'Review on', dataType: 'date', required: false, options: [], active: true },
  { key: 'flag', label: 'Flag', dataType: 'boolean', required: false, options: [], active: true },
  { key: 'old', label: 'Old', dataType: 'text', required: true, options: [], active: false },
];

describe('validateExt', () => {
  it('accepts valid values and ignores inactive required fields', () => {
    expect(validateExt(defs, { region: 'north', budget: 12.5, review_on: '2027-01-31', flag: false })).toEqual([]);
  });

  it('reports missing required, wrong types, bad options and unknown keys', () => {
    const errors = validateExt(defs, { budget: '12', review_on: '31/01/2027', flag: 'yes', mystery: 1 });
    expect(errors.map((e) => e.path).sort()).toEqual(['ext.budget', 'ext.flag', 'ext.mystery', 'ext.region', 'ext.review_on']);
    expect(validateExt(defs, { region: 'east' })[0]?.message).toContain('north, south');
  });

  it('rejects values for inactive fields as unknown', () => {
    expect(validateExt(defs, { region: 'south', old: 'x' })).toEqual([{ path: 'ext.old', message: 'Unknown custom field' }]);
  });
});
