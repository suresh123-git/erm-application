/**
 * Removes personal data before text leaves the platform (AIA-01), and puts it back in the answer.
 * Each distinct value becomes a numbered placeholder such as [EMAIL_1], so the model can still
 * tell two people apart. Patterns cover what Indian enterprise data typically holds: email
 * addresses, phone numbers, PAN, Aadhaar, card numbers (Luhn-checked), IFSC codes, bank account
 * numbers after an account keyword, IP addresses, and the names of the tenant's own users.
 */
export interface Redaction { text: string; map: Map<string, string>; count: number }

const luhn = (digits: string) => {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
};

const RULES: { kind: string; re: RegExp; keep?: (m: string) => boolean; group?: number }[] = [
  { kind: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: 'CARD', re: /(?<!\d[ -]?)\b(?:\d[ -]?){12,18}\d\b(?![ -]?\d)/g, keep: (m) => luhn(m.replace(/\D/g, '')) },
  { kind: 'AADHAAR', re: /(?<!\d[ -]?)\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b(?![ -]?\d)/g },
  { kind: 'PAN', re: /\b[A-Z]{5}\d{4}[A-Z]\b/g },
  { kind: 'IFSC', re: /\b[A-Z]{4}0[A-Z0-9]{6}\b/g },
  { kind: 'ACCOUNT', re: /\b(?:a\/c|acct|account)(?:\s*(?:no\.?|number|#))?\s*[:\-]?\s*(\d{9,18})\b/gi, group: 1 },
  { kind: 'PHONE', re: /(?:\+91[ -]?|\b0)?\b[6-9]\d{4}[ -]?\d{5}\b/g },
  { kind: 'IP', re: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redact(input: string, people: string[] = [], seed?: Redaction): Redaction {
  const map = seed?.map ?? new Map<string, string>();
  const counters = new Map<string, number>();
  for (const k of map.values()) {
    const m = /^\[([A-Z]+)_(\d+)\]$/.exec(k);
    if (m) counters.set(m[1]!, Math.max(counters.get(m[1]!) ?? 0, Number(m[2])));
  }
  const byValue = new Map([...map.entries()].map(([ph, v]) => [v, ph]));
  let count = seed?.count ?? 0;
  const placeholder = (kind: string, value: string) => {
    const existing = byValue.get(value);
    if (existing) return existing;
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    const ph = `[${kind}_${n}]`;
    map.set(ph, value);
    byValue.set(value, ph);
    return ph;
  };
  let text = input;
  for (const r of RULES) {
    text = text.replace(r.re, (m: string, ...groups: unknown[]) => {
      if (r.keep && !r.keep(m)) return m;
      count++;
      if (r.group) {
        const g = String(groups[r.group - 1]);
        return m.replace(g, placeholder(r.kind, g));
      }
      return placeholder(r.kind, m);
    });
  }
  // Longest names first, so "Priya Nair" is replaced before "Priya".
  for (const name of [...new Set(people.filter((p) => p.trim().length >= 3))].sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`\\b${escapeRe(name)}\\b`, 'gi');
    text = text.replace(re, (m) => {
      count++;
      return placeholder('PERSON', m);
    });
  }
  return { text, map, count };
}

/** Puts the original values back into the model's answer. */
export function restore(text: string, map: Map<string, string>) {
  return text.replace(/\[[A-Z]+_\d+\]/g, (ph) => map.get(ph) ?? ph);
}

/** Restores placeholders anywhere inside a parsed JSON value. */
export function restoreDeep<T>(value: T, map: Map<string, string>): T {
  if (typeof value === 'string') return restore(value, map) as T;
  if (Array.isArray(value)) return value.map((v) => restoreDeep(v, map)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, restoreDeep(v, map)])) as T;
  return value;
}
