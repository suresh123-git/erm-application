import { describe, expect, it } from 'vitest';
import { questionnaireDefinition, residualRating, scoreAnswers, STARTER_QUESTIONNAIRE, tierVendor, validateAnswers, type ServiceFacts } from './rules.js';

const svc = (o: Partial<ServiceFacts> = {}): ServiceFacts => ({ dataAccess: 'none', materialOutsourcing: false, itService: false, cloud: false, dataLocation: 'IN', substitutability: 'easy', customerFacing: false, ...o });

describe('vendor tiering', () => {
  it('scores an office supplier low and explains nothing', () => {
    expect(tierVendor([svc()], { supportsCriticalProcess: false })).toEqual({ tier: 'low', points: 0, basis: [] });
  });
  it('makes a cloud core-banking provider critical, factor by factor', () => {
    const r = tierVendor([svc({ materialOutsourcing: true, dataAccess: 'sensitive_personal', itService: true, cloud: true, substitutability: 'hard', customerFacing: true })], { supportsCriticalProcess: true, annualSpend: 5e7 });
    expect(r.tier).toBe('critical');
    expect(r.points).toBe(3 + 3 + 1 + 1 + 2 + 2 + 1);
    expect(r.basis.map((b) => b.factor)).toContain('Sensitive personal data');
  });
  it('never puts material outsourcing with personal data below high', () => {
    const r = tierVendor([svc({ materialOutsourcing: true, dataAccess: 'personal' })], { supportsCriticalProcess: false });
    expect(r.points).toBe(5);
    expect(tierVendor([svc({ materialOutsourcing: true, dataAccess: 'personal', substitutability: 'easy' })], { supportsCriticalProcess: false }).tier).toBe('high');
  });
  it('counts data outside India only when the service holds data', () => {
    expect(tierVendor([svc({ dataLocation: 'US' })], { supportsCriticalProcess: false }).points).toBe(0);
    expect(tierVendor([svc({ dataLocation: 'US', dataAccess: 'internal' })], { supportsCriticalProcess: false }).points).toBe(1);
  });
});

describe('residual rating', () => {
  it('moves the inherent tier by the score and stays in range', () => {
    expect(residualRating('critical', 90)).toBe('medium');
    expect(residualRating('high', 72)).toBe('medium');
    expect(residualRating('high', 60)).toBe('high');
    expect(residualRating('high', 30)).toBe('critical');
    expect(residualRating('critical', 10)).toBe('critical');
    expect(residualRating('low', 95)).toBe('low');
  });
});

describe('questionnaires', () => {
  const def = questionnaireDefinition.parse(STARTER_QUESTIONNAIRE.definition);
  const strong = { iso27001: true, soc2: true, security_owner: 'CISO', data_in_india: true, encryption: 'customer_keys', dpdp_processor_terms: true, breach_notice: 'h6', mfa: true, vapt: 'm6', bcp_tested: true, subcontractors: false, exit_support: true };

  it('accepts the starter questionnaire', () => expect(def.sections).toHaveLength(4));

  it('rejects duplicate ids and conditions on later questions', () => {
    const base = { id: 's', title: 'S', questions: [{ id: 'a', text: 'A?', type: 'yes_no' }, { id: 'a', text: 'Again?', type: 'yes_no' }] };
    expect(questionnaireDefinition.safeParse({ sections: [base] }).success).toBe(false);
    const fwd = { id: 's', title: 'S', questions: [{ id: 'a', text: 'A?', type: 'yes_no', showIf: { question: 'b', equals: true } }, { id: 'b', text: 'B?', type: 'yes_no' }] };
    expect(questionnaireDefinition.safeParse({ sections: [fwd] }).success).toBe(false);
  });

  it('scores a strong vendor 100 and a weak one low', () => {
    expect(scoreAnswers(def, strong).score).toBe(100);
    const weak = { ...strong, iso27001: false, soc2: false, data_in_india: false, encryption: 'none', breach_notice: 'later', mfa: false, vapt: 'never', bcp_tested: false };
    expect(scoreAnswers(def, weak).score).toBeLessThan(40);
  });

  it('checks types, unknown questions, required answers and conditional questions', () => {
    expect(validateAnswers(def, { mfa: 'yes', nope: 1 }, false).map((p) => p.question).sort()).toEqual(['mfa', 'nope']);
    expect(validateAnswers(def, {}, false)).toEqual([]);
    expect(validateAnswers(def, {}, true).map((p) => p.question)).toContain('security_owner');
    // The subcontractor list only counts once the vendor says it uses subcontractors.
    expect(validateAnswers(def, { ...strong, subcontractor_list: 5 }, true)).toEqual([]);
    expect(validateAnswers(def, { ...strong, subcontractors: true, subcontractor_list: 5 }, true).map((p) => p.question)).toEqual(['subcontractor_list']);
  });
});
