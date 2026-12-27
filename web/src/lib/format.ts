import { useMemo } from 'react';
import { useTenantSettings } from '../api/queries';

/**
 * Dates and numbers in the tenant's time zone (handover §3) and Indian conventions:
 * 12 Dec 2026, lakh/crore grouping, ₹ amounts as "₹4.2 cr".
 */
export function makeFormat(timeZone: string, locale = 'en-IN') {
  const date = new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', year: 'numeric' });
  const dayMonth = new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short' });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', hour12: false });
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const num = new Intl.NumberFormat(locale);

  const toDate = (v: string | Date) => (typeof v === 'string' ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v) : v);

  return {
    timeZone,
    date: (v: string | Date) => date.format(toDate(v)),
    /** Short form for this year's dates: "27 Dec". */
    shortDate: (v: string | Date, now = new Date()) => {
      const d = toDate(v);
      return ymd.format(d).slice(0, 4) === ymd.format(now).slice(0, 4) ? dayMonth.format(d) : date.format(d);
    },
    time: (v: string | Date) => time.format(toDate(v)),
    /** "23 Dec 2026, 14:05" in the tenant's time zone: for deadlines and when things were noticed. */
    dateTime: (v: string | Date) => `${date.format(toDate(v))}, ${time.format(toDate(v))}`,
    number: (n: number) => num.format(n),
    /** ₹ in lakh or crore, the way Indian finance teams read amounts. */
    inr(n: number) {
      const abs = Math.abs(n);
      if (abs >= 1e7) return `₹${(n / 1e7).toLocaleString(locale, { maximumFractionDigits: 1 })} cr`;
      if (abs >= 1e5) return `₹${(n / 1e5).toLocaleString(locale, { maximumFractionDigits: 1 })} lakh`;
      return `₹${num.format(n)}`;
    },
    /** Hour of day (0–23) in the tenant's zone, for greetings. */
    hourOf: (d = new Date()) => Number(hour.format(d)) % 24,
    /** Whole days from today (tenant zone) to a date-only value; negative when in the past. */
    daysFromToday(v: string, now = new Date()) {
      const today = Date.parse(`${ymd.format(now)}T00:00:00Z`);
      const target = Date.parse(`${v.slice(0, 10)}T00:00:00Z`);
      return Math.round((target - today) / 86_400_000);
    },
  };
}

export type Format = ReturnType<typeof makeFormat>;

export function useFormat(): Format {
  const s = useTenantSettings();
  const tz = s.data?.timeZone ?? 'Asia/Kolkata';
  return useMemo(() => makeFormat(tz), [tz]);
}
