import { describe, expect, it } from 'vitest';
import { makeFormat } from './format';

describe('formatting in the tenant zone', () => {
  const f = makeFormat('Asia/Kolkata');

  it('writes rupees in lakh and crore', () => {
    expect(f.inr(42_000_000)).toBe('₹4.2 cr');
    expect(f.inr(350_000)).toBe('₹3.5 lakh');
    expect(f.inr(12_500)).toBe('₹12,500');
  });

  it('groups numbers the Indian way', () => {
    expect(f.number(12_345_678)).toBe('1,23,45,678');
  });

  it('counts days from today in the tenant zone, not the browser zone', () => {
    // 23 Dec 2026 20:00 UTC is already 24 Dec in India.
    const now = new Date('2026-12-23T20:00:00Z');
    expect(f.daysFromToday('2026-12-24', now)).toBe(0);
    expect(f.daysFromToday('2026-12-20', now)).toBe(-4);
    expect(f.daysFromToday('2026-12-31', now)).toBe(7);
  });

  it('shows date-only values on the day they name', () => {
    expect(f.date('2026-12-12')).toBe('12 Dec 2026');
  });

  it('greets by the tenant hour', () => {
    expect(f.hourOf(new Date('2026-12-23T03:00:00Z'))).toBe(8);
  });
});
