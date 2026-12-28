import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { actionTemplates, templateCatalog } from "../shared/action-templates";
import type { SettingsState } from "@getpaseo/plugin/client";
import { recoveryCatalog, settingsSchema, type RecoverySettings } from "../shared/contracts";
import { DEFAULT_RECOVERY_RULES, initialConditions } from "../shared/rules";
import { ruleVersions } from "../shared/rule-versions";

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

function usePreviewDocument<S extends z.ZodType>(key: string, schema: S, defaults: () => z.output<S>) {
  const loadValues = (): z.output<S> => {
    try {
      const stored = localStorage.getItem(key);
      const parsed = stored && schema.safeParse(JSON.parse(stored));
      if (parsed && parsed.success) return parsed.data;
    } catch { /* A restricted browser still supports an in-memory preview. */ }
    return defaults();
  };
  const [values, setValues] = useState(loadValues);
  const revision = useRef(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const accept = (next: z.output<S>) => {
    revision.current += 1;
    setValues(() => next);
    setSaveError(null);
  };
  const persist = (next: z.output<S>) => {
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch {
      setSaved(false);
      setSaveError("无法写入预览存储。请允许浏览器使用站点存储后重试。");
      return false;
    }
    accept(next);
    return true;
  };
  const resetDemo = () => { setSaved(false); return persist(defaults()); };
  const state: SettingsState<S> = {
    status: "ready", values, revision: String(revision.current), saving: false, saveError,
    async save(next, expectedRevision) {
      if (expectedRevision !== String(revision.current)) {
        setSaveError("预览数据已更新，请重新打开后重试。");
        return false;
      }
      const parsed = schema.safeParse(next);
      if (!parsed.success) { setSaveError(parsed.error.message); return false; }
      const json = z.json().safeParse(parsed.data);
      if (!json.success) { setSaveError(json.error.issues.map(issue => issue.message).join("\n")); return false; }
      if (!persist(parsed.data)) return false;
      setSaved(true);
      return true;
    },
    async reset() { return resetDemo(); },
    async reload() { accept(loadValues()); setSaved(false); },
  };
  return { state, resetDemo, saved };
}

type PreviewSettings = {
  versions: SettingsState<typeof ruleVersions.schema>;
  recovery: SettingsState<typeof recoveryCatalog.schema>; library: SettingsState<typeof templateCatalog.schema>;
  resetDemo(): void; saved: boolean; saveFailed: boolean;
};
const PreviewContext = createContext<PreviewSettings | null>(null);
export function PreviewSettingsProvider({ children }: { children: ReactNode }) {
  const recovery = usePreviewDocument(storageKey, recoveryCatalog.schema, () => recoveryCatalog.schema.parse(demoValues()));
  const library = usePreviewDocument("paseo-action-templates-h5-preview-v1", templateCatalog.schema, () => templateCatalog.schema.parse({}));
  const versions = usePreviewDocument("paseo-rule-versions-h5-preview-v1", ruleVersions.schema, () => ({ versions: [] }));
  return <PreviewContext.Provider value={{
    recovery: recovery.state,
    library: library.state,
    versions: versions.state,
    saved: recovery.saved || library.saved || versions.saved,
    saveFailed: !!(recovery.state.saveError || library.state.saveError || versions.state.saveError),
    resetDemo() {
      recovery.resetDemo();
      library.resetDemo();
      versions.resetDemo();
    },
  }}>{children}</PreviewContext.Provider>;
}

export function usePreviewSettings() {
  const state = useContext(PreviewContext);
  if (!state) throw new Error("PreviewSettingsProvider is required");
  return state;
}

export function useSettings(definition: { id: string }) {
  const preview = usePreviewSettings();
  if (definition.id === ruleVersions.id) return preview.versions;
  return definition.id === actionTemplates.id ? preview.library : preview.recovery;
}

export function useWorkspaces() { return [{ id: "preview-workspace" }]; }
export function useWorkspace(id: string | { id: string }, select: (w: { title: string; name: string }) => string) {
  return (typeof id === "string" ? id : id.id) === "preview-workspace" ? select({ title: "预览工作区", name: "预览工作区" }) : null;
}

export function useAgents(query?: { hosts?: readonly string[] }) {
  const override = (globalThis as { __paseoPreviewAgents?: Array<{ key: string; title: string; items: Array<{ id: string }> }> }).__paseoPreviewAgents;
  if (override) return override;
  return !query?.hosts || query.hosts.includes("h5-preview") ? [{ key: "preview-session", title: "Preview session", items: [{ id: "preview-session" }] }] : [];
}
export function useAgent(id: string, select: (a: { title: string }) => unknown) {
  return id === "preview-session" ? select({ title: "Preview session" }) : null;
}
export function useRpc(contract: { name: string }) {
  const preview = usePreviewSettings();
  return async (input: unknown) => {
    const custom = (globalThis as { __paseoPreviewRpc?: (name: string, payload: unknown) => Promise<unknown> }).__paseoPreviewRpc;
    if (custom) return custom(contract.name, input);
    if (contract.name === "setup.health") return preview.recovery.status === "ready" ? { effective: "ready", enabled: preview.recovery.values.enabled } : { effective: "unavailable" };
    if (contract.name === "hooks.observe-rules") return { state: "off", startedAt: null, expiresAt: null, entries: [] };
    if (contract.name === "targets.test-webhook") {
      return { ok: true, status: 200, durationMs: 42, message: "预览模式模拟测试成功（HTTP 200，耗时 42 ms）" };
    }
    throw new Error(`预览模式未实现 RPC：${contract.name}`);
  };
}
