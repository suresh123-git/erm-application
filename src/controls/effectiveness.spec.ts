import { describe, expect, it } from 'vitest';
import { controlEffectiveness, riskControlRollup } from './effectiveness.js';

describe('control effectiveness', () => {
  it('takes the weaker of design and operation', () => {
    expect(controlEffectiveness('effective', 'effective')).toBe('effective');
    expect(controlEffectiveness('effective', 'ineffective')).toBe('ineffective');
    expect(controlEffectiveness('ineffective', 'effective')).toBe('ineffective');
    expect(controlEffectiveness('effective', 'not_tested')).toBe('partially_effective');
    expect(controlEffectiveness('partially_effective', 'effective')).toBe('partially_effective');
    expect(controlEffectiveness('not_rated', 'not_tested')).toBe('not_rated');
  });

  it('rolls up per risk, with failed key controls dominating', () => {
    expect(riskControlRollup([])).toBe('not_rated');
    expect(riskControlRollup([{ keyControl: true, effectiveness: 'ineffective' }, { keyControl: false, effectiveness: 'effective' }])).toBe('ineffective');
    expect(riskControlRollup([{ keyControl: false, effectiveness: 'ineffective' }, { keyControl: true, effectiveness: 'effective' }])).toBe('partially_effective');
    expect(riskControlRollup([{ keyControl: true, effectiveness: 'effective' }])).toBe('effective');
  });
});
