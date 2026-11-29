import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { IconProps, ModalContentProps, ModalProps, SettingsSectionProps, SettingsSelectProps, SettingsSwitchProps, ToastApi, ToastOptions } from "@getpaseo/plugin/client/ui";

// Browser equivalents for controls supplied at runtime by the Paseo host.
export function SettingsSection({ title, info, trailing, children, testID }: SettingsSectionProps) {
  return <section className="settings-section" data-testid={testID}>
    <div className="section-heading"><h2>{title}</h2>{info}{trailing}</div>
    {children}
  </section>;
}

export function SettingsCard({ children, testID }: { children: ReactNode; testID?: string }) {
  return <div className="settings-card" data-testid={testID}>
    {Children.toArray(children).map((child, index) => <div className="settings-card-item" key={index}>{child}</div>)}
  </div>;
}

export function SettingsSelect<Value extends string>({ label, hint, error, value, options, onValueChange, disabled, testID }: SettingsSelectProps<Value>) {
  return <label className="settings-control" data-testid={testID}>
    <span className="control-copy"><span>{label}</span>{hint && <small>{hint}</small>}</span>
    <select aria-label={label} value={value} disabled={disabled} onChange={event => onValueChange(event.target.value as Value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    {error && <small role="alert">{error}</small>}
  </label>;
}

export function SettingsSwitch({ label, hint, error, value, onValueChange, disabled, testID }: SettingsSwitchProps) {
  return <label className="settings-control settings-switch" data-testid={testID}>
    <span className="control-copy"><span>{label}</span>{hint && <small>{hint}</small>}</span>
    <input type="checkbox" role="switch" aria-label={label} checked={value} disabled={disabled} onChange={event => onValueChange(event.target.checked)} />
    {error && <small role="alert">{error}</small>}
  </label>;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[role="button"]:not([aria-disabled="true"])',
  '[role="checkbox"]:not([aria-disabled="true"])',
  '[role="radio"]:not([aria-disabled="true"])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(el => {
    if (el.getAttribute("aria-disabled") === "true") return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
  });
}

function PreviewModal({ title, open, onOpenChange, children }: ModalProps) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog) {
      const focusable = getFocusable(dialog);
      const preferred = focusable.find(el => !el.matches("header > button")) ?? focusable[0] ?? dialog;
      preferred.focus();
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onOpenChangeRef.current(false);
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = getFocusable(dialogRef.current);
      if (!focusable.length) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!active || active === first || !dialogRef.current.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !dialogRef.current.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous && previous.isConnected) {
        requestAnimationFrame(() => { if (previous.isConnected) previous.focus(); });
      }
    };
  }, [open]);

  if (!open) return null;
  return createPortal(<div className="rule-select-backdrop" onClick={() => onOpenChange(false)}>
    <section ref={dialogRef} tabIndex={-1} className="rule-select-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}>
      <header><strong>{title}</strong><button type="button" aria-label="关闭" onClick={() => onOpenChange(false)}>×</button></header>
      {children}
    </section>
  </div>, document.getElementById("preview-overlays")!);
}

function PreviewModalContent({ children, scrollable = true }: ModalContentProps) {
  return <div className={scrollable ? "rule-select-options" : "rule-modal-viewport"}>{children}</div>;
}

export const Modal = Object.assign(PreviewModal, { Content: PreviewModalContent });

type ToastEntry = { id: number; message: string; variant: NonNullable<ToastOptions["variant"]> };
let nextToastId = 1;
const toastListeners = new Set<(entries: ToastEntry[]) => void>();
let toastEntries: ToastEntry[] = [];

function emitToast(message: string, options?: ToastOptions) {
  const id = nextToastId++;
  const variant = options?.variant ?? "default";
  toastEntries = [...toastEntries.slice(-2), { id, message, variant }];
  for (const listener of toastListeners) listener(toastEntries);
  const duration = options?.durationMs ?? 2800;
  window.setTimeout(() => {
    toastEntries = toastEntries.filter(entry => entry.id !== id);
    for (const listener of toastListeners) listener(toastEntries);
  }, duration);
}

export function PreviewToastViewport() {
  const [entries, setEntries] = useState<ToastEntry[]>(toastEntries);
  useEffect(() => {
    toastListeners.add(setEntries);
    return () => { toastListeners.delete(setEntries); };
  }, []);
  const target = document.getElementById("preview-overlays");
  if (!entries.length || !target) return null;
  return createPortal(<div className="preview-toast-stack" aria-live="polite" aria-atomic="true">
    {entries.map(entry => <div key={entry.id} role={entry.variant === "error" ? "alert" : "status"} className={`preview-toast preview-toast-${entry.variant}`}>{entry.message}</div>)}
  </div>, target);
}

const previewToastApi: ToastApi = {
  show(message, options) { emitToast(message, options); },
  error(message) { emitToast(message, { variant: "error", durationMs: 4000 }); },
};

export function useToast(): ToastApi {
  return previewToastApi;
}

export function Icon({ name, size = 18, color = "currentColor" }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    {name === "Search" ? <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></> : name === "ChevronDown" ? <path d="m6 9 6 6 6-6" /> : name === "X" ? <path d="M18 6 6 18M6 6l12 12" /> : name === "Check" ? <path d="M5 13l4 4L19 7" /> : name === "GripVertical" ? <>
      {[5, 12, 19].flatMap(y => [9, 15].map(x => <circle key={`${x}-${y}`} cx={x} cy={y} r="1" />))}
    </> : name === "Pencil" ? <><path d="m16 3 5 5L8 21H3v-5Z" /><path d="m14 5 5 5" /></> : name === "Trash2" ? <><path d="M3 6h18M9 6V4h6v2M5 6l1 15h12l1-15M10 10v7M14 10v7" /></> : name === "Info" ? <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7h.01" /></> : <path d="M6 6h12v12H6z" />}
  </svg>;
}
