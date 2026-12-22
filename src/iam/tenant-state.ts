import { Injectable } from '@nestjs/common';
import { Db } from '../database/db.service.js';

export interface TenantState { active: boolean; requireMfa: boolean; acr: string[]; at: number }

/** Tenant status and sign-in policy, cached for a minute per server; changes on this server apply at once. */
@Injectable()
export class TenantStateCache {
  private readonly cache = new Map<string, TenantState>();
  constructor(private readonly db: Db) {}

  async get(id: string): Promise<TenantState> {
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < 60_000) return hit;
    const row = await this.db.atHome(id, (q) => q.one<{ status: string; requireMfa: boolean; mfaAcrValues: string[] }>('SELECT status, require_mfa, mfa_acr_values FROM tenant WHERE id = $1', [id]));
    const state = { active: row?.status === 'active', requireMfa: row?.requireMfa ?? false, acr: row?.mfaAcrValues ?? [], at: Date.now() };
    this.cache.set(id, state);
    return state;
  }

  forget(id: string) {
    this.cache.delete(id);
  }
}
