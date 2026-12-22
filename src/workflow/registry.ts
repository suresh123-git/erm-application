import { Injectable } from '@nestjs/common';
import { WorkflowDefinition, validateDefinition } from './definition.js';

/** Definitions live in code and are versioned; each tenant stores the version its instances ran under. */
@Injectable()
export class WorkflowRegistry {
  private readonly defs = new Map<string, WorkflowDefinition>();

  register(def: WorkflowDefinition): void {
    const errors = validateDefinition(def);
    if (errors.length) throw new Error(`Invalid workflow ${def.objectType}: ${errors.join('; ')}`);
    this.defs.set(def.objectType, def);
  }

  get(objectType: string): WorkflowDefinition | undefined {
    return this.defs.get(objectType);
  }
}
