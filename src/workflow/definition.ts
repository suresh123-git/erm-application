/** A workflow is a state machine; states may require an approval step from a role, with an SLA. */
export interface ApprovalConfig {
  stepCode: string;
  approverRole: string; // role code, resolved per tenant
  slaHours: number;
}

export interface StateDef {
  final?: boolean;
  approval?: ApprovalConfig;
}

export interface TransitionDef {
  from: string;
  action: string;
  to: string;
}

export interface WorkflowDefinition {
  objectType: string;
  version: number;
  initial: string;
  states: Record<string, StateDef>;
  transitions: TransitionDef[];
}

export const DECISIONS = ['approve', 'reject'] as const;
export type Decision = (typeof DECISIONS)[number];

/** Checks a definition is internally consistent before it can be used. */
export function validateDefinition(d: WorkflowDefinition): string[] {
  const errors: string[] = [];
  const states = new Set(Object.keys(d.states));
  if (!states.has(d.initial)) errors.push(`initial state ${d.initial} is not defined`);
  const seen = new Set<string>();
  for (const t of d.transitions) {
    if (!states.has(t.from)) errors.push(`transition from unknown state ${t.from}`);
    if (!states.has(t.to)) errors.push(`transition to unknown state ${t.to}`);
    if (d.states[t.from]?.final) errors.push(`final state ${t.from} has an outgoing transition`);
    const key = `${t.from}:${t.action}`;
    if (seen.has(key)) errors.push(`duplicate transition ${key}`);
    seen.add(key);
  }
  for (const [name, s] of Object.entries(d.states)) {
    if (s.approval) {
      for (const dec of DECISIONS) {
        if (!d.transitions.some((t) => t.from === name && t.action === dec)) errors.push(`approval state ${name} lacks a ${dec} transition`);
      }
      if (s.approval.slaHours <= 0) errors.push(`approval state ${name} needs a positive SLA`);
    }
    if (!s.final && !d.transitions.some((t) => t.from === name)) errors.push(`state ${name} is a dead end`);
  }
  return errors;
}

export function findTransition(d: WorkflowDefinition, from: string, action: string): TransitionDef | undefined {
  return d.transitions.find((t) => t.from === from && t.action === action);
}
