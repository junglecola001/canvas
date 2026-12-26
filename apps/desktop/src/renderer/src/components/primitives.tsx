import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { Loader2 } from 'lucide-react';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
  icon?: ReactNode;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-[color:var(--accent-contrast)] hover:brightness-105 shadow-sm',
  secondary: 'bg-panel border border-line text-ink hover:bg-panel2',
  ghost: 'text-ink2 hover:bg-panel2 hover:text-ink',
  subtle: 'bg-panel2 text-ink2 hover:text-ink',
  danger: 'bg-errsoft text-err hover:brightness-95'
};

export function Button({ variant = 'secondary', size = 'md', loading = false, icon, children, className, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cn(
        'focus-ring inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition-[background-color,color,filter,border-color] disabled:pointer-events-none disabled:opacity-50',
        size === 'sm' ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[12.5px]',
        BUTTON_VARIANTS[variant],
        className
      )}
      {...rest}
    >
      {loading ? <Loader2 className="spin h-3.5 w-3.5" /> : icon}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  tone?: 'default' | 'danger';
  active?: boolean;
}

export function IconButton({ label, tone = 'default', active = false, children, className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn(
        'focus-ring inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg transition-colors disabled:pointer-events-none disabled:opacity-40',
        active ? 'bg-accentsoft text-accent' : 'text-ink2 hover:bg-panel2 hover:text-ink',
        tone === 'danger' && 'hover:bg-errsoft hover:text-err',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Field({ label, hint, children, className, htmlFor }: { label?: ReactNode; hint?: ReactNode; children: ReactNode; className?: string; htmlFor?: string }) {
  return (
    <label className={cn('block', className)} htmlFor={htmlFor}>
      {label && <span className="mb-1 block text-[11.5px] font-medium text-ink2">{label}</span>}
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-ink3">{hint}</span>}
    </label>
  );
}

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn('input-base', className)} {...rest} />;
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn('input-base', className)} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn('input-base', className)} {...rest}>
      {children}
    </select>
  );
}

type BadgeTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err' | 'info';

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: 'bg-panel2 text-ink2 border-line',
  accent: 'bg-accentsoft text-accent border-transparent',
  ok: 'bg-oksoft text-ok border-transparent',
  warn: 'bg-warnsoft text-warn border-transparent',
  err: 'bg-errsoft text-err border-transparent',
  info: 'bg-infosoft text-info border-transparent'
};

export function Badge({ tone = 'neutral', children, className, title }: { tone?: BadgeTone; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium leading-none', BADGE_TONES[tone], className)}>
      {children}
    </span>
  );
}

export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return <Loader2 className={cn('spin flex-none', className)} style={{ width: size, height: size }} aria-hidden="true" />;
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink3', className)}>{children}</div>;
}
