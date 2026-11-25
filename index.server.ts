import type { PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Controller } from "./server/controller";
import { sessionFor } from "./server/paseo-session";
import { Store } from "./server/store";
import { cancelRpc, inspectRpc, PLUGIN_ID, preferences, retryRpc } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  const home = resolve(process.env.PASEO_HOME ?? join(homedir(), ".paseo"));
  const controller = new Controller(new Store(join(home, "plugin-data", PLUGIN_ID)), async () => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error("插件设置无效，自动恢复已暂停");
    return state.values;
  });
  const stopSettings = settings.subscribe(state => { if (state.status !== "ready" || !state.values.enabled) controller.disable(); });
  const remove = server.addHook("agent.turn.after", async (event, { paseo }) => {
    await controller.connect(paseo);
    controller.turn(event, sessionFor(paseo, event.agent.id));
  });
  server.handle(inspectRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo);
    return controller.inspect(agentId);
  });
  server.handle(retryRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo);
    return controller.retry(sessionFor(paseo, agentId));
  });
  server.handle(cancelRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo);
    return controller.cancel(agentId, sessionFor(paseo, agentId));
  });
  console.info("Turn limit recovery initialized", { home });
  return async () => { remove(); stopSettings(); await controller.dispose(); };
}
