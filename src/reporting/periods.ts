/**
 * Reporting periods follow the tenant's fiscal year (tenant.fiscal_year_start_month).
 * "2026-FY" is the fiscal year that starts in 2026: with an April start, 1 Apr 2026 to 31 Mar 2027
 * (FY 2026-27). Q1..Q4 and H1/H2 count from the fiscal start. With a January start, periods are calendar.
 */
export function periodRange(period: string, fyStartMonth = 1): { from: string; to: string } {
  const m = /^(\d{4})-(Q[1-4]|H[12]|FY)$/.exec(period);
  if (!m) throw new Error(`invalid period ${period}`);
  if (!Number.isInteger(fyStartMonth) || fyStartMonth < 1 || fyStartMonth > 12) throw new Error('invalid fiscal start month');
  const y = Number(m[1]);
  const p = m[2]!;
  const [offset, months] = p === 'FY' ? [0, 12] : p.startsWith('H') ? [p === 'H1' ? 0 : 6, 6] : [(Number(p[1]) - 1) * 3, 3];
  const start = fyStartMonth - 1 + offset; // months from January of year y
  const from = new Date(Date.UTC(y, start, 1));
  const to = new Date(Date.UTC(y, start + months, 0));
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** The fiscal quarter and year containing a date (YYYY-MM-DD, in the tenant's time zone). */
export function periodOf(date: string, fyStartMonth = 1): { quarter: string; half: string; year: string } {
  const [y, mo] = date.split('-').map(Number) as [number, number];
  const monthsIn = (mo - fyStartMonth + 12) % 12;
  const fyYear = mo >= fyStartMonth ? y : y - 1;
  return { quarter: `${fyYear}-Q${Math.floor(monthsIn / 3) + 1}`, half: `${fyYear}-H${monthsIn < 6 ? 1 : 2}`, year: `${fyYear}-FY` };
}
