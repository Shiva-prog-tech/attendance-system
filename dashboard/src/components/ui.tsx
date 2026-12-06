import { Check, ChevronLeft, ChevronRight, Copy, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';

import { addDays, fmtDate, initials } from '../lib/format';
import { STATUS } from '../lib/status';
import type { Status } from '../lib/types';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export { cx };

// --- buttons -------------------------------------------------------------------------------
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-ink text-white hover:bg-black shadow-sm',
  secondary: 'bg-white text-ink border border-black/10 hover:bg-black/[0.03] shadow-[0_1px_1px_rgba(0,0,0,0.03)]',
  ghost: 'text-ink-2 hover:text-ink hover:bg-black/[0.05]',
  danger: 'bg-white text-bad-text border border-black/10 hover:bg-red-50',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  icon: Icon,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; loading?: boolean; icon?: typeof Check }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-2 rounded-xl font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-8 px-3 text-[13px]' : 'h-10 px-4 text-sm',
        VARIANTS[variant],
        className,
      )}
    >
      {loading ? <LoaderCircle className="size-4 animate-spin" /> : Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </button>
  );
}

// --- status ----------------------------------------------------------------------------------
export function StatusIcon({ status, className = 'size-4' }: { status: Status; className?: string }) {
  const meta = STATUS[status];
  const Icon = meta.icon;
  return <Icon className={className} style={{ color: status === 'off' ? '#8a8a8a' : meta.color }} aria-hidden />;
}

/** Colour + icon + label: a status is never shown by colour alone. Text stays in the text ink. */
export function StatusPill({ status, size = 'md', label }: { status: Status; size?: 'sm' | 'md'; label?: string }) {
  const meta = STATUS[status];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full font-medium whitespace-nowrap text-ink',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-[13px]',
      )}
      style={{ background: meta.tint }}
    >
      <StatusIcon status={status} className={size === 'sm' ? 'size-3.5' : 'size-4'} />
      {label ?? meta.label}
    </span>
  );
}

export function Avatar({ name, status, size = 40 }: { name: string; status?: Status; size?: number }) {
  const meta = status ? STATUS[status] : null;
  const badge = Math.max(14, Math.round(size * 0.4));
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span
        className="inline-flex size-full items-center justify-center rounded-full bg-[#eef0f3] font-semibold text-[#3d4350] select-none"
        style={{ fontSize: Math.round(size * 0.36), boxShadow: meta ? `0 0 0 2px #fff, 0 0 0 4px ${meta.color}` : undefined }}
        aria-hidden
      >
        {initials(name)}
      </span>
      {meta && (
        <span className="absolute -right-1 -bottom-1 inline-flex items-center justify-center rounded-full bg-white" style={{ width: badge + 4, height: badge + 4 }}>
          <meta.icon style={{ width: badge, height: badge, color: status === 'off' ? '#8a8a8a' : meta.color }} aria-hidden />
        </span>
      )}
    </span>
  );
}

// --- layout bits -----------------------------------------------------------------------------
export function PageHeader({ title, subtitle, actions, eyebrow }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <div className="mb-1 text-[13px] font-medium text-ink-2">{eyebrow}</div>}
        <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 px-5 pt-5">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {subtitle && <p className="mt-0.5 text-[13px] text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-ink-2">
      <LoaderCircle className="size-5 animate-spin" /> {label}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, children }: { icon: typeof Check; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <span className="mb-3 inline-flex size-12 items-center justify-center rounded-2xl bg-black/[0.04]">
        <Icon className="size-6 text-ink-2" aria-hidden />
      </span>
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      {children && <div className="mt-1 max-w-sm text-sm text-ink-2">{children}</div>}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  return (
    <div className="card border-red-200 bg-red-50/60 p-4 text-sm text-bad-text">{error instanceof Error ? error.message : 'Something went wrong'}</div>
  );
}

// --- forms -----------------------------------------------------------------------------------
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-ink">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-ink-2">{hint}</span>}
    </label>
  );
}

const inputClass =
  'h-10 w-full rounded-xl border border-black/10 bg-white px-3 text-sm text-ink shadow-[0_1px_1px_rgba(0,0,0,0.02)] outline-none placeholder:text-[#9a9a9a] focus:border-ink/40 focus:ring-4 focus:ring-black/[0.06]';

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx(inputClass, props.className)} />;
}

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={cx(inputClass, 'pr-8', props.className)}>
      {children}
    </select>
  );
}

// --- modal -----------------------------------------------------------------------------------
export function Modal({ open, onClose, title, subtitle, children, footer, wide }: { open: boolean; onClose: () => void; title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  // Parents pass a new onClose on every render (every keystroke in a form), so keep it in a ref: the effect below
  // must run only when the modal opens, or it would pull focus back to the first field while the user types.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onCloseRef.current();
    window.addEventListener('keydown', onKey);
    const first = panel.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 p-0 backdrop-blur-[2px] animate-fade sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} className={cx('card max-h-[92dvh] w-full overflow-y-auto rounded-b-none animate-pop sm:rounded-2xl', wide ? 'sm:max-w-2xl' : 'sm:max-w-md')}>
        <div className="flex items-start justify-between gap-4 px-6 pt-6">
          <div>
            <h2 className="text-lg font-semibold text-ink">{title}</h2>
            {subtitle && <p className="mt-1 text-sm text-ink-2">{subtitle}</p>}
          </div>
          <button data-close onClick={onClose} className="-m-1 rounded-lg p-1 text-ink-2 hover:bg-black/5" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>
        <div className="px-6 py-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line bg-[#fbfbfc] px-6 py-4">{footer}</div>}
      </div>
    </div>
  );
}

// --- small helpers -----------------------------------------------------------------------------
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      icon={done ? Check : Copy}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const area = document.createElement('textarea');
          area.value = text;
          document.body.appendChild(area);
          area.select();
          document.execCommand('copy');
          area.remove();
        }
        setDone(true);
        window.setTimeout(() => setDone(false), 1600);
      }}
    >
      {done ? 'Copied' : label}
    </Button>
  );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[] }) {
  return (
    <div className="inline-flex rounded-xl bg-black/[0.05] p-1" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors',
            value === o.value ? 'bg-white text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** ‹ Sat, 5 Dec › with a date picker in the middle. Future days are not selectable. */
export function DateStepper({ date, max, onChange }: { date: string; max: string; onChange: (d: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="inline-flex h-10 items-center rounded-xl border border-black/10 bg-white shadow-[0_1px_1px_rgba(0,0,0,0.03)]">
      <button className="flex h-full items-center px-2.5 text-ink-2 hover:text-ink" onClick={() => onChange(addDays(date, -1))} aria-label="Previous day">
        <ChevronLeft className="size-4" />
      </button>
      <button className="relative h-full min-w-[124px] px-1 text-sm font-medium text-ink" onClick={() => input.current?.showPicker?.()}>
        {date === max ? `Today · ${fmtDate(date).split(',')[1]?.trim() ?? ''}` : fmtDate(date)}
        <input
          ref={input}
          type="date"
          value={date}
          max={max}
          onChange={(e) => e.target.value && onChange(e.target.value > max ? max : e.target.value)}
          className="pointer-events-none absolute inset-0 opacity-0"
          tabIndex={-1}
          aria-label="Pick a date"
        />
      </button>
      <button className="flex h-full items-center px-2.5 text-ink-2 hover:text-ink disabled:opacity-30" disabled={date >= max} onClick={() => onChange(addDays(date, 1))} aria-label="Next day">
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}

/** A small popover menu (click outside or Escape closes it). */
export function Menu({ trigger, children, align = 'right' }: { trigger: (open: boolean, toggle: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative inline-block">
      {trigger(open, () => setOpen((o) => !o))}
      {open && (
        <div className={cx('card absolute z-30 mt-1.5 min-w-[200px] p-1.5 shadow-xl shadow-black/10 animate-pop', align === 'right' ? 'right-0' : 'left-0')} role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onClick, children, icon }: { onClick: () => void; children: ReactNode; icon?: ReactNode }) {
  return (
    <button role="menuitem" onClick={onClick} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-ink hover:bg-black/[0.05]">
      {icon}
      {children}
    </button>
  );
}
