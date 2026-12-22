import { describe, expect, it } from 'vitest';
import { periodOf, periodRange } from './periods.js';
import { toCell, toPdf, toXlsx } from './render.js';

describe('reporting periods', () => {
  it('maps quarters, halves and years to calendar ranges', () => {
    expect(periodRange('2026-Q1')).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(periodRange('2024-Q1').to).toBe('2024-03-31');
    expect(periodRange('2026-Q4')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange('2026-H2')).toEqual({ from: '2026-07-01', to: '2026-12-31' });
    expect(periodRange('2028-FY')).toEqual({ from: '2028-01-01', to: '2028-12-31' });
    expect(() => periodRange('2026-Q5')).toThrow();
  });

  it('follows an April fiscal year (India)', () => {
    expect(periodRange('2026-FY', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(periodRange('2026-Q1', 4)).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(periodRange('2026-Q4', 4)).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(periodRange('2026-H2', 4)).toEqual({ from: '2026-10-01', to: '2027-03-31' });
    expect(periodOf('2026-12-21', 4)).toEqual({ quarter: '2026-Q3', half: '2026-H2', year: '2026-FY' });
    expect(periodOf('2027-02-10', 4)).toEqual({ quarter: '2026-Q4', half: '2026-H2', year: '2026-FY' });
    expect(periodOf('2026-12-21', 1)).toEqual({ quarter: '2026-Q4', half: '2026-H2', year: '2026-FY' });
  });
});

describe('renderers', () => {
  it('writes a real xlsx and neutralises formula injection', async () => {
    const buf = await toXlsx([{ a: '=HYPERLINK("http://x")', b: 3 }], [{ header: 'A', value: (r) => r.a }, { header: 'B', value: (r) => r.b }], 'Test');
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    expect(toCell('=HYPERLINK("http://x")')).toEqual({ value: `'=HYPERLINK("http://x")`, type: String });
    expect(toCell('+44 20')).toMatchObject({ value: "'+44 20" });
    expect(toCell('Plain')).toMatchObject({ value: 'Plain' });
    expect(toCell(3)).toEqual({ value: 3, type: Number });
    expect(toCell(null)).toBeNull();
  });

  it('renders the same PDF bytes for the same input and date', async () => {
    const at = new Date('2026-12-31T00:00:00Z');
    const a = await toPdf('Title', 'Sub', [{ heading: 'H', text: 'Body', table: { headers: ['x', 'y'], rows: [[1, 'two']] } }], at);
    const b = await toPdf('Title', 'Sub', [{ heading: 'H', text: 'Body', table: { headers: ['x', 'y'], rows: [[1, 'two']] } }], at);
    expect(a.subarray(0, 5).toString()).toBe('%PDF-');
    expect(a.equals(b)).toBe(true);
  });
});
