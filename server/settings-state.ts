import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginSettingsState } from "@getpaseo/plugin/server";
import { actionTemplates, resolveShortcutSettings, viewTemplates, type ActionTemplate } from "../shared/action-templates";
import { preferences, viewRecovery, type RecoverySettings } from "../shared/contracts";

export type SettingsReadState =
  | PluginSettingsState<typeof preferences.schema>
  | { status: "error" | "loading"; revision?: string; error?: string };

export type LibraryReadState =
  | PluginSettingsState<typeof actionTemplates.schema>
  | { status: "error" | "loading"; revision?: string; error?: string };

export interface SettingsSource<State> {
  read(): Promise<State>;
  subscribe(listener: (state: State) => void | Promise<void>): PluginCleanup;
}

type ExecutableConfig = Pick<RecoverySettings, "enabled" | "rules" | "hookRules" | "actionLists">;

function executableRules(config: ExecutableConfig) {
  return config.enabled ? [...config.rules, ...config.hookRules].filter(rule => rule.enabled) : [];
}

/** Only dependencies consumed by enabled rules can make automatic execution unsafe. */
export function hasShortcutReference(config: ExecutableConfig): boolean {
  const lists = new Map(config.actionLists.map(list => [list.id, list]));
  return executableRules(config).some(rule =>
    (lists.get(rule.actionListId ?? "")?.actions ?? rule.actions).some(action => Boolean(action.shortcutId)));
}

/**
 * Coordinates recovery settings and the action template library so unavailable or non-ready library
 * states retain the last valid template snapshot instead of silently dropping shortcut rules.
 */
export function createSettingsCoordinator(
  settings: SettingsSource<SettingsReadState>,
  library: SettingsSource<LibraryReadState>,
) {
  let recovery: RecoverySettings | null = null;
  let actions: ActionTemplate[] | null = null;
  let libraryAvailable = false;
  let recoveryChanges = 0;
  let actionChanges = 0;

  const applyRecovery = (state: SettingsReadState) => {
    recovery = state.status === "ready" ? viewRecovery(state.values).values : null;
  };

  const applyLibrary = (state: LibraryReadState) => {
    if (state.status === "ready") {
      actions = viewTemplates(state.values).values.templates;
      libraryAvailable = true;
      return;
    }
    libraryAvailable = false;
    // Never wipe a loaded template snapshot when the library enters a non-ready state.
    console.error("Action templates unavailable; retaining last valid snapshot", {
      status: state.status,
      error: "error" in state ? state.error : undefined,
    });
  };

  const resolveCurrent = ():
    | { ok: true; values: RecoverySettings }
    | { ok: false; reason: "invalid_settings" | "library_unavailable" } => {
    if (!recovery) return { ok: false, reason: "invalid_settings" };
    if (actions === null) {
      if (hasShortcutReference(recovery)) return { ok: false, reason: "library_unavailable" };
      return { ok: true, values: resolveShortcutSettings(recovery, []).values };
    }
    const resolved = resolveShortcutSettings(recovery, actions);
    const consumers = new Set(executableRules(recovery).map(rule => rule.id));
    if (!libraryAvailable && resolved.issues.some(issue => consumers.has(issue.ruleId))) {
      return { ok: false, reason: "library_unavailable" };
    }
    return { ok: true, values: resolved.values };
  };

  const effectiveSettings = (): RecoverySettings | null => {
    const resolved = resolveCurrent();
    return resolved.ok ? resolved.values : null;
  };

  const readSettings = async (): Promise<RecoverySettings> => {
    const previousRecovery = recoveryChanges;
    const previousActions = actionChanges;
    const [stored, catalog] = await Promise.all([
      settings.read(),
      library.read().catch(error => {
        console.error("Failed to read action templates; retaining last valid snapshot", error);
        return null;
      }),
    ]);
    // A subscription may already have delivered a newer revision while the other read was pending.
    if (previousRecovery === recoveryChanges) applyRecovery(stored);
    if (previousActions === actionChanges) {
      if (catalog !== null) applyLibrary(catalog);
      else libraryAvailable = false;
    }

    const resolved = resolveCurrent();
    if (!resolved.ok) {
      throw new Error(
        resolved.reason === "invalid_settings"
          ? "插件设置无效，自动恢复已暂停"
          : "动作模板库暂不可用，已暂停自动规则",
      );
    }
    return resolved.values;
  };

  const subscribe = (onChange: (current: RecoverySettings | null) => void): PluginCleanup => {
    const stopSettings = settings.subscribe(state => {
      recoveryChanges++;
      applyRecovery(state);
      onChange(effectiveSettings());
    });
    const stopLibrary = library.subscribe(state => {
      actionChanges++;
      applyLibrary(state);
      onChange(effectiveSettings());
    });
    return () => {
      stopSettings();
      stopLibrary();
    };
  };

  return { effectiveSettings, readSettings, subscribe };
}
