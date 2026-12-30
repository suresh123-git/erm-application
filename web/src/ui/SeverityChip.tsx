import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export type Severity = 'low' | 'medium' | 'high' | 'critical';

const ORDER: Severity[] = ['low', 'medium', 'high', 'critical'];

/**
 * Maps a band code from the tenant's scoring profile (LOW, MED, HIGH, VERY_HIGH, CRIT, ...) to one of four visual steps.
 * Unknown codes fall back to neutral rather than guessing a colour.
 */
export function severityOf(band: string | null | undefined): Severity | null {
  if (!band) return null;
  const b = band.toLowerCase();
  if (b.startsWith('crit') || b.includes('very_high') || b.includes('extreme') || b === 'vh') return 'critical';
  if (b.startsWith('high') || b === 'h') return 'high';
  if (b.startsWith('med') || b.startsWith('mod') || b === 'm') return 'medium';
  if (b.startsWith('low') || b.includes('minor') || b === 'l') return 'low';
  return null;
}

export function severityRank(s: Severity | null): number {
  return s ? ORDER.indexOf(s) : -1;
}

/** Severity is always shown with its word and, where known, its score, so colour is never the only signal. */
/** status: the chip names a state (Active, Delivered, Chain intact) rather than a severity, so it gets the round dot. */
export function SeverityChip({ band, score, label, status }: { band: string | null | undefined; score?: number | null; label?: string; status?: boolean }) {
  const { t } = useTranslation();
  const sev = severityOf(band);
  const word = label ?? (sev ? t(`severity.${sev}`) : (band ?? t('severity.none')));
  return (
    <span className={`chip${status ? ' chip--status' : ''} chip--${sev ?? 'neutral'}`}>
      <span className="chip__dot" aria-hidden="true" />
      {word}
      {score != null && <span className="num"> {score}</span>}
    </span>
  );
}

export type StatusTone = 'ok' | 'info' | 'warn' | 'high' | 'critical' | 'neutral';
const TONE_CLASS: Record<StatusTone, string> = { ok: 'low', info: 'info', warn: 'medium', high: 'high', critical: 'critical', neutral: 'neutral' };

/**
 * State of a record (control effectiveness, assessment, compliance, due date, appetite): round dot plus the word,
 * in the same colours as severity so meanings stay consistent across modules (R1).
 */
export function StatusChip({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return (
    <span className={`chip chip--status chip--${TONE_CLASS[tone]}`}>
      <span className="chip__dot" aria-hidden="true" />
      {children}
    </span>
  );
}
