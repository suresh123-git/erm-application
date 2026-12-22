import { describe, expect, it } from 'vitest';
import { priority, proposePlan, type EntityFacts } from './rules.js';

const today = new Date('2026-12-22T00:00:00Z');
const base: EntityFacts = { inherentRisk: 3, controlEnvironment: 3, regulatory: false, frequencyMonths: 36, lastAuditedOn: '2025-12-22', lastOpinion: 'satisfactory', openHighIssues: 0, maxLinkedRiskScore: null };

describe('audit priority', () => {
  it('ranks a never-audited, regulatory, high-risk entity above a recently audited one', () => {
    const hot = priority({ ...base, inherentRisk: 5, controlEnvironment: 2, regulatory: true, lastAuditedOn: null, lastOpinion: null, openHighIssues: 3, maxLinkedRiskScore: 0.9 }, today);
    const cold = priority(base, today);
    expect(hot.score).toBe(80);
    expect(cold.score).toBeLessThan(35);
    expect(hot.due).toBe(true);
    expect(cold.due).toBe(false);
    expect(hot.basis.map((b) => b.factor)).toContain('Never audited');
  });
  it('treats an entity past its cycle as due and caps the overdue factor', () => {
    const due = priority({ ...base, lastAuditedOn: '2022-12-22' }, today);
    const veryLate = priority({ ...base, lastAuditedOn: '2010-01-01' }, today);
    expect(due.due).toBe(true);
    expect(veryLate.basis.find((b) => b.factor.includes('months since'))!.points).toBe(20);
    expect(priority({ ...base, lastOpinion: 'unsatisfactory' }, today).score).toBeGreaterThan(priority(base, today).score);
  });
});

describe('plan proposal', () => {
  it('fills capacity in priority order and leaves the rest out', () => {
    const e = (id: string, score: number, inherentRisk: number, due = true) => ({ id, score, inherentRisk, due });
    const r = proposePlan([e('a', 90, 5), e('b', 70, 4), e('c', 65, 3), e('d', 40, 2, false), e('e', 50, 3)], 50);
    expect(r.items.map((i) => i.entity.id)).toEqual(['a', 'b']);
    expect(r.notPlanned.map((x) => x.id)).toEqual(['c', 'e']);
    expect(r.items[0]!.quarter).toBe(1);
    expect(r.items[1]!.quarter).toBe(3);
  });
});
