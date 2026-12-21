import { useI18n } from "../client/i18n";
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
  const { tx } = useI18n();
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
      // A target dialog can open above a rule editor. Only the top dialog owns Escape and Tab.
      const dialogs = document.querySelectorAll("#preview-overlays [role=dialog]");
      if (dialog !== dialogs.item(dialogs.length - 1)) return;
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
      <header><strong>{title}</strong><button type="button" aria-label={tx("关闭")} onClick={() => onOpenChange(false)}>×</button></header>
      {children}
    </section>
  </div>, document.getElementById("preview-overlays")!);
}

function PreviewModalContent({ children, scrollable = true }: ModalContentProps) {
  return <div className={scrollable ? "rule-select-options" : "rule-modal-viewport"}>{children}</div>;
}

export const Modal = Object.assign(PreviewModal, { Content: PreviewModalContent });

type ToastEntry = {
  id: number;
  message: string;
  variant: NonNullable<ToastOptions["variant"]>;
  remainingMs: number;
  startedAt: number | null;
  hovered: boolean;
  focusWithin: boolean;
  timer?: number;
};
let nextToastId = 1;
const toastListeners = new Set<(entries: ToastEntry[]) => void>();
let toastEntries: ToastEntry[] = [];

function notifyToasts() {
  const snapshot = [...toastEntries];
  for (const listener of toastListeners) listener(snapshot);
}

function dismissToast(id: number) {
  const entry = toastEntries.find(item => item.id === id);
  if (!entry) return;
  if (entry.timer !== undefined) window.clearTimeout(entry.timer);
  toastEntries = toastEntries.filter(item => item.id !== id);
  notifyToasts();
}

function scheduleToast(entry: ToastEntry) {
  if (entry.timer !== undefined) window.clearTimeout(entry.timer);
  entry.startedAt = Date.now();
  entry.timer = window.setTimeout(() => dismissToast(entry.id), Math.max(250, entry.remainingMs));
}

function setToastPause(id: number, source: "hovered" | "focusWithin", active: boolean) {
  const entry = toastEntries.find(item => item.id === id);
  if (!entry) return;
  entry[source] = active;
  if (entry.hovered || entry.focusWithin) {
    if (entry.startedAt === null) return;
    if (entry.timer !== undefined) window.clearTimeout(entry.timer);
    entry.timer = undefined;
    entry.remainingMs = Math.max(250, entry.remainingMs - (Date.now() - entry.startedAt));
    entry.startedAt = null;
  } else if (entry.startedAt === null) {
    scheduleToast(entry);
  }
}

function emitToast(message: string, options?: ToastOptions) {
  const id = nextToastId++;
  const variant = options?.variant ?? "default";
  const remainingMs = options?.durationMs ?? 2800;
  const entry: ToastEntry = { id, message, variant, remainingMs, startedAt: null, hovered: false, focusWithin: false };
  for (const dropped of toastEntries.slice(0, Math.max(0, toastEntries.length - 2))) {
    if (dropped.timer !== undefined) window.clearTimeout(dropped.timer);
  }
  toastEntries = [...toastEntries.slice(-2), entry];
  scheduleToast(entry);
  notifyToasts();
}

export function PreviewToastViewport() {
  const { tx } = useI18n();
  const [entries, setEntries] = useState<ToastEntry[]>(toastEntries);
  useEffect(() => {
    toastListeners.add(setEntries);
    return () => { toastListeners.delete(setEntries); };
  }, []);
  const target = document.getElementById("preview-overlays");
  if (!entries.length || !target) return null;
  return createPortal(<div className="preview-toast-stack" aria-live="polite" aria-atomic="true">
    {entries.map(entry => <div
      key={entry.id}
      role={entry.variant === "error" ? "alert" : "status"}
      className={`preview-toast preview-toast-${entry.variant}`}
      onMouseEnter={() => setToastPause(entry.id, "hovered", true)}
      onMouseLeave={() => setToastPause(entry.id, "hovered", false)}
      onFocus={() => setToastPause(entry.id, "focusWithin", true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setToastPause(entry.id, "focusWithin", false);
        }
      }}
    >
      <span className="preview-toast-message">{entry.message}</span>
      <button type="button" className="preview-toast-close" aria-label={tx("关闭提示")} onClick={() => dismissToast(entry.id)}>×</button>
    </div>)}
  </div>, target);
}

const previewToastApi: ToastApi = {
  show(message, options) { emitToast(message, options); },
  error(message) { emitToast(message, { variant: "error", durationMs: 4000 }); },
};

export function useToast(): ToastApi {
  return previewToastApi;
}

export function copyText(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return Promise.reject(new Error("Clipboard unavailable"));
}

export function Icon({ name, size = 18, color = "currentColor" }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === "Search" ? <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></>
      : name === "ChevronDown" ? <path d="m6 9 6 6 6-6" />
      : name === "ChevronUp" ? <path d="m18 15-6-6-6 6" />
      : name === "ChevronRight" ? <path d="m9 6 6 6-6 6" />
      : name === "MoreHorizontal" ? <><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></>
      : name === "ShieldCheck" ? <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z" /><path d="m8 12 3 3 5-6" /></>
      : name === "Plus" ? <path d="M12 5v14M5 12h14" />
      : name === "Copy" ? <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>
      : name === "X" ? <path d="M18 6 6 18M6 6l12 12" />
      : name === "Check" ? <path d="M5 13l4 4L19 7" />
      : name === "GripVertical" ? <>{[5, 12, 19].flatMap(y => [9, 15].map(x => <circle key={`${x}-${y}`} cx={x} cy={y} r="1" />))}</>
      : name === "Pencil" ? <><path d="m16 3 5 5L8 21H3v-5Z" /><path d="m14 5 5 5" /></>
      : name === "Trash2" ? <><path d="M3 6h18M9 6V4h6v2M5 6l1 15h12l1-15M10 10v7M14 10v7" /></>
      : name === "Info" ? <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7h.01" /></>
      : <path d="M6 6h12v12H6z" />}
  </svg>;
}
