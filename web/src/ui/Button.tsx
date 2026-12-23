import { forwardRef, type ButtonHTMLAttributes } from 'react';

export type ButtonVariant = 'secondary' | 'primary' | 'danger' | 'quiet';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'normal' | 'small';
  /** Shows a spinner and blocks repeat clicks while a request runs; the label stays so the button keeps its name. */
  busy?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'normal', busy = false, type = 'button', className, children, disabled, onClick, ...rest },
  ref,
) {
  const classes = ['btn', variant !== 'secondary' && `btn--${variant}`, size === 'small' && 'btn--small', className].filter(Boolean).join(' ');
  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled}
      aria-busy={busy || undefined}
      onClick={busy ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {busy && <span className="btn__spinner" aria-hidden="true" />}
      {children}
    </button>
  );
});
