import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Info } from 'lucide-react';

export type ToastKind = 'success' | 'error' | 'warn' | 'info';

export interface ToastItem {
  id: string;
  kind: ToastKind;
  text: string;
  sticky?: boolean;
}

interface ToastContextValue {
  notify: (kind: ToastKind, text: string, opts?: { sticky?: boolean; durationMs?: number }) => void;
  dismiss: (id: string) => void;
  clearAll: () => void;
}

const ToastContext = createContext<ToastContextValue>({
  notify: () => {},
  dismiss: () => {},
  clearAll: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    setToasts([]);
  }, []);

  const notify = useCallback(
    (kind: ToastKind, text: string, opts?: { sticky?: boolean; durationMs?: number }) => {
      const clean = String(text || '').trim();
      if (!clean) return;
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const sticky = opts?.sticky ?? false;
      setToasts((prev) => [...prev.filter((t) => t.text !== clean).slice(-3), { id, kind, text: clean, sticky }]);
      if (!sticky) {
        const ms = opts?.durationMs ?? (kind === 'error' ? 7000 : 4000);
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, ms);
      }
    },
    []
  );

  return (
    <ToastContext.Provider value={{ notify, dismiss, clearAll }}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-4 left-4 right-4 sm:left-auto sm:right-auto sm:left-6 sm:w-96 z-[70] space-y-2 pointer-events-none no-print"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto p-3.5 rounded-2xl shadow-lg border text-xs font-bold flex items-start gap-2.5 ${
                t.kind === 'success'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                  : t.kind === 'error'
                  ? 'bg-red-50 border-red-300 text-red-950'
                  : t.kind === 'warn'
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-slate-900 border-slate-700 text-white'
              }`}
            >
              {t.kind === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />}
              {(t.kind === 'error' || t.kind === 'warn') && (
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${t.kind === 'error' ? 'text-red-600' : 'text-amber-600'}`}
                />
              )}
              {t.kind === 'info' && <Info className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />}
              <span className="flex-1 leading-relaxed">{t.text}</span>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="opacity-65 hover:opacity-100 cursor-pointer shrink-0"
                aria-label="إغلاق الإشعار"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
