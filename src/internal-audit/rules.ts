/**
 * Risk-based ranking of the audit universe (AUM-01). Each factor is explained, so the plan can be
 * defended to the audit committee line by line. Scores run from 0 to 100.
 */
export interface EntityFacts {
  inherentRisk: number; // 1-5, auditor's judgement
  controlEnvironment: number; // 1 (weak) - 5 (strong)
  regulatory: boolean;
  frequencyMonths: number;
  lastAuditedOn: string | null;
  lastOpinion: 'satisfactory' | 'needs_improvement' | 'unsatisfactory' | null;
  openHighIssues: number; // open high or critical issues on linked risks, controls and processes
  maxLinkedRiskScore: number | null; // highest current residual score of linked risks, as a 0-1 share of the scale
}

const MAX = 20 + 15 + 10 + 20 + 10 + 15 + 10;

export function monthsSince(date: string | null, today = new Date()): number | null {
  if (!date) return null;
  const d = new Date(`${date}T00:00:00Z`);
  return (today.getUTCFullYear() - d.getUTCFullYear()) * 12 + (today.getUTCMonth() - d.getUTCMonth()) + (today.getUTCDate() - d.getUTCDate()) / 30;
}

export function priority(f: EntityFacts, today = new Date()) {
  const basis: { factor: string; points: number }[] = [];
  const add = (factor: string, points: number) => points > 0 && basis.push({ factor, points: Math.round(points * 10) / 10 });
  add(`Inherent risk ${f.inherentRisk} of 5`, f.inherentRisk * 4);
  add(`Control environment ${f.controlEnvironment} of 5`, (6 - f.controlEnvironment) * 3);
  if (f.regulatory) add('Regulatory requirement to audit', 10);
  const since = monthsSince(f.lastAuditedOn, today);
  if (since === null) add('Never audited', 20);
  else add(`${Math.floor(since)} months since the last audit (cycle ${f.frequencyMonths})`, Math.min(since / f.frequencyMonths, 2) * 10);
  if (f.lastOpinion === 'unsatisfactory') add('Last opinion unsatisfactory', 10);
  else if (f.lastOpinion === 'needs_improvement') add('Last opinion needs improvement', 5);
  if (f.openHighIssues) add(`${f.openHighIssues} open high or critical issues`, Math.min(f.openHighIssues * 3, 15));
  if (f.maxLinkedRiskScore !== null) add('Highest linked residual risk', f.maxLinkedRiskScore * 10);
  const raw = basis.reduce((a, b) => a + b.points, 0);
  const due = since === null || since >= f.frequencyMonths;
  return { score: Math.round((raw / MAX) * 1000) / 10, due, basis };
}

/** Default effort by inherent risk, in auditor days. */
export const DEFAULT_DAYS: Record<number, number> = { 1: 8, 2: 10, 3: 15, 4: 20, 5: 25 };

/**
 * Proposes a plan: entities due for audit, or scoring 60 or more, in order of score, until the
 * capacity is used. Quarters fill in order, highest priority first.
 */
export function proposePlan<T extends { id: string; inherentRisk: number; score: number; due: boolean }>(entities: T[], capacityDays: number) {
  const candidates = entities.filter((e) => e.due || e.score >= 60).sort((a, b) => b.score - a.score);
  const items: { entity: T; days: number; quarter: number }[] = [];
  const left: T[] = [];
  let used = 0;
  for (const e of candidates) {
    const days = DEFAULT_DAYS[e.inherentRisk] ?? 15;
    if (used + days > capacityDays) {
      left.push(e);
      continue;
    }
    items.push({ entity: e, days, quarter: Math.min(4, 1 + Math.floor((used / capacityDays) * 4)) });
    used += days;
  }
  return { items, usedDays: used, notPlanned: left };
}
