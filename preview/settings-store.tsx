import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import type { SettingsState } from "@getpaseo/plugin/client";
import { settingsSchema, type RecoverySettings } from "../shared/contracts";
import { DEFAULT_RECOVERY_RULES, initialConditions } from "../shared/rules";

// This store is only bundled by preview/vite.config.ts. It never contacts Paseo.
const storageKey = "paseo-recovery-h5-preview-v1";
const demoValues = (): RecoverySettings => settingsSchema.parse({
  rules: [
    ...DEFAULT_RECOVERY_RULES.map(rule => ({ ...rule, conditions: initialConditions(rule) })),
    {
      id: "context-window-recovery", enabled: true, providers: ["*"],
      trigger: { errorCodes: [], messageContains: [] },
      conditions: [[
        { field: "provider", op: "equal", value: "codex" },
        { field: "error.message", op: "wildcard", value: "*context*exceeded*" },
      ]],
      actions: [{ type: "command", command: "compact" }, { type: "continue", prompt: "请依据压缩后的上下文继续未完成的任务。" }],
    },
    {
      id: "transient-error-prompt", enabled: false, providers: ["*"],
      trigger: { errorCodes: [], messageContains: [] },
      conditions: [[{ field: "error.message", op: "regex", value: "timeout|temporarily unavailable" }]],
      actions: [{ type: "prompt", prompt: "请检查当前进度，再继续尚未完成的任务。" }],
    },
  ],
});

function loadValues() {
  try {
    const stored = localStorage.getItem(storageKey);
    const parsed = stored && settingsSchema.safeParse(JSON.parse(stored));
    if (parsed && parsed.success) return parsed.data;
  } catch { /* A restricted browser still supports an in-memory preview. */ }
  return demoValues();
}

type PreviewSettings = SettingsState<typeof settingsSchema> & { resetDemo(): void; saved: boolean };
const PreviewContext = createContext<PreviewSettings | null>(null);

export function PreviewSettingsProvider({ children }: { children: ReactNode }) {
  const [values, setValues] = useState(loadValues);
  const revision = useRef(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const commit = (next: RecoverySettings) => {
    revision.current += 1;
    setValues(next);
    setSaveError(null);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Memory only. */ }
  };
  const state: PreviewSettings = {
    status: "ready", values, revision: String(revision.current), saving: false, saveError, saved,
    async save(next, expectedRevision) {
      if (expectedRevision !== String(revision.current)) {
        setSaveError("预览数据已更新，请放弃草稿后重试。");
        return false;
      }
      const parsed = settingsSchema.safeParse(next);
      if (!parsed.success) { setSaveError(parsed.error.message); return false; }
      commit(parsed.data);
      setSaved(true);
      return true;
    },
    async reset() { commit(demoValues()); setSaved(false); return true; },
    async reload() { commit(loadValues()); },
    resetDemo() { commit(demoValues()); setSaved(false); },
  };
  return <PreviewContext.Provider value={state}>{children}</PreviewContext.Provider>;
}

export function usePreviewSettings() {
  const state = useContext(PreviewContext);
  if (!state) throw new Error("PreviewSettingsProvider is required");
  return state;
}

// Vite aliases just the host settings hook; the complete plugin screen is reused.
export function useSettings(_definition: unknown) { return usePreviewSettings(); }
