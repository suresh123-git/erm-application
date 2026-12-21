/** Reporting periods are calendar based in B4 (a fiscal-year offset is a later customizing item). */
export function periodRange(period: string): { from: string; to: string } {
  const m = /^(\d{4})-(Q[1-4]|H[12]|FY)$/.exec(period);
  if (!m) throw new Error(`invalid period ${period}`);
  const y = Number(m[1]);
  const p = m[2]!;
  const [startMonth, months] = p === 'FY' ? [1, 12] : p.startsWith('H') ? [p === 'H1' ? 1 : 7, 6] : [(Number(p[1]) - 1) * 3 + 1, 3];
  const from = new Date(Date.UTC(y, startMonth - 1, 1));
  const to = new Date(Date.UTC(y, startMonth - 1 + months, 0));
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}
