import type { PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { EventRuntime } from "./server/event-runtime";
import type { PaseoApi } from "./server/sdk-types";
import { LaunchHooks } from "./server/launch-hooks";
import { WorkspaceHooks } from "./server/workspace-hooks";
import { Controller } from "./server/controller";
import { testWebhookTarget } from "./server/feedback";
import { sessionFor } from "./server/paseo-session";
import { Store } from "./server/store";
import { cancelRpc, hookActivityRpc, historyRpc, historyPageRpc, userInputRpc, inspectRpc, PLUGIN_ID, preferences, releaseRpc, retryRpc, testWebhookRpc } from "./shared/contracts";
import { observeRulesRpc } from "./shared/rule-observation";
import { actionTemplates } from "./shared/action-templates";
import { createSettingsCoordinator } from "./server/settings-state";
import { registerSetupHealth } from "./server/setup-health";
import { ruleVersions } from "./shared/rule-versions";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  const library = server.registerSettings(actionTemplates);
  server.registerSettings(ruleVersions);
  const home = resolve(process.env.PASEO_HOME ?? join(homedir(), ".paseo"));
  const store = new Store(join(home, "plugin-data", PLUGIN_ID));
  const settingsState = createSettingsCoordinator(settings, library);
  registerSetupHealth(server, settingsState);
  const readSettings = settingsState.readSettings;
  const controller = new Controller(store, readSettings);
  const hooks = controller.hooks;
  const launches = new LaunchHooks(controller);
  const workspaces = new WorkspaceHooks(controller);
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
  const stopSettings = settingsState.subscribe(current => {
    if (!current?.enabled) controller.disable();
    runtime.settingsChanged(current);
  });
  const remove = server.addHook("agent.turn.after", async (event, { paseo, signal: hookSignal }) => {
    if (hookSignal?.aborted) return;
    controller.observation.turn(event);
    void hooks.runForAgent(event.agent.id, async signal => {
      await controller.connect(paseo, id => sessionWithEvents(paseo, id));
      const session = sessionWithEvents(paseo, event.agent.id);
      // A waiting recovery worker needs its terminal callback before doing any hook I/O.
      const active = controller.observeTurn(event);
      const ticket = controller.observation.ticket(event);
      if (active) controller.observation.recordFor(ticket, "delegated", { reasonCode: "active-recovery" });
      if (signal.aborted) return;
      const consumed = await hooks.turn(event, session, session.appendNote);
      if (consumed && !active) controller.observation.recordFor(ticket, "delegated", { reasonCode: "consumed-by-existing-flow" });
      if (signal.aborted) return;
      void runtime.ended(event).catch(() => {});
      if (!active && !consumed && event.outcome.kind === "failed") controller.turn(event, session);
    }).catch(() => console.error("Hook turn.after processing failed", { agentId: event.agent.id }));
  });
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo, signal }) => {
    if (signal?.aborted) return;
    runtime.connect(paseo);
    if (request.purpose === "interactive") await runtime.opened(request.agentId);
    return hooks.open(request, sessionFor(paseo, request.agentId));
  });
  const subscriptions = [
    server.addHook("worktree.create.before", ({ request }, { signal }) =>
      launches.beforeWorktree(request, signal)),
    server.addHook("worktree.create.after", ({ worktree }, { signal }) =>
      launches.afterWorktree(worktree, signal)),
    server.addHook("terminal.create.before", ({ request }, { signal }) =>
      launches.beforeLaunch("terminalCreating", request, signal)),
    server.addHook("command.run.before", ({ request }, { signal }) =>
      launches.beforeLaunch("commandRunning", request, signal)),
    server.addHook("workspace.create.before", ({ request }, { signal }) =>
      workspaces.beforeCreate(request, signal)),
    server.addHook("workspace.create.after", ({ workspace }, { signal }) =>
      workspaces.notify("workspaceCreated", workspace, signal)),
    server.addHook("workspace.archive.before", ({ workspace }, { paseo, signal }) =>
      workspaces.beforeArchive(workspace, paseo, signal)),
    server.addHook("workspace.archive.after", ({ workspace }, { signal }) =>
      workspaces.notify("workspaceArchived", workspace, signal)),
    server.addHook("agent.create.before", async ({ request }, { signal }) => {
      if (!signal?.aborted) return hooks.beforeCreate(request);
    }),
    server.addHook("agent.create.after", async ({ agent }, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      await runtime.created(agent);
    }),
    server.addHook("agent.message.before", async ({ request }, { signal }) => {
      if (!signal?.aborted) return hooks.beforeMessage(request);
    }),
    server.addHook("agent.turn.before", async (event, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      void runtime.started(event).catch(() => {});
    }),
    server.addHook("agent.permission.before", async (event, { paseo, signal }) => {
      if (signal?.aborted) return;
      runtime.connect(paseo);
      return runtime.permission(event, signal);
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
  server.handle(observeRulesRpc, async ({ agentId, operation }, { paseo }) => {
    const agent = await sessionFor(paseo, agentId).snapshot().catch(() => undefined);
    if (!agent || agent.id !== agentId || agent.background) return { state: "off" as const, startedAt: null, expiresAt: null, entries: [] };
    return controller.observation.update(agentId, operation);
  });
  server.handle(historyRpc, async ({ agentId, limit }, { paseo }) => {
    const session = sessionWithEvents(paseo, agentId);
    if (!hooks.hasAgentWork(agentId)) await hooks.prompts.inspect(session);
    return hooks.history(agentId, limit);
  });
  server.handle(historyPageRpc, async ({ agentId, ...page }, { paseo }) => {
    const session = sessionWithEvents(paseo, agentId);
    if (!hooks.hasAgentWork(agentId)) await hooks.prompts.inspect(session);
    return hooks.historyPage(agentId, page);
  });
  server.handle(userInputRpc, ({ agentId }, { paseo }) => { runtime.connect(paseo); return hooks.userInput(agentId); });
  server.handle(testWebhookRpc, ({ target }) => testWebhookTarget(target));
  server.handle(hookActivityRpc, ({ agentId }) => controller.hasHookActivity(agentId));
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
  hooks.startMaintenance(undefined, undefined, () => runtime.pruneMaintenance());
  console.info("Turn limit recovery initialized", { home });
  return async () => { remove(); removeOpen(); subscriptions.forEach(remove => remove()); stopSettings(); await Promise.all([runtime.stop(), controller.dispose()]); };
}
