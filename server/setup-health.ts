import type { PluginServerContext } from "@getpaseo/plugin/server";
import { setupHealthRpc } from "../shared/setup-health";
import type { createSettingsCoordinator } from "./settings-state";

export async function readSetupHealth(settingsState: Pick<ReturnType<typeof createSettingsCoordinator>, "readSettings">) {
  try {
    const effective = await settingsState.readSettings();
    return { effective: "ready", enabled: effective.enabled } as const;
  } catch {
    return { effective: "unavailable" } as const;
  }
}

/** Read-only; does not send probe traffic or expose host/configuration details. */
export function registerSetupHealth(server: PluginServerContext, settingsState: Parameters<typeof readSetupHealth>[0]) {
  server.handle(setupHealthRpc, () => readSetupHealth(settingsState));
}
