import React from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { Platform } from "react-native";
import { RecoverySettingsScreen } from "../../../client/settings";
import { SetupPanel } from "../../../client/setup-panel";
import { ActionTemplatePanel } from "../../../client/action-template-panel";
import { RecoveryRow } from "../../../client/status";
import { EventForm, TimingPicker } from "../../../client/hook-settings";
import { TargetConnectionEditor } from "../../../client/target-connection-editor";
import { UiLocaleProvider } from "../../../client/i18n";
import { RuleEditorScroll } from "../../../client/rule-select";
import { contrastRatio } from "../../../client/theme-contrast";
import { recoveryCatalog } from "../../../shared/contracts";
import { templateLibrarySchema } from "../../../shared/action-templates";

// In-memory host errors exercise display boundaries without a daemon or network requests.
export const useSettings = definition => definition.id === "recovery" ? host.recovery : host.library;
export const useWorkspaces = () => [];
export const useAgents = () => [];
export const useWorkspace = () => null;
export const useAgent = () => null;
export const useRpc = contract => async () => {
  if (contract.name === "setup.health" && host.setupResult) {
    if (host.setupError) throw new Error(host.raw || "fixture setup health unavailable");
    return host.setupResult;
  }
  if (host.webhookResult) return host.webhookResult;
  throw new Error(host.raw);
};
export const SettingsCard = ({ children }) => <div>{children}</div>;
export const SettingsSection = ({ title, trailing, children }) => <section><h2>{title}</h2>{trailing}{children}</section>;
export const SettingsSwitch = ({ label, value, onValueChange, disabled }) => <button role="switch" aria-checked={value} disabled={disabled} onClick={() => onValueChange(!value)}>{label}</button>;
export const SettingsAction = ({ actionLabel, onPress, disabled }) => <button onClick={onPress} disabled={disabled}>{actionLabel}</button>;
export const Icon = () => null;
export const useToast = () => ({ show() {} });
export const copyText = text => typeof navigator !== "undefined" && navigator.clipboard?.writeText
  ? navigator.clipboard.writeText(text)
  : Promise.reject(new Error("Clipboard unavailable"));
export const Modal = Object.assign(({ open, title, onOpenChange, children }) => open ? createPortal(
  <div role="dialog" aria-label={title} style={{
    position: "fixed", inset: 16, maxWidth: 740, margin: "0 auto", zIndex: 100,
    display: "flex", flexDirection: "column", background: "white", overflow: "hidden",
  }}>
    <button style={{ flexShrink: 0, alignSelf: "flex-end" }} aria-label="Close mock dialog" onClick={() => onOpenChange?.(false)}>×</button>
    {children}
  </div>,
  document.body,
) : null, { Content: ({ children, scrollable = true }) => (
  <div style={{ minHeight: 0, flex: 1, display: "flex", flexDirection: "column", overflow: scrollable ? "auto" : "hidden" }}>
    {host.resetModalLocale ? <UiLocaleProvider locale="zh-CN">{children}</UiLocaleProvider> : children}
  </div>
) });

const root = createRoot(document.getElementById("root"));
const theme = { colors: {
  surface0: "#fff", surface1: "#f5f5f5", surface2: "#eee", border: "#ddd",
  foreground: "#111", foregroundMuted: "#666", accent: "#2563eb", accentForeground: "#fff",
  statusSuccess: "#16a34a", statusWarning: "#a65d00", statusDanger: "#dc2626",
} };
const setupTheme = {
  ...theme,
  colors: { ...theme.colors, statusDanger: "#f87171" },
};
const layout = { compact: false };
const ready = values => ({ status: "ready", values, revision: "1", saving: false, saveError: null,
  async save() { return true; }, async reset() { return true; }, async reload() {} });
const SetupFixture = ({ rules, actions }) => (
  <div data-testid="setup-fixture" style={{ backgroundColor: setupTheme.colors.surface0 }}>
    <SetupPanel
      theme={setupTheme}
      host={{ id: "fixture-host", label: "Fixture host" }}
      revisionKey="setup-r1"
      rules={rules}
      actions={actions}
      disabled
    />
  </div>
);

export const host = {
  raw: "", recovery: null, library: null, sequence: 0, scene: null, locale: "zh-CN", webhookResult: null, resetModalLocale: false,
  setupResult: null, setupError: false,
  contrastRatio,
  // Simulate a platform branch in this page only; this is not a native renderer.
  simulateSettingsPlatform(platform) { Platform.OS = platform; },
  setLanguage(locale) {
    this.locale = locale;
    root.render(<UiLocaleProvider key={this.sequence} locale={locale}>{this.scene}</UiLocaleProvider>);
  },
  open(kind, locale, raw) {
    this.raw = raw;
    this.webhookResult = kind === "webhook-success"
      ? { ok: true, status: 200, durationMs: 42, message: "测试通知已送达（HTTP 200，耗时 42 ms）" }
      : null;
    this.recovery = ready(recoveryCatalog.schema.parse({ rules: [] }));
    this.library = ready(templateLibrarySchema.parse({}));
    let scene;
    if (kind === "settings-save") {
      this.recovery.saveError = raw;
      scene = <RecoverySettingsScreen theme={theme} layout={layout} host={{ id: "fixture-host", label: "Fixture host" }} />;
    } else if (kind === "guard-save" || kind === "target-save") {
      this.resolveTargetSave = null;
      if (kind === "target-save") this.recovery.values = recoveryCatalog.schema.parse({ rules: [{
        id: "fixture-rule", enabled: true, providers: ["codex"], trigger: { errorCodes: ["fixture"] },
        actions: [{ type: "note", text: "fixture" }],
      }] });
      this.recovery.save = kind === "guard-save" ? async () => { this.recovery.saveError = raw; return false; }
        : () => new Promise(resolve => { this.resolveTargetSave = ok => {
          if (!ok) this.recovery.saveError = "fixture target write rejected";
          resolve(ok);
        }; });
      scene = <RecoverySettingsScreen theme={theme} layout={layout} host={{ id: "fixture-host", label: "Fixture host" }} />;
    } else if (kind.startsWith("library")) {
      if (kind === "library-load") this.library = { status: "error", error: raw, async reload() {} };
      if (kind === "library-save") this.library.save = async () => { throw new Error(raw); };
      if (kind === "library-save-message") {
        this.library.saveError = raw;
        this.library.save = async () => false;
      }
      scene = <ActionTemplatePanel state={this.library} theme={theme} compact={false} compactTable={false} targets={[]} onManageTargets={() => {}} />;
    } else if (kind.startsWith("webhook")) {
      scene = <RuleEditorScroll theme={theme} compact={false}><TargetConnectionEditor target={{ kind: "webhook", id: "test", url: "https://example.invalid" }} theme={theme} rawFields={{}} change={() => {}} /></RuleEditorScroll>;
    } else if (kind === "event-form") {
      const rule = { id: "test", enabled: true, event: "completed", providers: [], tests: [[{ field: "provider", op: "regex", value: "[" }]], actions: [{ type: "note", text: "取消" }] };
      scene = <RuleEditorScroll theme={theme} compact={false}>
        <TimingPicker value="completed" choices={["completed", "canceled"]} theme={theme} change={() => {}} />
        <EventForm rule={rule} config={{ ...this.recovery.values, hookRules: [rule] }} theme={theme} compact={false} templates={[]} currentHookIndex={0} change={() => {}} />
      </RuleEditorScroll>;
    } else if (kind === "setup-panel") {
      this.setupResult = { effective: "ready", enabled: false };
      this.setupError = false;
      scene = <SetupFixture rules="loading" actions="loading" />;
    } else {
      const data = kind === "timeline-recovery" ? { agentId: "A", incidentId: "", phase: "paused", reason: raw, updatedAt: 1 }
        : { executionId: "run", state: "failed", step: raw, summary: raw, updatedAt: 1 };
      scene = <RecoveryRow item={{ data }} theme={theme} />;
    }
    this.scene = scene;
    this.sequence++;
    this.setLanguage(locale);
  },
  updateSetupAvailability(rules, actions) {
    this.scene = <SetupFixture rules={rules} actions={actions} />;
    this.setLanguage(this.locale);
  },
};
