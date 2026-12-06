import { CircleCheck, CircleX, Info, TriangleExclamationPoint, X, type LucideIcon } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

type Tone = 'success' | 'error' | 'info' | 'warning';
interface Toast {
  id: number;
  title: string;
  description?: string;
  tone: Tone;
  icon?: LucideIcon;
  /** colour of the icon; defaults by tone */
  color?: string;
}

const ToastContext = createContext<(t: Omit<Toast, 'id'>) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

const TONES: Record<Tone, { icon: LucideIcon; color: string }> = {
  success: { icon: CircleCheck, color: '#0aac23' },
  error: { icon: CircleX, color: '#dc3c3d' },
  warning: { icon: TriangleExclamationPoint, color: '#d18e00' },
  info: { icon: Info, color: '#257de0' },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const push = useCallback(
    (t: Omit<Toast, 'id'>) => {
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-3), { ...t, id }]);
      window.setTimeout(() => dismiss(id), t.tone === 'error' ? 7000 : 4500);
    },
    [dismiss],
  );
  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-20 z-50 flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2 lg:bottom-4">
        {toasts.map((t) => {
          const tone = TONES[t.tone];
          const Icon = t.icon ?? tone.icon;
          return (
            <div key={t.id} className="card pointer-events-auto flex animate-slide-in items-start gap-3 p-3.5 shadow-lg shadow-black/5">
              <Icon className="mt-0.5 size-5 shrink-0" style={{ color: t.color ?? tone.color }} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink">{t.title}</p>
                {t.description && <p className="mt-0.5 text-[13px] text-ink-2">{t.description}</p>}
              </div>
              <button onClick={() => dismiss(t.id)} className="rounded-md p-0.5 text-ink-2 hover:bg-black/5" aria-label="Dismiss">
                <X className="size-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
