import { describe, expect, it } from 'vitest';
import { coverageStatus } from './compliance.service.js';

describe('coverageStatus', () => {
  it('needs an effective full-coverage control to call a requirement covered', () => {
    expect(coverageStatus(true, [{ coverage: 'full', effectiveness: 'effective' }])).toBe('covered');
    expect(coverageStatus(true, [{ coverage: 'full', effectiveness: 'not_rated' }])).toBe('covered_untested');
    expect(coverageStatus(true, [{ coverage: 'partial', effectiveness: 'effective' }])).toBe('partial');
    expect(coverageStatus(true, [{ coverage: 'full', effectiveness: 'partially_effective' }])).toBe('partial');
    expect(coverageStatus(true, [{ coverage: 'full', effectiveness: 'ineffective' }])).toBe('gap');
    expect(coverageStatus(true, [])).toBe('gap');
    expect(coverageStatus(false, [])).toBe('not_applicable');
  });
});
