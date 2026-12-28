import { useId, type FormEvent, type ReactNode } from 'react';
import { NavLink } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { Dialog } from './Dialog';

/** Page title, one line on what the page is for, and the page's main actions. */
export function PageHeader({ title, intro, actions, back }: { title: string; intro?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="page-head__text">
        {back && <div className="page-head__back">{back}</div>}
        <h1>{title}</h1>
        {intro && <p className="page-head__intro">{intro}</p>}
      </div>
      {actions && <div className="page-head__actions">{actions}</div>}
    </header>
  );
}

export function Section({ title, actions, children, id }: { title: string; actions?: ReactNode; children: ReactNode; id?: string }) {
  const auto = useId();
  const hid = id ?? auto;
  return (
    <section aria-labelledby={hid} className="section">
      <div className="section-head">
        <h2 id={hid}>{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A dialog that is a form: Enter submits, the primary button names the action, the API's message shows at the top. */
export function FormDialog({
  open,
  title,
  description,
  submitLabel,
  onSubmit,
  onClose,
  busy,
  error,
  danger,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  submitLabel: string;
  onSubmit: () => void;
  onClose: () => void;
  busy?: boolean;
  error?: string;
  danger?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button type="submit" form={formId} variant={danger ? 'danger' : 'primary'} busy={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate style={{ display: 'grid', gap: 16 }}>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {children}
      </form>
    </Dialog>
  );
}

/** Secondary navigation inside an area (e.g. the administration sections). */
export function SubNav({ label, items }: { label: string; items: { to: string; label: string; end?: boolean }[] }) {
  return (
    <nav aria-label={label} className="subnav">
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} end={i.end} className="subnav__link">
          {i.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Label and value pairs for record details. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {items.map(([k, v]) => (
        <div key={k} className="facts__row">
          <dt>{k}</dt>
          <dd>{v ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

/** An on/off setting that saves on change. Built on a checkbox so it works with every screen reader. */
export function Switch({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  const id = useId();
  return (
    <div className="switch">
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-describedby={hint ? `${id}-h` : undefined} />
      <label htmlFor={id}>
        <span className="switch__track" aria-hidden="true">
          <span className="switch__thumb" />
        </span>
        {label}
      </label>
      {hint && (
        <span id={`${id}-h`} className="field__hint">
          {hint}
        </span>
      )}
    </div>
  );
}

/** A secret shown once (new SCIM token, webhook secret): copy button, and a plain warning that it won't be shown again. */
export function SecretOnce({ label, value, note }: { label: string; value: string; note: string }) {
  const { t } = useTranslation();
  return (
    <div className="secret">
      <p className="field__label">{label}</p>
      <code className="secret__value">{value}</code>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button size="small" onClick={() => void navigator.clipboard?.writeText(value)}>
          {t('action.copy')}
        </Button>
        <span className="field__hint">{note}</span>
      </div>
    </div>
  );
}
