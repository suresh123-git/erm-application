import { Link } from 'react-router';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';

/** A headline number. With `to` the whole card opens the filtered view behind the number (R1). */
export function Stat({ value, label, note, tone, to, trend, aria }: { value: ReactNode; label: string; note?: string; tone?: 'high' | 'critical'; to?: string; trend?: string; /** Extra words for screen readers, after the visible text: where the link goes. */ aria?: string }) {
  const body = (
    <>
      <div className="stat__label">{label}</div>
      <div className="stat__value">{value}</div>
      {note && (
        <div className="stat__note" style={tone ? { color: `var(--sev-${tone})` } : undefined}>
          {note}
          {trend && <span className="stat__trend">{trend}</span>}
        </div>
      )}
    </>
  );
  return to ? (
    <Link to={to} className="stat stat--link">
      <span className="stat__go" aria-hidden="true">
        ↗
      </span>
      {body}
      {aria && <span className="visually-hidden">{aria}</span>}
    </Link>
  ) : (
    <div className="stat">{body}</div>
  );
}

export function Banner({ tone = 'warning', children, action }: { tone?: 'warning' | 'critical'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`banner${tone === 'critical' ? ' banner--critical' : ''}`} role={tone === 'critical' ? 'alert' : 'status'}>
      <span className="banner__mark" aria-hidden="true" />
      <div className="banner__text">{children}</div>
      {action}
    </div>
  );
}

/** Small trend line. Decorative unless a label is given. */
export function Sparkline({ values, label, width = 64, height = 20 }: { values: number[]; label?: string; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`);
  return (
    <svg width={width} height={height} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <polyline points={pts.join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** A value against a limit, as on the "Against appetite" panel. */
export function Meter({ value, limit, max, label }: { value: number; limit: number; max: number; label: string }) {
  const over = value > limit;
  const pct = (n: number) => `${Math.min(100, (n / max) * 100)}%`;
  return (
    <div role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-valuetext={`${value} of limit ${limit}`} style={{ position: 'relative', height: 6, borderRadius: 3, background: 'var(--raised)' }}>
      <span style={{ position: 'absolute', inset: 0, width: pct(value), borderRadius: 3, background: over ? 'var(--sev-critical)' : 'var(--accent)', boxShadow: over ? '0 0 var(--glow-strength) var(--sev-critical)' : undefined }} />
      <span style={{ position: 'absolute', top: -5, bottom: -5, left: pct(limit), width: 2, background: 'var(--text)' }} />
    </div>
  );
}

/** Disclosure menu: Escape and outside clicks close it, focus returns to the button. */
/** `label` names an icon-only button; leave it out when the button's own text names it. */
export function Menu({ label, button, children, placement = 'down' }: { label?: string; button: ReactNode; children: (close: () => void) => ReactNode; placement?: 'up' | 'down' }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    btn.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return (
    <div className="menu" ref={root}>
      <button ref={btn} type="button" aria-label={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} style={{ all: 'unset', cursor: 'pointer', display: 'block', width: '100%', borderRadius: 10 }}>
        {button}
      </button>
      {open && (
        <div id={id} className={`menu__list menu__list--${placement}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

// ---------- Toasts: short confirmations named after the action ("Saved", "Approved") ----------
const ToastCtx = createContext<(msg: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; msg: string }[]>([]);
  const show = useCallback((msg: string) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { id, msg }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 4000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className="toast">
            {t.msg}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
