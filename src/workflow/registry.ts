import { Injectable } from '@nestjs/common';
import type { Tx } from '../database/db.service.js';
import { WorkflowDefinition, validateDefinition } from './definition.js';

export interface EnteredState {
  instanceId: string;
  objectType: string;
  objectId: string;
  orgUnitId: string;
  state: string;
  startedBy: string;
  /** The user whose action caused the transition (null for the initial state). */
  actorId: string | null;
  action: string | null;
}
/** Runs in the same transaction as the transition, so the business record and the workflow never disagree. */
export type StateHook = (q: Tx, e: EnteredState) => Promise<void>;

/** Definitions live in code and are versioned; each tenant stores the version its instances ran under. */
@Injectable()
export class WorkflowRegistry {
  private readonly defs = new Map<string, WorkflowDefinition>();
  private readonly hooks = new Map<string, StateHook[]>();

  register(def: WorkflowDefinition): void {
    const errors = validateDefinition(def);
    if (errors.length) throw new Error(`Invalid workflow ${def.objectType}: ${errors.join('; ')}`);
    this.defs.set(def.objectType, def);
  }

  /** Calls `hook` whenever an instance of objectType enters `state` (use '*' for every state). */
  onEnter(objectType: string, state: string, hook: StateHook): void {
    const key = `${objectType}:${state}`;
    this.hooks.set(key, [...(this.hooks.get(key) ?? []), hook]);
  }

  hooksFor(objectType: string, state: string): StateHook[] {
    return [...(this.hooks.get(`${objectType}:*`) ?? []), ...(this.hooks.get(`${objectType}:${state}`) ?? [])];
  }

  get(objectType: string): WorkflowDefinition | undefined {
    return this.defs.get(objectType);
  }

  /** Every registered definition, for the read-only viewer (UAD-04). */
  list(): WorkflowDefinition[] {
    return [...this.defs.values()].sort((a, b) => a.objectType.localeCompare(b.objectType));
  }
}
