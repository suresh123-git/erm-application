import type { Tx } from '../database/db.service.js';
import { periodOf } from '../reporting/periods.js';

export interface TenantCalendar {
  today: string;
  timeZone: string;
  fiscalYearStartMonth: number;
  quarter: string;
  half: string;
  year: string;
}

/** The tenant's local date (the transaction runs in its time zone) and its current fiscal periods. */
export async function tenantCalendar(q: Tx): Promise<TenantCalendar> {
  const r = (await q.one<{ today: string; timeZone: string; fiscalYearStartMonth: number }>(
    'SELECT current_date::text AS today, time_zone, fiscal_year_start_month FROM tenant WHERE id = $1',
    [q.tenantId],
  ))!;
  return { ...r, ...periodOf(r.today, r.fiscalYearStartMonth) };
}
