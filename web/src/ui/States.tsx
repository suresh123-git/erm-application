import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiProblem } from '../api/problem';
import { Button } from './Button';

/** Placeholder while data loads. Screen readers hear one "Loading" instead of empty shapes. */
export function Loading({ label, lines = 3 }: { label?: string; lines?: number }) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" style={{ display: 'grid', gap: 10, padding: '8px 0' }}>
      <span className="visually-hidden">{label ?? t('state.loading')}</span>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton" aria-hidden="true" style={{ height: 14, width: `${90 - i * 15}%` }} />
      ))}
    </div>
  );
}

/** Nothing here yet: say what would appear and offer the action that creates it. */
export function Empty({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="state">
      <p className="state__title">{title}</p>
      {body && <p className="state__body">{body}</p>}
      {action}
    </div>
  );
}

/** Explains what failed and how to fix it, using the API's own detail when there is one. */
export function ErrorState({ error, onRetry, title }: { error: unknown; onRetry?: () => void; title?: string }) {
  const { t } = useTranslation();
  const p = error instanceof ApiProblem ? error : null;
  const detail = p?.detail ?? (error instanceof Error && error.name === 'TypeError' ? t('error.network') : t('error.unknown'));
  return (
    <div className="state" role="alert">
      <p className="state__title">{title ?? t('error.title')}</p>
      <p className="state__body">{detail}</p>
      {p?.requestId && (
        <p className="field__hint">
          {t('error.reference')} <span className="num">{p.requestId}</span>
        </p>
      )}
      {onRetry && <Button onClick={onRetry}>{t('action.tryAgain')}</Button>}
    </div>
  );
}
