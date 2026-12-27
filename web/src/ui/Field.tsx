import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';

interface FieldFrame {
  label: string;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  /** Filters and search boxes aren't form questions, so they don't say "(optional)". */
  filter?: boolean;
  /** For a cell in a grid whose row and column headers already say what it is: still read out, not shown. */
  hideLabel?: boolean;
}

/** Label, hint and error wired to the control with ids, so screen readers announce all three. */
function Frame({ id, label, hint, error, required, filter, hideLabel, children }: FieldFrame & { id: string; children: (aria: Record<string, string | boolean | undefined>) => ReactNode }) {
  const { t } = useTranslation();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div className="field">
      <label className={hideLabel ? 'visually-hidden' : 'field__label'} htmlFor={id}>
        {label}
        {!required && !filter && <span className="field__req"> {t('field.optional')}</span>}
      </label>
      {hint && (
        <span className="field__hint" id={hintId}>
          {hint}
        </span>
      )}
      {children({
        id,
        'aria-describedby': [hintId, errorId].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : undefined,
        'aria-required': required || undefined,
      })}
      {error && (
        <span className="field__error" id={errorId}>
          {error}
        </span>
      )}
    </div>
  );
}

export function TextField({ label, hint, error, required, filter, hideLabel, ...input }: FieldFrame & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <Frame id={input.id ?? id} label={label} hint={hint} error={error} required={required} filter={filter} hideLabel={hideLabel}>
      {(aria) => <input className="input" required={required} {...input} {...aria} />}
    </Frame>
  );
}

export function TextAreaField({ label, hint, error, required, ...input }: FieldFrame & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <Frame id={input.id ?? id} label={label} hint={hint} error={error} required={required}>
      {(aria) => <textarea className="textarea" required={required} {...input} {...aria} />}
    </Frame>
  );
}

export interface Option {
  value: string;
  label: string;
}

export function SelectField({
  label,
  hint,
  error,
  required,
  filter,
  hideLabel,
  options,
  placeholder,
  ...select
}: FieldFrame & SelectHTMLAttributes<HTMLSelectElement> & { options: Option[]; placeholder?: string }) {
  const id = useId();
  return (
    <Frame id={select.id ?? id} label={label} hint={hint} error={error} required={required} filter={filter} hideLabel={hideLabel}>
      {(aria) => (
        <select className="select" required={required} {...select} {...aria}>
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Frame>
  );
}

export function CheckboxField({ label, error, ...input }: { label: string; error?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const id = useId();
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div className="field">
      <label className="check" htmlFor={input.id ?? id}>
        <input type="checkbox" id={input.id ?? id} aria-describedby={errorId} aria-invalid={error ? true : undefined} {...input} />
        {label}
      </label>
      {error && (
        <span className="field__error" id={errorId}>
          {error}
        </span>
      )}
    </div>
  );
}
