import { describe, expect, it } from 'vitest';
import { findTransition, validateDefinition, type WorkflowDefinition } from './definition.js';

const good: WorkflowDefinition = {
  objectType: 'TEST',
  version: 1,
  initial: 'draft',
  states: {
    draft: {},
    in_review: { approval: { stepCode: 'review', approverRole: 'TENANT_ADMIN', slaHours: 24 } },
    approved: { final: true },
    rejected: {},
  },
  transitions: [
    { from: 'draft', action: 'submit', to: 'in_review' },
    { from: 'in_review', action: 'approve', to: 'approved' },
    { from: 'in_review', action: 'reject', to: 'rejected' },
    { from: 'in_review', action: 'withdraw', to: 'draft' },
    { from: 'rejected', action: 'revise', to: 'draft' },
  ],
};

describe('validateDefinition', () => {
  it('accepts a consistent definition', () => {
    expect(validateDefinition(good)).toEqual([]);
    expect(findTransition(good, 'draft', 'submit')?.to).toBe('in_review');
  });

  it('finds unknown states, missing decisions, dead ends and duplicates', () => {
    const bad: WorkflowDefinition = {
      ...good,
      initial: 'nowhere',
      states: { ...good.states, stuck: {}, in_review: { approval: { stepCode: 'r', approverRole: 'X', slaHours: 0 } } },
      transitions: [
        { from: 'draft', action: 'submit', to: 'in_review' },
        { from: 'draft', action: 'submit', to: 'approved' },
        { from: 'in_review', action: 'approve', to: 'approved' },
        { from: 'approved', action: 'reopen', to: 'draft' },
      ],
    };
    const errors = validateDefinition(bad).join('\n');
    expect(errors).toContain('initial state nowhere');
    expect(errors).toContain('duplicate transition draft:submit');
    expect(errors).toContain('lacks a reject transition');
    expect(errors).toContain('needs a positive SLA');
    expect(errors).toContain('final state approved has an outgoing transition');
    expect(errors).toContain('state stuck is a dead end');
  });
});
