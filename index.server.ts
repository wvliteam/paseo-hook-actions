import type { PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { EventRuntime } from "./server/event-runtime";
import type { PaseoApi } from "./server/sdk-types";
import { Controller } from "./server/controller";
import { testWebhookTarget } from "./server/feedback";
import { sessionFor } from "./server/paseo-session";
import { Store } from "./server/store";
import { cancelRpc, historyRpc, userInputRpc, inspectRpc, PLUGIN_ID, preferences, releaseRpc, retryRpc, testWebhookRpc } from "./shared/contracts";

import { viewRecovery, type RecoverySettings } from "./shared/contracts";
import { actionTemplates, resolveShortcutSettings, viewTemplates, type ActionTemplate } from "./shared/action-templates";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  const library = server.registerSettings(actionTemplates);
  const home = resolve(process.env.PASEO_HOME ?? join(homedir(), ".paseo"));
  const store = new Store(join(home, "plugin-data", PLUGIN_ID));
  let recovery: RecoverySettings | null = null;
  let actions: ActionTemplate[] = [];
  let recoveryChanges = 0, actionChanges = 0;
  const effectiveSettings = () => recovery && resolveShortcutSettings(recovery, actions).values;
  const readSettings = async () => {
    const previousRecovery = recoveryChanges, previousActions = actionChanges;
    const [stored, catalog] = await Promise.all([settings.read(), library.read().catch(() => null)]);
    // A subscription may already have delivered a newer revision while the other read was pending.
    if (previousRecovery === recoveryChanges) recovery = stored.status === "ready" ? viewRecovery(stored.values).values : null;
    if (previousActions === actionChanges) actions = catalog?.status === "ready" ? viewTemplates(catalog.values).values.templates : [];
    const current = effectiveSettings();
    if (!current) throw new Error("插件设置无效，自动恢复已暂停");
    return current;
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
  const changed = () => {
    const current = effectiveSettings();
    if (!current?.enabled) controller.disable();
    runtime.settingsChanged(current);
  };
  const stopSettings = settings.subscribe(state => {
    recoveryChanges++;
    recovery = state.status === "ready" ? viewRecovery(state.values).values : null;
    changed();
  });
  const stopLibrary = library.subscribe(state => {
    actionChanges++;
    actions = state.status === "ready" ? viewTemplates(state.values).values.templates : [];
    changed();
  });
  const remove = server.addHook("agent.turn.after", async (event, { paseo, signal: hookSignal }) => {
    if (hookSignal?.aborted) return;
    void hooks.runForAgent(event.agent.id, async signal => {
      await controller.connect(paseo, id => sessionWithEvents(paseo, id));
      const session = sessionWithEvents(paseo, event.agent.id);
      // A waiting recovery worker needs its terminal callback before doing any hook I/O.
      const active = controller.observeTurn(event);
      if (signal.aborted) return;
      const consumed = await hooks.turn(event, session, session.appendNote);
      if (signal.aborted) return;
      void runtime.ended(event).catch(() => {});
      if (!active && !consumed && event.outcome.kind === "failed") controller.turn(event, session);
    }).catch(() => console.error("Hook turn.after processing failed", { agentId: event.agent.id }));
  });
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo, signal }) => {
    if (signal?.aborted) return;
    runtime.connect(paseo);
    if (request.purpose === "interactive") runtime.opened(request.agentId);
    try { return await hooks.open(request, sessionFor(paseo, request.agentId)); }
    catch { console.error("Skipped startup instructions", { agentId: request.agentId }); }
  });
  const subscriptions = [
    server.addHook("agent.turn.before", async (event, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      void runtime.started(event).catch(() => {});
    }),
    server.addHook("agent.permission.before", async (event, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      void runtime.permission(event).catch(() => {});
    }),
    server.addHook("agent.permission.after", async (event, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      void runtime.resolved(event).catch(() => {});
    }),
    server.addHook("agent.close.after", async ({ agent }, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      void runtime.closed(agent).catch(() => {});
    }),
    server.addHook("agent.archive.after", async ({ agent, archivedAt }, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      void runtime.closed(agent, archivedAt).catch(() => {});
    }),
  ];
  server.handle(historyRpc, async ({ agentId }, { paseo }) => {
    const session = sessionWithEvents(paseo, agentId);
    if (!hooks.hasAgentWork(agentId)) await hooks.prompts.inspect(session);
    return hooks.history(agentId);
  });
  server.handle(userInputRpc, ({ agentId }, { paseo }) => { runtime.connect(paseo); return hooks.userInput(agentId); });
  server.handle(testWebhookRpc, ({ target }) => testWebhookTarget(target));
  server.handle(inspectRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo, id => sessionWithEvents(paseo, id));
    return controller.inspect(agentId, sessionWithEvents(paseo, agentId));
  });
  server.handle(retryRpc, async ({ agentId }, { paseo }) => {
    await controller.connect(paseo, id => sessionWithEvents(paseo, id));
    return controller.retry(sessionWithEvents(paseo, agentId));
  });
  server.handle(releaseRpc, async ({ agentId, executionId }, { paseo }) => {
    await controller.connect(paseo, id => sessionWithEvents(paseo, id));
    return controller.releaseWorkflow(sessionWithEvents(paseo, agentId), executionId);
  });
  server.handle(cancelRpc, ({ agentId }, { paseo }) => {
    const ready = controller.connect(paseo, id => sessionWithEvents(paseo, id));
    return controller.cancel(agentId, sessionWithEvents(paseo, agentId), ready);
  });
  hooks.startMaintenance();
  console.info("Turn limit recovery initialized", { home });
  return async () => { remove(); removeOpen(); subscriptions.forEach(remove => remove()); stopSettings(); stopLibrary(); await Promise.all([runtime.stop(), controller.dispose()]); };
}
