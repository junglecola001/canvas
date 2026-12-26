import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { t } from '../i18n';
import { useUiStore, type ToastTone } from '../stores/ui';
import { Button, cn } from './primitives';

const TOAST_ICONS: Record<ToastTone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle
};

const TOAST_STYLES: Record<ToastTone, string> = {
  info: 'text-info',
  success: 'text-ok',
  error: 'text-err',
  warning: 'text-warn'
};

export function Toasts() {
  const toasts = useUiStore((state) => state.toasts);
  const dismiss = useUiStore((state) => state.dismissToast);
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[70] flex w-[340px] flex-col gap-2" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = TOAST_ICONS[toast.tone];
        return (
          <div
            key={toast.id}
            role="status"
            className="animate-pop pointer-events-auto flex items-start gap-2.5 rounded-xl border border-line bg-panel px-3.5 py-2.5 shadow-[var(--shadow-md)]"
          >
            <Icon className={cn('mt-0.5 h-4 w-4 flex-none', TOAST_STYLES[toast.tone])} />
            <div className="min-w-0 flex-1 text-[12.5px] leading-snug break-words text-ink">{toast.message}</div>
            <button type="button" aria-label={t('common.close')} className="text-ink3 hover:text-ink" onClick={() => dismiss(toast.id)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function ConfirmHost() {
  const confirmState = useUiStore((state) => state.confirmState);
  const resolveConfirm = useUiStore((state) => state.resolveConfirm);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (confirmState) setChecked(false);
  }, [confirmState]);

  useEffect(() => {
    if (!confirmState) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') resolveConfirm(false, false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmState, resolveConfirm]);

  if (!confirmState) return null;
  const danger = confirmState.tone === 'danger';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-6 backdrop-blur-[2px]" role="presentation">
      <div role="alertdialog" aria-modal="true" className="animate-pop w-full max-w-[420px] rounded-2xl border border-line bg-panel p-5 shadow-[var(--shadow-lg)]">
        <div className="flex items-start gap-3">
          <div className={cn('flex h-9 w-9 flex-none items-center justify-center rounded-xl', danger ? 'bg-errsoft text-err' : 'bg-accentsoft text-accent')}>
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-[14px] font-semibold text-ink">{confirmState.title}</h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed whitespace-pre-line text-ink2">{confirmState.message}</p>
            {confirmState.checkboxLabel && (
              <label className="mt-3 flex cursor-pointer items-start gap-2 text-[12.5px] text-ink2">
                <input type="checkbox" className="mt-0.5" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
                <span>{confirmState.checkboxLabel}</span>
              </label>
            )}
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => resolveConfirm(false, false)}>
            {confirmState.cancelLabel ?? t('common.cancel')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} data-autofocus onClick={() => resolveConfirm(true, checked)}>
            {confirmState.confirmLabel ?? t('common.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Lightbox() {
  const lightbox = useUiStore((state) => state.lightbox);
  const close = useUiStore((state) => state.closeLightbox);
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox, close]);
  if (!lightbox) return null;
  return (
    <div className="fixed inset-0 z-[65] flex flex-col items-center justify-center bg-black/80 p-8 backdrop-blur-sm" onClick={close} role="presentation">
      <button
        type="button"
        aria-label={t('common.close')}
        className="absolute top-4 right-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white/90 hover:bg-white/20"
        onClick={close}
      >
        <X className="h-4.5 w-4.5" />
      </button>
      {lightbox.title && <div className="mb-3 max-w-[80vw] truncate text-[13px] text-white/80">{lightbox.title}</div>}
      <img src={lightbox.url} alt={lightbox.title ?? ''} className="max-h-[82vh] max-w-[88vw] rounded-lg object-contain shadow-2xl" onClick={(event) => event.stopPropagation()} />
    </div>
  );
}
