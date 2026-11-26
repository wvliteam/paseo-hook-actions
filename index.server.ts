import type { PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { EventRuntime } from "./server/event-runtime";
import type { PaseoApi } from "@getpaseo/client";
import { Controller } from "./server/controller";
import { sessionFor } from "./server/paseo-session";
import { Store } from "./server/store";
import { cancelRpc, historyRpc, userInputRpc, inspectRpc, PLUGIN_ID, preferences, retryRpc } from "./shared/contracts";

import { actionTemplates } from "./shared/action-templates";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  server.registerSettings(actionTemplates);
  const home = resolve(process.env.PASEO_HOME ?? join(homedir(), ".paseo"));
  const store = new Store(join(home, "plugin-data", PLUGIN_ID));
  const readSettings = async () => {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error("插件设置无效，自动恢复已暂停");
    return state.values;
  };
  const controller = new Controller(store, readSettings);
  const hooks = controller.hooks;
  const runtime = new EventRuntime(join(store.directory, "events"), hooks, controller, readSettings);
  const sessionWithEvents = (paseo: PaseoApi, id: string) => {
    runtime.connect(paseo);
    const session = sessionFor(paseo, id);
    const publish = session.publish;
    session.publish = async status => {
      const stopped = status.phase === "tripped" || status.phase === "uncertain" ? { ...status } : undefined;
      await Promise.all([publish(status), stopped && runtime.recoveryStatus(stopped, session)]);
    };
    return session;
  };
  const stopSettings = settings.subscribe(state => {
    if (state.status !== "ready" || !state.values.enabled) controller.disable();
    if (state.status === "ready") runtime.settingsChanged();
  });
  const remove = server.addHook("agent.turn.after", async (event, { paseo }) => {
    await controller.connect(paseo, id => sessionWithEvents(paseo, id));
    const session = sessionWithEvents(paseo, event.agent.id);
    // A waiting recovery worker needs its terminal callback before doing any hook I/O.
    const active = controller.observeTurn(event);
    const consumed = await hooks.turn(event, session, session.appendNote);
    void runtime.ended(event).catch(() => {});
    if (!active && !consumed && event.outcome.kind === "failed") controller.turn(event, session);
  });
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    runtime.connect(paseo);
    if (request.purpose === "interactive") runtime.opened(request.agentId);
    try { return await hooks.open(request); }
    catch { console.error("Skipped startup instructions", { agentId: request.agentId }); }
  });
  const subscriptions = [
    server.addHook("agent.turn.before", async (event, { paseo }) => { runtime.connect(paseo); await runtime.started(event); }),
    server.addHook("agent.permission.before", async (event, { paseo }) => { runtime.connect(paseo); await runtime.permission(event); }),
    server.addHook("agent.permission.after", async (event, { paseo }) => { runtime.connect(paseo); await runtime.resolved(event); }),
    server.addHook("agent.close.after", async ({ agent }, { paseo }) => { runtime.connect(paseo); await runtime.closed(agent); }),
    server.addHook("agent.archive.after", async ({ agent, archivedAt }, { paseo }) => { runtime.connect(paseo); await runtime.closed(agent, archivedAt); }),
  ];
  server.handle(historyRpc, ({ agentId }, { paseo }) => { runtime.connect(paseo); return hooks.history(agentId); });
  server.handle(userInputRpc, ({ agentId }, { paseo }) => { runtime.connect(paseo); return hooks.userInput(agentId); });
  server.handle(inspectRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo, id => sessionWithEvents(paseo, id));
    return controller.inspect(agentId);
  });
  server.handle(retryRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo, id => sessionWithEvents(paseo, id));
    return controller.retry(sessionWithEvents(paseo, agentId));
  });
  server.handle(cancelRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo, id => sessionWithEvents(paseo, id));
    return controller.cancel(agentId, sessionWithEvents(paseo, agentId));
  });
  console.info("Turn limit recovery initialized", { home });
  return async () => { remove(); removeOpen(); subscriptions.forEach(remove => remove()); stopSettings(); await Promise.all([runtime.stop(), controller.dispose()]); };
}
