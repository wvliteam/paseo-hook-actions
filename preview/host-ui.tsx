import { Children, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { IconProps, ModalContentProps, ModalProps, SettingsSectionProps, SettingsSelectProps, SettingsSwitchProps } from "@getpaseo/plugin/client/ui";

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

function PreviewModal({ title, open, onOpenChange, children }: ModalProps) {
  if (!open) return null;
  return createPortal(<div className="rule-select-backdrop" onClick={() => onOpenChange(false)}>
    <section className="rule-select-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}>
      <header><strong>{title}</strong><button aria-label="关闭" onClick={() => onOpenChange(false)}>×</button></header>
      {children}
    </section>
  </div>, document.getElementById("preview-overlays")!);
}

function PreviewModalContent({ children, scrollable = true }: ModalContentProps) {
  return <div className={scrollable ? "rule-select-options" : "rule-modal-viewport"}>{children}</div>;
}

export const Modal = Object.assign(PreviewModal, { Content: PreviewModalContent });

export function Icon({ name, size = 18, color = "currentColor" }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    {name === "Search" ? <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></> : name === "ChevronDown" ? <path d="m6 9 6 6 6-6" /> : name === "GripVertical" ? <>
      {[5, 12, 19].flatMap(y => [9, 15].map(x => <circle key={`${x}-${y}`} cx={x} cy={y} r="1" />))}
    </> : name === "Pencil" ? <><path d="m16 3 5 5L8 21H3v-5Z" /><path d="m14 5 5 5" /></> : name === "Trash2" ? <><path d="M3 6h18M9 6V4h6v2M5 6l1 15h12l1-15M10 10v7M14 10v7" /></> : <path d="M6 6h12v12H6z" />}
  </svg>;
}
