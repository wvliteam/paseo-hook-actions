import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import type { PaseoApi, PaseoAgent } from "@getpaseo/client";
import type { PluginHookAgent, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { Controller } from "../server/controller";
import { EventRuntime } from "../server/event-runtime";
import { HookRunner, requestLane } from "../server/hook-runner";
import { hash, Store, writeAtomic } from "../server/store";
import { settingsSchema, type RecoverySettings } from "../shared/contracts";
import { PERMISSION_FIELDS_VERSION } from "../shared/event-projection";

const baseAgent: PluginHookAgent = {
  id: "agent-er-1",
  provider: "codex",
  workspaceId: "ws-1",
  cwd: "/tmp",
  title: "test",
  background: false,
  parentAgentId: null,
  metadata: {},
};

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail("condition timed out");
}

function gate() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  return { waiting, release };
}

function makeRuntime(
  t: TestContext,
  dir: string,
  config: RecoverySettings,
  options: {
    refresh?: () => Promise<{ agent: PaseoAgent } | null>;
    list?: PaseoApi["agents"]["list"];
    notes?: string[];
    respondToPermission?: () => Promise<void>;
    runnerSettings?: () => Promise<RecoverySettings>;
  } = {},
) {
  const store = new Store(dir);
  const settings = async () => config;
  const controller = new Controller(store, settings);
  const runner = new HookRunner(store, options.runnerSettings ?? settings, () => false, undefined, {
    observation: controller.observation,
  });
  const eventsDir = join(dir, "events");
  const runtime = new EventRuntime(eventsDir, runner, controller, settings);
  const notes = options.notes ?? [];
  const snapshot = {
    ...baseAgent,
    status: "idle",
    activeTurn: null,
    pendingPermissions: [],
    archivedAt: null,
  } as unknown as PaseoAgent;

  const handle = {
    refresh: options.refresh ?? (async () => ({ agent: snapshot })),
    respondToPermission: options.respondToPermission ?? (async () => {}),
    subscribe: () => () => {},
    timeline: {
      append: async (row: { kind: string; data: { text?: string } }) => {
        if (row.kind === "hook-note" && typeof row.data.text === "string") notes.push(row.data.text);
      },
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
      refetch: async () => ({ entries: [], window: { maxSeq: 0 }, epoch: "e" }),
    },
  };
  const api = {
    agents: {
      ref: () => handle,
      list: options.list ?? (async () => ({ entries: [], pageInfo: { nextCursor: null } })),
    },
  } as unknown as PaseoApi;
  runtime.connect(api);
  t.after(async () => {
    await Promise.all([runtime.stop(), runner.stop(), controller.dispose()]);
  });
  return { store, controller, runner, runtime, eventsDir, notes, snapshot, handle };
}

test("schedule forgets slowTurn reminder immediately on permanent not-found error and retries transient errors", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-schedule-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    rules: [],
    hookRules: [
      {
        id: "slow-turn",
        event: "slowTurn",
        enabled: true,
        providers: ["*"],
        tests: [[{ field: "wait.minutes", op: "gte", value: 0.0002 }]],
        actions: [{ type: "note", text: "slow turn" }],
      },
      {
        id: "slow-req",
        event: "slowRequest",
        enabled: true,
        providers: ["*"],
        tests: [[{ field: "wait.minutes", op: "gte", value: 0.0002 }]],
        actions: [{ type: "note", text: "slow request" }],
      },
    ],
  });

  // 1. Permanent "会话不存在" error forgets reminder instead of re-arming 30s timer
  let missingRefreshes = 0;
  const missing = makeRuntime(t, join(dir, "missing"), config, {
    refresh: async () => {
      missingRefreshes++;
      return null;
    },
  });
  await missing.runtime.started({ agent: baseAgent, turnId: "turn-gone" });
  const missingRemindersDir = join(missing.eventsDir, "reminders");
  await until(async () => missingRefreshes >= 1 && (await readdir(missingRemindersDir)).length === 0);
  assert.equal((missing.runtime as unknown as { timers: Map<string, unknown> }).timers.size, 0);

  // 2. Transient refresh error keeps the reminder and re-arms the 30s retry timer
  let transientRefreshes = 0;
  const transient = makeRuntime(t, join(dir, "transient"), config, {
    refresh: async () => {
      transientRefreshes++;
      throw new Error("temporary network timeout");
    },
  });
  await transient.runtime.permission({
    agent: baseAgent,
    request: { id: "req-1", kind: "tool", name: "read", provider: "codex" },
  });
  const transientRemindersDir = join(transient.eventsDir, "reminders");
  await until(() => transientRefreshes >= 1 && (transient.runtime as unknown as { timers: Map<string, unknown> }).timers.size === 1);
  assert.equal((await readdir(transientRemindersDir)).filter(name => name.endsWith(".json")).length, 1);
});

test("settingsChanged stops on repeating nextCursor and observes idle agents for contextHigh", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-list-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    rules: [],
    hookRules: [
      {
        id: "ctx-high",
        event: "contextHigh",
        enabled: true,
        providers: ["*"],
        tests: [[{ field: "context.percent", op: "gte", value: 80 }]],
        actions: [{ type: "note", text: "idle-context-high" }],
      },
    ],
  });

  const idleAgent = {
    ...baseAgent,
    id: "idle-agent-1",
    status: "idle",
    lastUsage: { contextWindowUsedTokens: 90, contextWindowMaxTokens: 100 },
  } as unknown as PaseoAgent;

  const listCalls: Array<{ cursor?: string; statuses?: string[] }> = [];
  const runtimeSetup = makeRuntime(t, dir, config, {
    refresh: async () => ({ agent: idleAgent }),
    list: (async (opts?: { page?: { cursor?: string }; filter?: { statuses?: string[] } }) => {
      const cursor = opts?.page?.cursor;
      listCalls.push({ cursor, statuses: opts?.filter?.statuses });
      if (!cursor) {
        return {
          entries: [{ agent: idleAgent }],
          pageInfo: { nextCursor: "stuck-cursor" },
        };
      }
      return {
        entries: [],
        pageInfo: { nextCursor: "stuck-cursor" },
      };
    }) as unknown as PaseoApi["agents"]["list"],
  });

  await until(() => runtimeSetup.notes.includes("idle-context-high"));
  assert.equal(listCalls.length, 2, "pagination must break when nextCursor === cursor");
  assert.deepEqual(listCalls[0].statuses, ["running", "idle"]);
  assert.equal(listCalls[1].cursor, "stuck-cursor");
  await Promise.all([runtimeSetup.runtime.stop(), runtimeSetup.runner.stop(), runtimeSetup.controller.dispose()]);
});

test("a damaged persisted reminder does not block reminder or observer restoration", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-damaged-reminder-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    rules: [],
    hookRules: [
      { id: "slow-turn", event: "slowTurn", enabled: true, providers: ["*"],
        tests: [[{ field: "wait.minutes", op: "gte", value: 120 }]], actions: [{ type: "note", text: "slow turn" }] },
      { id: "tool-failure", event: "toolFailed", enabled: true, providers: ["*"],
        actions: [{ type: "note", text: "tool failure" }] },
    ],
  });
  const eventsDir = join(dir, "events");
  const reminder = { agent: { id: "reminder-agent", background: false }, event: "slowTurn" as const,
    id: "turn-restored", start: Date.now(), facts: {} };
  const remindersDir = join(eventsDir, "reminders");
  await writeAtomic(join(remindersDir, hash(JSON.stringify([reminder.agent.id, reminder.event, reminder.id])) + ".json"), reminder);
  await writeFile(join(remindersDir, "damaged.json"), "{");

  const activeAgent = { ...baseAgent, id: "active-observer-agent", status: "idle", activeTurn: null,
    pendingPermissions: [], archivedAt: null } as unknown as PaseoAgent;
  const setup = makeRuntime(t, dir, config, {
    list: (async () => ({ entries: [{ agent: activeAgent }], pageInfo: { nextCursor: null } })) as unknown as PaseoApi["agents"]["list"],
  });
  await (setup.runtime as unknown as { changes: Promise<void> }).changes;

  const timers = (setup.runtime as unknown as { timers: Map<string, unknown> }).timers;
  const observers = (setup.runtime as unknown as { observers: Map<string, unknown> }).observers;
  assert.equal(timers.has(join(remindersDir, hash(JSON.stringify([reminder.agent.id, reminder.event, reminder.id])) + ".json")), true,
    "the healthy persisted reminder is restored");
  assert.equal(observers.has(activeAgent.id), true, "active event observers are still registered");
});

test("opened/closed persists openId across plugin restarts and cleans up openIds and opens/", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-open-close-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    rules: [],
    hookRules: [
      {
        id: "on-close",
        event: "closed",
        enabled: true,
        providers: ["*"],
        actions: [{ type: "note", text: "session-closed" }],
      },
    ],
  });

  const notes: string[] = [];
  const first = makeRuntime(t, dir, config, { notes });
  await first.runtime.opened(baseAgent.id);
  const opensDir = join(first.eventsDir, "opens");
  assert.equal((first.runtime as unknown as { openIds: Map<string, string> }).openIds.has(baseAgent.id), true);
  assert.equal((await readdir(opensDir)).filter(name => name.endsWith(".json")).length, 1);
  await first.runtime.stop();
  await first.runner.stop();
  await first.controller.dispose();

  // First restart + close uses persisted openId and removes both openIds entry and opens/ file
  const second = makeRuntime(t, dir, config, { notes });
  await second.runtime.closed(baseAgent);
  assert.equal(notes.length, 1);
  assert.equal((second.runtime as unknown as { openIds: Map<string, string> }).openIds.has(baseAgent.id), false);
  assert.equal((await readdir(opensDir)).filter(name => name.endsWith(".json")).length, 0);

  // Second open -> restart -> close gets a fresh openId (does not collide on "initial" or first id)
  await second.runtime.opened(baseAgent.id);
  await second.runtime.stop();
  await second.runner.stop();
  await second.controller.dispose();

  const third = makeRuntime(t, dir, config, { notes });
  await third.runtime.closed(baseAgent);
  assert.equal(notes.length, 2);
  assert.equal((await third.runner.history(baseAgent.id)).filter(r => r.event === "closed").length, 2);

  // In-process open -> close clears openIds map and opens/ file
  const other = { ...baseAgent, id: "agent-er-2" };
  await third.runtime.opened(other.id);
  assert.equal((third.runtime as unknown as { openIds: Map<string, string> }).openIds.has(other.id), true);
  await third.runtime.closed(other);
  assert.equal((third.runtime as unknown as { openIds: Map<string, string> }).openIds.has(other.id), false);
  assert.equal((await readdir(opensDir)).filter(name => name.endsWith(".json")).length, 0);

  // Direct close without prior open falls back to "initial" and deduplicates repeats
  const direct = { ...baseAgent, id: "agent-er-3" };
  await third.runtime.closed(direct);
  await third.runtime.closed(direct);
  assert.equal((await third.runner.history(direct.id)).filter(r => r.event === "closed").length, 1);
});

test("HookRunner.open matches shared actionLists consistently", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-hr-open-list-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const store = new Store(dir);
  const config = settingsSchema.parse({
    enabled: true,
    actionLists: [
      {
        id: "shared-open",
        name: "shared-open",
        revision: 2,
        actions: [{ type: "env", key: "FROM_ACTION_LIST", value: "yes" }],
      },
    ],
    hookRules: [
      {
        id: "startup-from-list",
        event: "create",
        enabled: true,
        providers: ["*"],
        workspaceIds: ["ws-1"],
        actions: [],
        actionListId: "shared-open",
      },
    ],
  });
  const runner = new HookRunner(store, async () => config, () => false);
  t.after(() => runner.stop());

  const request: PluginSessionOpenRequest = {
    ...baseAgent,
    agentId: baseAgent.id,
    reason: "create",
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    purpose: "interactive",
    labels: {},
    tools: [],
    mcpServers: {},
    env: { EXISTING: "1" },
  };
  const updated = await runner.open(request);
  assert.deepEqual(updated?.env, { EXISTING: "1", FROM_ACTION_LIST: "yes" });
});

test("EventRuntime.pruneMaintenance cleans expired requests and inactive agent files while protecting open/active/legacy state", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-maintenance-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const now = Date.now();
  const oldDate = new Date(now - 35 * 86400000);
  const freshDate = new Date(now - 5 * 86400000);

  const agentSnapshots = new Map<string, PaseoAgent | null>([
    ["agent-open", { ...baseAgent, id: "agent-open", status: "idle", archivedAt: null } as unknown as PaseoAgent],
    ["agent-closed", { ...baseAgent, id: "agent-closed", status: "closed", archivedAt: null } as unknown as PaseoAgent],
    ["agent-archived", { ...baseAgent, id: "agent-archived", status: "idle", archivedAt: "2026-01-01T00:00:00Z" } as unknown as PaseoAgent],
    ["agent-missing", null],
  ]);

  // Threshold 60 days (86400 min) ensures restore() keeps a 35-day-old slowRequest reminder armed in this.timers.
  const config = settingsSchema.parse({
    enabled: true,
    hookRules: [
      {
        id: "slow-req-keep",
        event: "slowRequest",
        enabled: true,
        providers: ["*"],
        tests: [[{ field: "wait.minutes", op: "gte", value: 86400 }]],
        actions: [{ type: "note", text: "slow" }],
      },
    ],
  });
  const store = new Store(dir);
  const settings = async () => config;
  const controller = new Controller(store, settings);
  const runner = new HookRunner(store, settings, () => false);
  const eventsDir = join(dir, "events");
  const runtime = new EventRuntime(eventsDir, runner, controller, settings);
  t.after(async () => {
    await Promise.all([runtime.stop(), runner.stop(), controller.dispose()]);
  });

  // Seed files BEFORE connecting API to verify unconnected mode only prunes requests/.
  const reqOrphan = join(eventsDir, "requests", hash(JSON.stringify(["agent-closed", "req-orphan"])) + ".json");
  const reqProtectedByReminder = join(eventsDir, "requests", hash(JSON.stringify(["agent-open", "req-active"])) + ".json");
  const reqFresh = join(eventsDir, "requests", hash(JSON.stringify(["agent-closed", "req-fresh"])) + ".json");
  await writeAtomic(reqOrphan, { done: true });
  await writeAtomic(reqProtectedByReminder, { done: false });
  await writeAtomic(reqFresh, { done: false });
  await utimes(reqOrphan, oldDate, oldDate);
  await utimes(reqProtectedByReminder, oldDate, oldDate);
  await utimes(reqFresh, freshDate, freshDate);

  const remOpen = join(eventsDir, "reminders", hash(JSON.stringify(["agent-open", "slowRequest", "req-active"])) + ".json");
  await writeAtomic(remOpen, { agent: { id: "agent-open" }, event: "slowRequest", id: "req-active", start: now - 35 * 86400000, facts: {} });
  await utimes(remOpen, oldDate, oldDate);

  const usageOpen = join(eventsDir, "usage", hash("agent-open") + ".json");
  const usageArchived = join(eventsDir, "usage", hash("agent-archived") + ".json");
  const usageLegacy = join(eventsDir, "usage", hash("agent-legacy") + ".json");
  await writeAtomic(usageOpen, { agentId: "agent-open", rule: "r1", id: "u1" });
  await writeAtomic(usageArchived, { agentId: "agent-archived", rule: "r1", id: "u2" });
  await writeAtomic(usageLegacy, { rule: "r1", id: "u3" });
  await utimes(usageOpen, oldDate, oldDate);
  await utimes(usageArchived, oldDate, oldDate);
  await utimes(usageLegacy, oldDate, oldDate);

  const openActive = join(eventsDir, "opens", hash("agent-open") + ".json");
  const openClosed = join(eventsDir, "opens", hash("agent-closed") + ".json");
  const openMissing = join(eventsDir, "opens", hash("agent-missing") + ".json");
  const openLegacy = join(eventsDir, "opens", hash("agent-legacy") + ".json");
  await writeAtomic(openActive, { id: "o1", agentId: "agent-open", updatedAt: now });
  await writeAtomic(openClosed, { id: "o2", agentId: "agent-closed", updatedAt: now });
  await writeAtomic(openMissing, { agentId: "agent-missing", openId: "o3", updatedAt: now });
  await writeAtomic(openLegacy, { id: "o-legacy" });
  await utimes(openActive, oldDate, oldDate);
  await utimes(openClosed, oldDate, oldDate);
  await utimes(openMissing, oldDate, oldDate);
  await utimes(openLegacy, oldDate, oldDate);

  // Without API connected, only orphan expired requests/ is pruned.
  const preConnect = await runtime.pruneMaintenance({ now });
  assert.deepEqual(preConnect, { requests: 1, reminders: 0, usage: 0, opens: 0 });
  await assert.rejects(() => access(reqOrphan));
  await assert.doesNotReject(() => access(reqProtectedByReminder));
  await assert.doesNotReject(() => access(usageArchived));
  await assert.doesNotReject(() => access(openClosed));

  // Connect API -> restore() arms remOpen in this.timers.
  const api = {
    agents: {
      ref: (id: string) => ({
        refresh: async () => {
          const agent = agentSnapshots.get(id);
          return agent ? { agent } : null;
        },
        subscribe: () => () => {},
        timeline: {
          append: async () => {},
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          refetch: async () => ({ entries: [], window: { maxSeq: 0 }, epoch: "e" }),
        },
      }),
      list: async () => ({ entries: [], pageInfo: { nextCursor: null } }),
    },
  } as unknown as PaseoApi;
  runtime.connect(api);
  await (runtime as unknown as { changes: Promise<void> }).changes;
  assert.equal((runtime as unknown as { timers: Map<string, unknown> }).timers.has(remOpen), true);

  // Orphaned reminders expire; unresolved request facts survive their removal.
  const remClosed = join(eventsDir, "reminders", hash(JSON.stringify(["agent-closed", "slowRequest", "req-closed"])) + ".json");
  const reqClosed = join(eventsDir, "requests", hash(JSON.stringify(["agent-closed", "req-closed"])) + ".json");
  const remMissing = join(eventsDir, "reminders", hash(JSON.stringify(["agent-missing", "slowTurn", "turn-2"])) + ".json");
  await writeAtomic(remClosed, { agent: { id: "agent-closed" }, event: "slowRequest", id: "req-closed", start: now - 35 * 86400000, facts: {} });
  await writeAtomic(reqClosed, { done: false });
  await writeAtomic(remMissing, { agent: { id: "agent-missing" }, event: "slowTurn", id: "turn-2", start: now - 35 * 86400000, facts: {} });
  await utimes(remClosed, oldDate, oldDate);
  await utimes(reqClosed, oldDate, oldDate);
  await utimes(remMissing, oldDate, oldDate);

  const postConnect = await runtime.pruneMaintenance({ now });
  assert.deepEqual(postConnect, { requests: 0, reminders: 2, usage: 1, opens: 2 });

  // Open agent files, fresh requests, reminder-protected request, and legacy files without agentId MUST survive.
  await assert.doesNotReject(() => access(reqProtectedByReminder));
  await assert.doesNotReject(() => access(reqFresh));
  await assert.doesNotReject(() => access(remOpen));
  await assert.doesNotReject(() => access(usageOpen));
  await assert.doesNotReject(() => access(usageLegacy));
  await assert.doesNotReject(() => access(openActive));
  await assert.doesNotReject(() => access(openLegacy));

  // Closed, archived, and missing agent state can expire without dropping unresolved facts.
  await assert.rejects(() => access(remClosed));
  await assert.doesNotReject(() => access(reqClosed));
  await assert.rejects(() => access(remMissing));
  await assert.rejects(() => access(usageArchived));
  await assert.rejects(() => access(openClosed));
  await assert.rejects(() => access(openMissing));
});

test("EventRuntime persists agentId in opens/ and usage/, and HookRunner periodic maintenance invokes runtime.pruneMaintenance cleanly", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-periodic-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    enabled: true,
    hookRules: [
      {
        id: "ctx-high-persist",
        event: "contextHigh",
        enabled: true,
        providers: ["*"],
        tests: [[{ field: "context.percent", op: "gte", value: 80 }]],
        actions: [{ type: "note", text: "high-usage" }],
      },
    ],
  });
  const highUsageAgent = {
    ...baseAgent,
    status: "idle",
    archivedAt: null,
    lastUsage: { contextWindowUsedTokens: 90, contextWindowMaxTokens: 100 },
  } as unknown as PaseoAgent;
  const setup = makeRuntime(t, dir, config, {
    refresh: async () => ({ agent: highUsageAgent }),
  });

  await setup.runtime.opened(baseAgent.id);
  const openRaw = JSON.parse(await readFile(join(setup.eventsDir, "opens", hash(baseAgent.id) + ".json"), "utf8")) as {
    id?: string;
    agentId?: string;
    updatedAt?: number;
  };
  assert.equal(openRaw.agentId, baseAgent.id);
  assert.ok(typeof openRaw.id === "string" && openRaw.id.length > 0);
  assert.ok(typeof openRaw.updatedAt === "number");

  await setup.runtime.watch(baseAgent);
  await until(() => setup.notes.includes("high-usage"));
  const usageRaw = JSON.parse(await readFile(join(setup.eventsDir, "usage", hash(baseAgent.id) + ".json"), "utf8")) as {
    agentId?: string;
    rule?: string;
    id?: string;
  };
  assert.equal(usageRaw.agentId, baseAgent.id);
  assert.equal(usageRaw.rule, "ctx-high-persist");
  assert.ok(typeof usageRaw.id === "string" && usageRaw.id.length > 0);

  // Seed an expired orphan request and verify an active open agent's usage/opens files are NOT pruned even if old.
  const orphanReq = join(setup.eventsDir, "requests", "orphan.json");
  await writeAtomic(orphanReq, { done: true });
  const oldDate = new Date(Date.now() - 35 * 86400000);
  await utimes(orphanReq, oldDate, oldDate);
  await utimes(join(setup.eventsDir, "opens", hash(baseAgent.id) + ".json"), oldDate, oldDate);
  await utimes(join(setup.eventsDir, "usage", hash(baseAgent.id) + ".json"), oldDate, oldDate);

  let maintenanceCalls = 0;
  let resolveSecondCall!: () => void;
  const secondCallDone = new Promise<void>(resolve => { resolveSecondCall = resolve; });

  setup.runner.startMaintenance(15, 10, async () => {
    maintenanceCalls++;
    if (maintenanceCalls === 1) throw new Error("transient maintenance error");
    await setup.runtime.pruneMaintenance();
    if (maintenanceCalls === 2) resolveSecondCall();
  });

  await secondCallDone;
  await setup.runner.stop();
  const callsAtStop = maintenanceCalls;

  await assert.rejects(() => access(orphanReq), "periodic maintenance must prune expired EventRuntime requests");
  await assert.doesNotReject(() => access(join(setup.eventsDir, "opens", hash(baseAgent.id) + ".json")));
  await assert.doesNotReject(() => access(join(setup.eventsDir, "usage", hash(baseAgent.id) + ".json")));
  await delay(50);
  assert.equal(maintenanceCalls, callsAtStop, "no periodic maintenance calls may fire after stop()");
});

test("EventRuntime removes expired requests only for positively missing agents", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-pending-req-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const now = Date.now();
  const oldDate = new Date(now - 35 * 86400000);

  const agentSnapshots = new Map<string, PaseoAgent | null>([
    ["agent-open", { ...baseAgent, id: "agent-open", status: "idle", archivedAt: null } as unknown as PaseoAgent],
    ["agent-closed", { ...baseAgent, id: "agent-closed", status: "closed", archivedAt: null } as unknown as PaseoAgent],
    ["agent-archived", { ...baseAgent, id: "agent-archived", status: "idle", archivedAt: "2026-01-01T00:00:00Z" } as unknown as PaseoAgent],
    ["agent-missing", null],
  ]);

  // Configure ONLY a resolved rule (no slowRequest rule, so no reminder file is ever created).
  const config = settingsSchema.parse({
    enabled: true,
    hookRules: [
      {
        id: "resolved-bash-push",
        event: "resolved",
        enabled: true,
        providers: ["*"],
        tests: [[
          { field: "tool.name", op: "equal", value: "bash" },
          { field: "request.command", op: "contains", value: "git push" },
        ]],
        actions: [{ type: "note", text: "resolved-note" }],
      },
    ],
  });

  const store = new Store(dir);
  const settings = async () => config;
  const controller = new Controller(store, settings);
  const runner = new HookRunner(store, settings, () => false);
  const eventsDir = join(dir, "events");
  const runtime = new EventRuntime(eventsDir, runner, controller, settings);
  const notes: string[] = [];
  t.after(async () => {
    await Promise.all([runtime.stop(), runner.stop(), controller.dispose()]);
  });

  const api = {
    agents: {
      ref: (id: string) => ({
        refresh: async () => {
          const agent = agentSnapshots.get(id);
          return agent ? { agent } : null;
        },
        subscribe: () => () => {},
        timeline: {
          append: async (row: { kind: string; data: { text?: string } }) => {
            if (row.kind === "hook-note" && typeof row.data.text === "string") notes.push(row.data.text);
          },
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          refetch: async () => ({ entries: [], window: { maxSeq: 0 }, epoch: "e" }),
        },
      }),
      list: async () => ({ entries: [], pageInfo: { nextCursor: null } }),
    },
  } as unknown as PaseoApi;

  runtime.connect(api);
  await (runtime as unknown as { changes: Promise<void> }).changes;

  const openAgent = { ...baseAgent, id: "agent-open" };
  await runtime.permission({
    agent: openAgent,
    request: { id: "req-open", kind: "tool", name: "bash", provider: "codex", input: { command: "git push origin main" } },
  });

  const remindersDir = join(eventsDir, "reminders");
  const reminderFiles = await readdir(remindersDir).catch(() => [] as string[]);
  assert.equal(reminderFiles.filter(name => name.endsWith(".json")).length, 0);

  const reqOpenPath = join(eventsDir, "requests", hash(JSON.stringify(["agent-open", "req-open"])) + ".json");
  const reqOpenInitial = JSON.parse(await readFile(reqOpenPath, "utf8")) as {
    agentId?: string;
    requestId?: string;
    done?: boolean;
    facts?: Record<string, unknown>;
  };
  assert.equal(reqOpenInitial.agentId, "agent-open");
  assert.equal(reqOpenInitial.requestId, "req-open");
  assert.equal(reqOpenInitial.done, false);
  assert.equal(reqOpenInitial.facts?.["tool.name"], "bash");
  assert.equal(reqOpenInitial.facts?.["request.command"], "git push origin main");
  await utimes(reqOpenPath, oldDate, oldDate);

  // Seed additional >30-day request snapshots without reminders.
  const reqClosedPending = join(eventsDir, "requests", hash(JSON.stringify(["agent-closed", "req-closed-pending"])) + ".json");
  const reqArchivedPending = join(eventsDir, "requests", hash(JSON.stringify(["agent-archived", "req-archived-pending"])) + ".json");
  const reqMissingPending = join(eventsDir, "requests", hash(JSON.stringify(["agent-missing", "req-missing-pending"])) + ".json");
  const reqLegacyPending = join(eventsDir, "requests", hash(JSON.stringify(["legacy-agent", "req-legacy"])) + ".json");
  const reqDone = join(eventsDir, "requests", hash(JSON.stringify(["agent-open", "req-done"])) + ".json");
  const reqCorrupt = join(eventsDir, "requests", "corrupt.json");

  await writeAtomic(reqClosedPending, { agentId: "agent-closed", requestId: "req-closed-pending", done: false, facts: {} });
  await writeAtomic(reqArchivedPending, { agentId: "agent-archived", requestId: "req-archived-pending", done: false, facts: {} });
  await writeAtomic(reqMissingPending, { agentId: "agent-missing", requestId: "req-missing-pending", done: false, facts: {} });
  await writeAtomic(reqLegacyPending, { done: false, facts: { "tool.name": "bash" } });
  await writeAtomic(reqDone, { agentId: "agent-open", requestId: "req-done", done: true, facts: {} });
  await writeFile(reqCorrupt, "{not-json", "utf8");

  for (const path of [reqClosedPending, reqArchivedPending, reqMissingPending, reqLegacyPending, reqDone, reqCorrupt]) {
    await utimes(path, oldDate, oldDate);
  }

  // Restoring hooks does not wait on request retention or prune request files.
  runtime.settingsChanged(config);
  await (runtime as unknown as { changes: Promise<void> }).changes;

  await access(reqDone);
  await access(reqMissingPending);
  assert.deepEqual(await runtime.pruneMaintenance({ now }), { requests: 2, reminders: 0, usage: 0, opens: 0 });
  await assert.rejects(() => access(reqDone), { code: "ENOENT" });
  await assert.rejects(() => access(reqMissingPending), { code: "ENOENT" });
  for (const path of [reqOpenPath, reqClosedPending, reqArchivedPending, reqLegacyPending, reqCorrupt]) {
    await access(path);
  }

  // Subsequent resolved() still receives preserved request.* facts and executes the resolved rule.
  await runtime.resolved({ agent: openAgent, requestId: "req-open", resolution: { behavior: "allow" } });
  assert.deepEqual(notes, ["resolved-note"]);

  const reqOpenAfter = JSON.parse(await readFile(reqOpenPath, "utf8")) as {
    agentId?: string;
    requestId?: string;
    done?: boolean;
    facts?: Record<string, unknown>;
  };
  assert.equal(reqOpenAfter.agentId, "agent-open");
  assert.equal(reqOpenAfter.requestId, "req-open");
  assert.equal(reqOpenAfter.done, true);
  assert.equal(reqOpenAfter.facts?.["request.command"], "git push origin main");
});

test("pruneMaintenance does not deadlock or delete expired pending request when requestLane is blocked by resolved()", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-lane-race-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    enabled: true,
    hookRules: [
      {
        id: "request-command",
        enabled: true,
        event: "resolved",
        providers: ["*"],
        tests: [[{ field: "request.command", op: "equal", value: "git status" }]],
        actions: [{ type: "note", text: "command-specific" }],
      },
      {
        id: "fallback",
        enabled: true,
        event: "resolved",
        providers: ["*"],
        actions: [{ type: "note", text: "fallback" }],
      },
    ],
  });

  const closedSnapshot = {
    ...baseAgent,
    status: "closed",
    archivedAt: null,
    activeTurn: null,
    pendingPermissions: [],
  } as unknown as PaseoAgent;
  const setup = makeRuntime(t, dir, config, {
    refresh: async () => ({ agent: closedSnapshot }),
  });

  const requestId = "old-permission";
  await setup.runtime.closed(baseAgent);

  const reqPath = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
  await writeAtomic(reqPath, {
    agentId: baseAgent.id,
    requestId,
    done: false,
    facts: {
      "request.id": requestId,
      "request.kind": "tool",
      "request.command": "git status",
      $requestFieldsVersion: PERMISSION_FIELDS_VERSION,
    },
  });
  const oldDate = new Date(Date.now() - 31 * 86400000);
  await utimes(reqPath, oldDate, oldDate);

  let releaseLane!: () => void;
  const gate = new Promise<void>(resolve => { releaseLane = resolve; });
  const runtimePrivate = setup.runtime as unknown as {
    enqueue(agent: string, fn: (signal: AbortSignal) => Promise<void>, lane?: string, observeAfterCancel?: boolean): Promise<void>;
  };
  const ahead = runtimePrivate.enqueue(baseAgent.id, async () => gate, requestLane(baseAgent.id, requestId));
  const resolvedPromise = setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });

  // Must return immediately without deadlocking on requestLane, and must preserve the request file.
  const maintenance = await setup.runtime.pruneMaintenance();
  assert.equal(maintenance.requests, 0);
  await assert.doesNotReject(() => access(reqPath));

  releaseLane();
  await Promise.all([ahead, resolvedPromise]);

  assert.deepEqual(setup.notes, ["command-specific"]);
  const stored = JSON.parse(await readFile(reqPath, "utf8")) as { done?: boolean; facts?: Record<string, unknown> };
  assert.equal(stored.done, true);
  assert.equal(stored.facts?.["request.command"], "git status");
});

for (const [phase, sameRequest] of [
  ["final missing-agent lookup", true], ["final missing-agent lookup", false],
  ["request removal", true], ["request removal", false],
  ["failed removal", true], ["snapshot replacement", true], ["invalid replacement", true],
] as const) {
  test(`resolution queued during ${phase} ${sameRequest ? "uses the matching request facts" : "does not block cleanup of another request"}`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-er-missing-late-resolution-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ enabled: true, hookRules: [
      { id: "specific", enabled: true, event: "resolved", providers: ["*"],
        tests: [[{ field: "request.command", op: "equal", value: "git status" }]],
        actions: [{ type: "note", text: "original-facts" }] },
      { id: "fallback", enabled: true, event: "resolved", providers: ["*"], actions: [{ type: "note", text: "fallback" }] },
    ] });
    const entered = gate(), release = gate();
    let lookups = 0;
    const f = makeRuntime(t, dir, config, { refresh: async () => {
      if (++lookups === 1) return null;
      if (lookups === 2) {
        if (phase === "final missing-agent lookup") {
          entered.release();
          await release.waiting;
        }
        return null;
      }
      return { agent: f.snapshot };
    } });
    await (f.runtime as unknown as { changes: Promise<void> }).changes;
    const request = { id: "old", kind: "tool" as const, name: "bash", provider: "codex", input: { command: "git status" } };
    await f.runtime.permission({ agent: baseAgent, request });
    const path = join(f.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, request.id])) + ".json");
    const expired = new Date(Date.now() - 31 * 86400000);
    await utimes(path, expired, expired);
    const requestId = sameRequest ? request.id : "other";
    if (!sameRequest) await f.runtime.permission({ agent: baseAgent, request: { ...request, id: requestId } });

    if (phase !== "final missing-agent lookup") {
      const files = (f.runtime as unknown as { requestFiles: { remove(path: string): Promise<void> } }).requestFiles;
      const remove = files.remove.bind(files);
      files.remove = async candidate => {
        if (candidate !== path) return remove(candidate);
        files.remove = remove;
        entered.release();
        await release.waiting;
        await remove(candidate);
        if (phase === "failed removal") throw new Error("unlink succeeded but completion failed");
        if (phase === "invalid replacement") await writeAtomic(path, null);
        if (phase === "snapshot replacement") {
          await writeAtomic(path, { agentId: baseAgent.id, requestId, done: false, facts: {
            "request.id": requestId, "request.kind": "tool", "request.command": "git diff",
            $requestFieldsVersion: PERMISSION_FIELDS_VERSION,
          } });
        }
      };
    }
    const maintenance = f.runtime.pruneMaintenance();
    await Promise.race([entered.waiting, maintenance]);
    const event = { agent: baseAgent, requestId, resolution: { behavior: "allow" as const } };
    const resolution = f.runtime.resolved(event);
    release.release();
    const [result] = await Promise.all([maintenance, resolution]);
    const expected = phase === "invalid replacement" ? [] : [phase === "snapshot replacement" ? "fallback" : "original-facts"];
    assert.deepEqual(f.notes, expected);
    assert.equal(lookups, 2);
    // The count tracks successful unlinks, not the new snapshots written by callbacks.
    const skipped = phase === "final missing-agent lookup" && sameRequest;
    assert.equal(result.requests, skipped || phase === "failed removal" ? 0 : 1);
    if (phase === "invalid replacement") {
      assert.equal(JSON.parse(await readFile(path, "utf8")), null);
      return;
    }
    if (sameRequest) {
      const row = JSON.parse(await readFile(path, "utf8"));
      assert.equal(row.done, true);
      assert.equal(row.facts["request.command"], phase === "snapshot replacement" ? "git diff" : "git status");
      await f.runtime.resolved(event);
      assert.deepEqual(f.notes, expected, "the selected rule runs only once");
      await utimes(path, expired, expired);
      assert.equal((await f.runtime.pruneMaintenance()).requests, 1, "the completed request can be pruned later");
    }
    await assert.rejects(() => access(path), { code: "ENOENT" });
  });
}

test("settled request pruning re-verifies inside requestLane after a late resolved callback refreshes the snapshot", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-done-mid-read-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = settingsSchema.parse({ enabled: true, hookRules: [{
    id: "resolved-rule", enabled: true, event: "resolved", providers: ["*"],
    tests: [[{ field: "request.command", op: "equal", value: "git status" }]],
    actions: [{ type: "note", text: "late-original-facts" }],
  }] });
  const setup = makeRuntime(t, dir, config);
  await (setup.runtime as unknown as { changes: Promise<void> }).changes;
  const requestId = "expired-done";
  const path = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
  await writeAtomic(path, { agentId: baseAgent.id, requestId, done: true, facts: {
    "request.id": requestId, "request.kind": "tool", "request.command": "git status",
    $requestFieldsVersion: PERMISSION_FIELDS_VERSION,
  } });
  const expired = new Date(Date.now() - 31 * 86400000);
  await utimes(path, expired, expired);
  const entered = gate(), finish = gate();
  const files = (setup.runtime as unknown as { requestFiles: { read(path: string): Promise<unknown> } }).requestFiles;
  const read = files.read.bind(files);
  let first = true;
  files.read = async candidate => {
    const result = await read(candidate);
    if (candidate === path && first) {
      first = false;
      entered.release();
      await finish.waiting;
    }
    return result;
  };
  const pruning = setup.runtime.pruneMaintenance();
  try {
    await entered.waiting;
    await setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });
  } finally {
    finish.release();
  }
  assert.equal((await pruning).requests, 0);
  await access(path);
  assert.deepEqual(setup.notes, ["late-original-facts"]);
});

test("closed + missing + late resolved() settles HookRunner without writing empty record or firing fallback resolved rule", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-pruned-late-resolved-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    enabled: true,
    hookRules: [
      {
        id: "perm-once",
        enabled: true,
        event: "permission",
        providers: ["*"],
        actions: [{ type: "permission", decision: "option", option: "once" }],
      },
      {
        id: "fallback-resolved",
        enabled: true,
        event: "resolved",
        providers: ["*"],
        actions: [{ type: "note", text: "fallback-fired" }],
      },
    ],
  });

  const store = new Store(dir);
  const settings = async () => config;
  const controller = new Controller(store, settings);
  const runner = new HookRunner(store, settings, () => false);
  const eventsDir = join(dir, "events");
  const runtime = new EventRuntime(eventsDir, runner, controller, settings);
  const notes: string[] = [];
  const responses: unknown[] = [];
  t.after(async () => {
    await Promise.all([runtime.stop(), runner.stop(), controller.dispose()]);
  });

  const request = {
    id: "req-pruned",
    kind: "tool" as const,
    name: "bash",
    provider: "codex",
    actions: [{ id: "once", behavior: "allow" as const, label: "Allow once" }],
  };
  let status: "idle" | "closed" = "idle";
  const snapshot = {
    ...baseAgent,
    status: "idle",
    activeTurn: null,
    pendingPermissions: [request],
    archivedAt: null,
  } as unknown as PaseoAgent;

  const api = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: { ...snapshot, status } as unknown as PaseoAgent }),
        subscribe: () => () => {},
        respondToPermission: async (p: unknown) => { responses.push(p); },
        timeline: {
          append: async (row: { kind: string; data: { text?: string } }) => {
            if (row.kind === "hook-note" && typeof row.data.text === "string") notes.push(row.data.text);
          },
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          refetch: async () => ({ entries: [], window: { maxSeq: 0 }, epoch: "e" }),
        },
      }),
      list: async () => ({ entries: [], pageInfo: { nextCursor: null } }),
    },
  } as unknown as PaseoApi;

  runtime.connect(api);
  await (runtime as unknown as { changes: Promise<void> }).changes;

  assert.equal(await runtime.permission({ agent: baseAgent, request }), undefined);
  await until(async () => (await runner.history(baseAgent.id))[0]?.permission?.submission === "accepted");
  assert.equal(responses.length, 1);
  assert.equal((await runner.history(baseAgent.id))[0].state, "pending");

  // Simulate a missing snapshot left by cleanup from a previous plugin version.
  await runtime.closed(baseAgent);
  status = "closed";
  const reqPath = join(eventsDir, "requests", hash(JSON.stringify([baseAgent.id, request.id])) + ".json");
  const oldDate = new Date(Date.now() - 31 * 86400000);
  await utimes(reqPath, oldDate, oldDate);

  const pruned = await runtime.pruneMaintenance();
  assert.equal(pruned.requests, 0);
  await rm(reqPath);
  await assert.rejects(() => access(reqPath));

  // Late resolved() on the closed & pruned request must settle HookRunner, write no empty file, and not fire fallback.
  await runtime.resolved({
    agent: baseAgent,
    requestId: request.id,
    resolution: { behavior: "deny", selectedActionId: "decline" },
  });

  await assert.rejects(() => access(reqPath));
  assert.deepEqual(notes, []);
  const history = await runner.history(baseAgent.id);
  assert.equal(history.some(r => r.event === "resolved"), false);
  const permRecord = history.find(r => r.event === "permission");
  assert.equal(permRecord?.state, "settled");
  assert.deepEqual(permRecord?.permission?.final, { behavior: "deny", selectedActionId: "decline" });
});

test("resolved() still dispatches normally when request snapshot is absent (!old) on an active open idle session", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-open-no-old-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const config = settingsSchema.parse({
    enabled: true,
    hookRules: [
      {
        id: "open-resolved",
        enabled: true,
        event: "resolved",
        providers: ["*"],
        actions: [{ type: "note", text: "open-session-resolved" }],
      },
    ],
  });

  const setup = makeRuntime(t, dir, config);
  const requestId = "req-no-prior-file";
  const reqPath = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");

  await setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });

  assert.deepEqual(setup.notes, ["open-session-resolved"]);
  const stored = JSON.parse(await readFile(reqPath, "utf8")) as { done?: boolean; requestId?: string };
  assert.equal(stored.done, true);
  assert.equal(stored.requestId, requestId);
});

for (const operation of ["stat", "read", "remove"] as const) {
  test(`unresolved request facts survive reopening during the final ${operation} await`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-er-final-reopen-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ enabled: true, hookRules: [
      { id: "specific", enabled: true, event: "resolved", providers: ["*"],
        tests: [[{ field: "request.command", op: "equal", value: "git status" }]],
        actions: [{ type: "note", text: "original-facts" }] },
      { id: "fallback", enabled: true, event: "resolved", providers: ["*"], actions: [{ type: "note", text: "fallback" }] },
    ] });
    const setup = makeRuntime(t, dir, config);
    await (setup.runtime as unknown as { changes: Promise<void> }).changes;
    await setup.runtime.closed(baseAgent);
    setup.snapshot.status = "closed";
    const requestId = "old-unresolved";
    const path = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
    const original = { agentId: baseAgent.id, requestId, done: false, facts: {
      "request.id": requestId, "request.kind": "tool", "request.command": "git status",
      $requestFieldsVersion: PERMISSION_FIELDS_VERSION,
    } };
    await writeAtomic(path, original);
    const expired = new Date(Date.now() - 31 * 86400000);
    await utimes(path, expired, expired);
    const entered = gate(), finish = gate();
    const files = (setup.runtime as unknown as { requestFiles: {
      stat(path: string): Promise<unknown>;
      read(path: string): Promise<unknown>;
      remove(path: string): Promise<unknown>;
    } }).requestFiles;
    const actual = files[operation].bind(files);
    let calls = 0;
    files[operation] = async candidate => {
      const result = await actual(candidate);
      if (candidate === path && ++calls === (operation === "remove" ? 1 : 2)) {
        entered.release();
        await finish.waiting;
      }
      return result;
    };
    const maintenance = setup.runtime.pruneMaintenance();
    try {
      await Promise.race([entered.waiting, maintenance]);
      setup.snapshot.status = "idle";
      await setup.runtime.opened(baseAgent.id);
    } finally {
      finish.release();
    }
    const pruned = await maintenance;
    assert.equal(pruned.requests, 0, "unresolved facts must survive retention even if a reopen overlaps cleanup I/O");
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), original);
    await setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });
    assert.deepEqual(setup.notes, ["original-facts"]);
  });
}

for (const identity of ["agent-only", "reminder-only"] as const) {
  test(`unresolved legacy request facts protect queued resolved callbacks with ${identity} identity`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-er-legacy-lane-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ enabled: true, hookRules: [{ id: "specific", enabled: true, event: "resolved", providers: ["*"],
      tests: [[{ field: "request.command", op: "equal", value: "git status" }]],
      actions: [{ type: "note", text: "legacy-facts" }] }] });
    const setup = makeRuntime(t, dir, config);
    await (setup.runtime as unknown as { changes: Promise<void> }).changes;
    await setup.runtime.closed(baseAgent);
    setup.snapshot.status = "closed";
    const requestId = "old-legacy";
    const path = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
    const facts = { "request.id": requestId, "request.kind": "tool", "request.command": "git status",
      $requestFieldsVersion: PERMISSION_FIELDS_VERSION };
    await writeAtomic(path, { ...(identity === "agent-only" && { agentId: baseAgent.id }), done: false, facts });
    const expired = new Date(Date.now() - 31 * 86400000);
    await utimes(path, expired, expired);
    if (identity === "reminder-only") {
      const reminder = join(setup.eventsDir, "reminders", hash(JSON.stringify([baseAgent.id, "slowRequest", requestId])) + ".json");
      await writeAtomic(reminder, { agent: { id: baseAgent.id }, event: "slowRequest", id: requestId, start: expired.getTime(), facts });
      await utimes(reminder, expired, expired);
    }
    const blocked = gate();
    const runtime = setup.runtime as unknown as {
      enqueue(agent: string, fn: () => Promise<void>, lane: string): Promise<void>;
    };
    const ahead = runtime.enqueue(baseAgent.id, () => blocked.waiting, requestLane(baseAgent.id, requestId));
    const after = setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });
    try {
      const pruned = await setup.runtime.pruneMaintenance();
      assert.equal(pruned.requests, 0, "legacy unresolved facts remain available to the queued after-hook");
      await access(path);
    } finally {
      blocked.release();
      await Promise.all([ahead, after]);
    }
    assert.deepEqual(setup.notes, ["legacy-facts"]);
  });
}

test("legacy joined facts without a projection version still dispatch supported resolved conditions", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-legacy-facts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = settingsSchema.parse({ enabled: true, hookRules: [{ id: "legacy", enabled: true, event: "resolved", providers: ["*"],
    tests: [[{ field: "tool.name", op: "equal", value: "bash" }]],
    actions: [{ type: "note", text: "legacy-without-version" }] }] });
  const setup = makeRuntime(t, dir, config);
  const requestId = "legacy-no-version";
  const path = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
  await writeAtomic(path, { done: false, facts: { "request.id": requestId, "request.kind": "tool", "tool.name": "bash" } });
  await setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });
  assert.deepEqual(setup.notes, ["legacy-without-version"]);
});

test("missing request snapshot and unknown lookup settles permission evidence without fallback dispatch", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-unknown-after-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = settingsSchema.parse({ enabled: true, hookRules: [
    { id: "permission", enabled: true, event: "permission", providers: ["*"], actions: [{ type: "permission", decision: "allow" }] },
    { id: "fallback", enabled: true, event: "resolved", providers: ["*"], actions: [{ type: "note", text: "fallback" }] },
  ] });
  const request = { id: "pruned-before-upgrade", kind: "tool" as const, name: "bash", provider: "codex" };
  let failLookup = false;
  const snapshot = { ...baseAgent, status: "idle", pendingPermissions: [request], activeTurn: null, archivedAt: null } as unknown as PaseoAgent;
  const setup = makeRuntime(t, dir, config, { refresh: async () => {
    if (failLookup) throw new Error("temporary refresh failure");
    return { agent: snapshot };
  } });
  await setup.runtime.permission({ agent: baseAgent, request });
  await setup.runtime.closed(baseAgent);
  const path = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, request.id])) + ".json");
  await rm(path);
  failLookup = true;
  await setup.runtime.resolved({ agent: baseAgent, requestId: request.id, resolution: { behavior: "deny" } });
  assert.deepEqual(setup.notes, []);
  await assert.rejects(() => access(path));
  const history = await setup.runner.history(baseAgent.id);
  assert.equal(history.some(record => record.event === "resolved"), false);
  assert.deepEqual(history.find(record => record.event === "permission")?.permission?.final, { behavior: "deny" });
});

for (const activity of ["active", "inactive", "unknown"] as const) {
  for (const facts of [undefined, {}, { "request.kind": "tool", "request.id": "different-request" }]) {
    const provenance = facts === undefined ? "missing facts" : Object.keys(facts).length ? "mismatched identity" : "empty facts";
    test(`${provenance} never dispatches fallback with ${activity} session activity`, async t => {
      const dir = await mkdtemp(join(tmpdir(), "paseo-er-empty-after-"));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const config = settingsSchema.parse({ enabled: true, hookRules: [
        { id: "permission", enabled: true, event: "permission", providers: ["*"], actions: [{ type: "permission", decision: "allow" }] },
        { id: "fallback", enabled: true, event: "resolved", providers: ["*"], actions: [{ type: "note", text: "fallback" }] },
      ] });
      const requestId = "old-empty";
      let checkActivity = false;
      const snapshot = { ...baseAgent, status: "idle", archivedAt: null,
        pendingPermissions: [{ id: requestId, kind: "tool", provider: "codex", name: "bash" }], activeTurn: null } as unknown as PaseoAgent;
      const setup = makeRuntime(t, dir, config, { refresh: async () => {
        if (checkActivity && activity === "unknown") throw new Error("temporary refresh failure");
        return { agent: checkActivity ? { ...snapshot, status: activity === "active" ? "idle" : "closed" } as PaseoAgent : snapshot };
      } });
      await setup.runtime.permission({ agent: baseAgent, request: snapshot.pendingPermissions[0] });
      checkActivity = true;
      const path = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
      const empty = { agentId: baseAgent.id, requestId, done: true, ...(facts && { facts }) };
      await writeAtomic(path, empty);
      await setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });
      assert.deepEqual(setup.notes, []);
      assert.deepEqual(JSON.parse(await readFile(path, "utf8")), empty);
      const history = await setup.runner.history(baseAgent.id);
      assert.equal(history.some(record => record.event === "resolved"), false);
      assert.deepEqual(history.find(record => record.event === "permission")?.permission?.final, { behavior: "allow" });
    });
  }
}

test("unresolved facts survive close, maintenance, restart, and reopen until a late resolution", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-retained-restart-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = settingsSchema.parse({ enabled: true, hookRules: [
    { id: "specific", enabled: true, event: "resolved", providers: ["*"],
      tests: [[{ field: "request.command", op: "equal", value: "git status" }]],
      actions: [{ type: "note", text: "retained-after-restart" }] },
    { id: "fallback", enabled: true, event: "resolved", providers: ["*"], actions: [{ type: "note", text: "fallback" }] },
  ] });
  const first = makeRuntime(t, dir, config);
  const request = { id: "long-pending", kind: "tool" as const, provider: "codex", name: "bash", input: { command: "git status" } };
  await first.runtime.permission({ agent: baseAgent, request });
  await first.runtime.closed(baseAgent);
  first.snapshot.status = "closed";
  const path = join(first.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, request.id])) + ".json");
  const expired = new Date(Date.now() - 31 * 86400000);
  await utimes(path, expired, expired);
  assert.equal((await first.runtime.pruneMaintenance()).requests, 0);
  await Promise.all([first.runtime.stop(), first.runner.stop(), first.controller.dispose()]);

  const second = makeRuntime(t, dir, config);
  second.snapshot.status = "closed";
  await (second.runtime as unknown as { changes: Promise<void> }).changes;
  assert.equal((await second.runtime.pruneMaintenance()).requests, 0);
  second.snapshot.status = "idle";
  await second.runtime.opened(baseAgent.id);
  await second.runtime.resolved({ agent: baseAgent, requestId: request.id, resolution: { behavior: "allow" } });
  assert.deepEqual(second.notes, ["retained-after-restart"]);
  const row = JSON.parse(await readFile(path, "utf8")) as { done: boolean; facts: Record<string, unknown> };
  assert.equal(row.done, true);
  assert.equal(row.facts["request.command"], "git status");
  await utimes(path, expired, expired);
  assert.equal((await second.runtime.pruneMaintenance()).requests, 1);
  await assert.rejects(() => access(path));
  // The durable resolved execution receipt still suppresses a duplicate after cleanup.
  await second.runtime.resolved({ agent: baseAgent, requestId: request.id, resolution: { behavior: "allow" } });
  assert.deepEqual(second.notes, ["retained-after-restart"]);
});

for (const invalid of [null, false, 0, ""]) {
  test(`invalid request snapshot ${JSON.stringify(invalid)} is distinct from a missing file`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-er-invalid-after-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ enabled: true, hookRules: [{ id: "fallback", enabled: true, event: "resolved", providers: ["*"],
      actions: [{ type: "note", text: "fallback" }] }] });
    const setup = makeRuntime(t, dir, config);
    const requestId = "invalid-snapshot";
    const path = join(setup.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
    await writeAtomic(path, invalid);
    await setup.runtime.resolved({ agent: baseAgent, requestId, resolution: { behavior: "allow" } });
    assert.deepEqual(setup.notes, []);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), invalid);
  });
}


test("a delayed close keeps the next open generation and both closes get distinct identities", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-reopen-generation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = settingsSchema.parse({ hookRules: [
    { id: "on-close", enabled: true, event: "closed", providers: ["*"], actions: [{ type: "note", text: "closed" }] },
  ] });
  const f = makeRuntime(t, dir, config);
  const path = join(f.eventsDir, "opens", hash(baseAgent.id) + ".json");
  await f.runtime.opened(baseAgent.id);
  const first = JSON.parse(await readFile(path, "utf8")).id;
  const close = f.runtime.closed(baseAgent);
  const reopen = f.runtime.opened(baseAgent.id);
  await Promise.all([close, reopen]);
  const second = JSON.parse(await readFile(path, "utf8")).id;
  assert.notEqual(second, first);
  await f.runtime.closed(baseAgent);
  await assert.rejects(() => access(path), { code: "ENOENT" });
  assert.deepEqual(f.notes, ["closed", "closed"]);
});

for (const secondLookup of ["active", "unknown"] as const) {
  test(`maintenance preserves expired pending request facts when the second lookup is ${secondLookup}`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-er-orphan-race-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ hookRules: [] });
    let lookups = 0;
    const f = makeRuntime(t, dir, config, { refresh: async () => {
      if (++lookups === 1) return null;
      if (secondLookup === "unknown") throw new Error("daemon temporarily unavailable");
      return { agent: f.snapshot };
    } });
    const requestId = "pending";
    const path = join(f.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, requestId])) + ".json");
    await writeAtomic(path, { agentId: baseAgent.id, requestId, done: false, facts: {} });
    const expired = new Date(Date.now() - 31 * 86400000);
    await utimes(path, expired, expired);
    assert.equal((await f.runtime.pruneMaintenance()).requests, 0);
    assert.equal(lookups, 2);
    await access(path);
  });
}


const generationReminderRules = settingsSchema.parse({ hookRules: [{
  id: "slow-request", enabled: true, event: "slowRequest", providers: ["*"],
  tests: [[{ field: "wait.minutes", op: "gte", value: 60 }]],
  actions: [{ type: "note", text: "slow" }],
}] });
const generationRequest = { id: "same-pending-request", kind: "tool" as const, provider: "codex", name: "read" };
type ReminderTestRuntime = {
  changes: Promise<void>;
  tasks: Map<string, Promise<void>>;
  timers: Map<string, unknown>;
  enqueue(agentId: string, run: () => Promise<void>): Promise<void>;
};
function generationReminderPath(eventsDir: string, openId: string) {
  return join(eventsDir, "reminders", hash(JSON.stringify([baseAgent.id, "slowRequest", generationRequest.id, openId])) + ".json");
}

test("a queued close clears only old reminders when the reopened session reuses the same request ID", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-reminder-reopen-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = makeRuntime(t, dir, generationReminderRules);
  const runtime = f.runtime as unknown as ReminderTestRuntime;
  await runtime.changes;
  const opened = join(f.eventsDir, "opens", hash(baseAgent.id) + ".json");
  await f.runtime.opened(baseAgent.id);
  const first = generationReminderPath(f.eventsDir, JSON.parse(await readFile(opened, "utf8")).id);
  await f.runtime.permission({ agent: baseAgent, request: generationRequest });
  assert.ok(runtime.timers.has(first));

  const release = gate();
  const ahead = runtime.enqueue(baseAgent.id, () => release.waiting);
  const close = f.runtime.closed(baseAgent);
  let next: string;
  try {
    await f.runtime.opened(baseAgent.id);
    next = generationReminderPath(f.eventsDir, JSON.parse(await readFile(opened, "utf8")).id);
    assert.notEqual(first, next);
    await f.runtime.permission({ agent: baseAgent, request: generationRequest });
    assert.ok(runtime.timers.has(next), "new permission lane arms its timer before old close cleanup");
  } finally {
    release.release();
    await Promise.all([ahead, close]);
  }
  assert.equal(runtime.timers.has(first), false);
  await assert.rejects(() => access(first), { code: "ENOENT" });
  assert.ok(runtime.timers.has(next));
  await access(next);
  await f.runtime.resolved({ agent: baseAgent, requestId: generationRequest.id, resolution: { behavior: "allow" } });
  assert.equal(runtime.timers.has(next), false);
  await assert.rejects(() => access(next), { code: "ENOENT" });
});

for (const event of ["slowRequest", "slowTurn"] as const) {
  const rule = (id: string, minutes: number) => ({
    id, event, enabled: true, providers: ["*"],
    tests: [[{ field: "wait.minutes", op: "gte", value: minutes }]],
    actions: [{ type: "note", text: id }],
  });

  async function setup(t: TestContext, dir: string, config: RecoverySettings, notes: string[]) {
    const f = makeRuntime(t, dir, config, { notes });
    const runtime = f.runtime as unknown as ReminderTestRuntime;
    await runtime.changes;
    const dispatch = t.mock.method(f.runner, "dispatch");
    const attempts = () => dispatch.mock.calls.filter(call => call.arguments[0] === event).length;
    async function replay(id = generationRequest.id, refresh = false) {
      const before = attempts();
      if (event === "slowRequest") {
        const request = { ...generationRequest, id };
        f.snapshot.pendingPermissions = [request];
        await f.runtime.permission({ agent: baseAgent, request });
      } else {
        f.snapshot.activeTurn = { turnId: id } as PaseoAgent["activeTurn"];
        await f.runtime.started({ agent: baseAgent, turnId: id });
      }
      if (refresh) {
        f.runtime.settingsChanged(config);
        await runtime.changes;
      }
      // Wait for every rule to reach the runner and the reminder to finish, even on a dedup hit.
      await until(async () => attempts() >= before + config.hookRules.length &&
        (await readdir(join(f.eventsDir, "reminders"))).length === 0);
    }
    return { ...f, replay };
  }

  test(`${event} delivers only once for the same ID across reopen, replay, settings refresh and restart`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-er-replay-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ hookRules: [rule("slow", 0.0002)] });
    const notes: string[] = [];
    const first = await setup(t, dir, config, notes);
    await first.runtime.opened(baseAgent.id);
    await first.replay();
    assert.deepEqual(notes, ["slow"]);
    await first.runtime.closed(baseAgent); // No resolution or turn end: the original work may still be pending.
    await first.runtime.opened(baseAgent.id);
    await first.replay();
    assert.deepEqual(notes, ["slow"]);
    await first.replay(generationRequest.id, true);
    assert.deepEqual(notes, ["slow"]);
    await Promise.all([first.runtime.stop(), first.runner.stop(), first.controller.dispose()]);

    const restarted = await setup(t, dir, config, notes);
    await restarted.replay();
    assert.deepEqual(notes, ["slow"]);
    await restarted.replay("different-id");
    assert.deepEqual(notes, ["slow", "slow"]);
  });

  test(`${event} honors a legacy receipt without losing escalation, including after ledger compaction`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-er-legacy-receipt-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ hookRules: [rule("slow", 0.0002), rule("later", 0.0004)] });
    const f = await setup(t, dir, config, []);
    await f.runtime.opened(baseAgent.id);
    // Before per-rule escalation the runner received the bare request/turn ID.
    const id = generationRequest.id;
    const facts = event === "slowRequest" ? { "request.id": id, "request.kind": "tool" } : { "turn.id": id };
    await f.runner.dispatch(event, baseAgent, id, { ...facts, "wait.minutes": 1 }, async action => {
      assert.equal(action.type, "note");
      f.notes.push(action.text);
      return "sent";
    });
    assert.deepEqual(f.notes, ["slow"]);
    await f.replay();
    assert.deepEqual(f.notes, ["slow", "later"]);
    assert.equal((await f.runner.pruneHistory(baseAgent.id, { maxRecords: 0 })).runs, 2);
    await f.runtime.closed(baseAgent);
    await f.runtime.opened(baseAgent.id);
    await f.replay();
    assert.deepEqual(f.notes, ["slow", "later"]);
  });
}

test("a restart after an interrupted close cannot adopt a legacy reminder into a new open", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-legacy-reopen-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const eventsDir = join(dir, "events");
  const opened = join(eventsDir, "opens", hash(baseAgent.id) + ".json");
  const legacy = join(eventsDir, "reminders", hash(JSON.stringify([baseAgent.id, "slowRequest", generationRequest.id])) + ".json");
  // Old versions wrote plain open markers but no reminder generation. A clock
  // adjustment can make their timestamps unsuitable for comparing generations.
  const start = Date.now() + 10_000;
  await writeAtomic(opened, { id: "old-open", agentId: baseAgent.id, updatedAt: start + 1 });
  await writeAtomic(legacy, { agent: { id: baseAgent.id }, event: "slowRequest", id: generationRequest.id, start, facts: {} });

  const first = makeRuntime(t, dir, generationReminderRules);
  const runtime = first.runtime as unknown as ReminderTestRuntime;
  await runtime.changes;
  assert.ok(runtime.timers.has(legacy), "an upgrade alone must not invalidate a legacy reminder");

  const entered = gate(), resume = gate();
  const ahead = runtime.enqueue(baseAgent.id, () => { entered.release(); return resume.waiting; });
  await entered.waiting;
  const closing = first.runtime.closed(baseAgent);
  let current: string;
  try {
    await first.runtime.opened(baseAgent.id);
    current = generationReminderPath(eventsDir, JSON.parse(await readFile(opened, "utf8")).id);
    await first.runtime.permission({ agent: baseAgent, request: generationRequest });
    await access(legacy);
    await access(current);
  } finally {
    const stopping = first.runtime.stop();
    resume.release();
    await Promise.all([ahead, closing, stopping]);
  }
  await access(legacy); // The queued close never reached the reminders directory.
  const second = makeRuntime(t, dir, generationReminderRules);
  const restored = second.runtime as unknown as ReminderTestRuntime;
  await restored.changes;
  assert.deepEqual([...restored.timers.keys()], [current], "only the new generation is armed");
  await assert.rejects(() => access(legacy), { code: "ENOENT" });
  await access(current);
});

test("the current reminder generation survives a daemon restart without an interactive reopen", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-reminder-restart-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = makeRuntime(t, dir, generationReminderRules);
  await (first.runtime as unknown as ReminderTestRuntime).changes;
  await first.runtime.opened(baseAgent.id);
  await first.runtime.permission({ agent: baseAgent, request: generationRequest });
  const opened = join(first.eventsDir, "opens", hash(baseAgent.id) + ".json");
  const reminder = generationReminderPath(first.eventsDir, JSON.parse(await readFile(opened, "utf8")).id);
  await Promise.all([first.runtime.stop(), first.runner.stop(), first.controller.dispose()]);

  const second = makeRuntime(t, dir, generationReminderRules);
  const runtime = second.runtime as unknown as ReminderTestRuntime;
  await runtime.changes;
  assert.ok(runtime.timers.has(reminder), "reload restores the same generation");
  await second.runtime.closed(baseAgent);
  assert.equal(runtime.timers.has(reminder), false);
  await assert.rejects(() => access(reminder), { code: "ENOENT" });
});

test("restoring existing reminders does not wait for a blocked orphan lookup in maintenance", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-independent-restore-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const began = gate(), release = gate();
  let lookups = 0;
  const f = makeRuntime(t, dir, generationReminderRules, { refresh: async () => {
    lookups++;
    began.release();
    await release.waiting;
    return null;
  } });
  const runtime = f.runtime as unknown as ReminderTestRuntime;
  await runtime.changes;
  const orphan = join(f.eventsDir, "requests", hash(JSON.stringify(["old-agent", "old-request"])) + ".json");
  const reminder = join(f.eventsDir, "reminders", hash(JSON.stringify([baseAgent.id, "slowRequest", "live-request"])) + ".json");
  await writeAtomic(orphan, { agentId: "old-agent", requestId: "old-request", done: false, facts: {} });
  await writeAtomic(reminder, { agent: { id: baseAgent.id }, event: "slowRequest", id: "live-request", start: Date.now(), facts: {} });
  const expired = new Date(Date.now() - 31 * 86400000);
  await utimes(orphan, expired, expired);
  let maintenance: ReturnType<EventRuntime["pruneMaintenance"]> | undefined;
  try {
    f.runtime.settingsChanged(generationReminderRules);
    await until(() => runtime.timers.has(reminder));
    assert.equal(lookups, 0, "restoring settings does not query old permission snapshots");

    maintenance = f.runtime.pruneMaintenance();
    await Promise.race([began.waiting, maintenance]);
    assert.equal(lookups, 1);
    f.runtime.settingsChanged(generationReminderRules);
    await runtime.changes;
    assert.ok(runtime.timers.has(reminder));
    await access(orphan); // Maintenance is genuinely still waiting for its daemon response.
  } finally {
    release.release();
    await maintenance;
  }
  await assert.rejects(() => access(orphan), { code: "ENOENT" });
});

test("unreadable open markers defer restored reminders until a matching generation is verified", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-marker-retry-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = makeRuntime(t, dir, generationReminderRules);
  await (first.runtime as unknown as ReminderTestRuntime).changes;
  await first.runtime.opened(baseAgent.id);
  await first.runtime.permission({ agent: baseAgent, request: generationRequest });
  const opened = join(first.eventsDir, "opens", hash(baseAgent.id) + ".json");
  const marker = JSON.parse(await readFile(opened, "utf8"));
  const path = generationReminderPath(first.eventsDir, marker.id);
  await Promise.all([first.runtime.stop(), first.runner.stop(), first.controller.dispose()]);
  const due = { ...JSON.parse(await readFile(path, "utf8")), start: Date.now() - 61 * 60000 };
  await writeAtomic(path, due);
  await writeFile(opened, "{");

  const second = makeRuntime(t, dir, generationReminderRules);
  second.snapshot.pendingPermissions = [generationRequest];
  const runtime = second.runtime as unknown as ReminderTestRuntime;
  await runtime.changes;
  await access(path);
  assert.ok(runtime.timers.has(path), "a retry is scheduled, not an unverified dispatch");
  for (const invalid of [{ id: 0 }, { ...marker, agentId: "another-session" }, { ...marker, generationBoundReminders: "invalid" }]) {
    await writeAtomic(opened, invalid);
    second.runtime.settingsChanged();
    await runtime.changes;
    await access(path);
    assert.ok(runtime.timers.has(path));
  }
  assert.deepEqual(second.notes, []);
  await writeAtomic(opened, marker);
  second.runtime.settingsChanged();
  await runtime.changes;
  await until(async () => second.notes.length === 1 && (await readdir(join(first.eventsDir, "reminders"))).length === 0);
  assert.deepEqual(second.notes, ["slow"]);
});

test("a marker read error just before dispatch retries instead of deleting a verified reminder", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-marker-dispatch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = join(dir, "events");
  const opened = join(events, "opens", hash(baseAgent.id) + ".json");
  const marker = { id: "current", agentId: baseAgent.id, updatedAt: Date.now() };
  const path = generationReminderPath(events, marker.id);
  await writeAtomic(opened, marker);
  await writeAtomic(path, { agent: { id: baseAgent.id }, event: "slowRequest", id: generationRequest.id,
    openId: marker.id, start: Date.now() - 61 * 60000, facts: {} });
  let lookups = 0;
  const snapshot = { ...baseAgent, status: "idle", pendingPermissions: [generationRequest],
    activeTurn: null, archivedAt: null } as unknown as PaseoAgent;
  const f = makeRuntime(t, dir, generationReminderRules, { refresh: async () => {
    if (++lookups === 1) await writeFile(opened, "{");
    return { agent: snapshot };
  } });
  const runtime = f.runtime as unknown as ReminderTestRuntime;
  await runtime.changes;
  await until(() => lookups > 0 && runtime.timers.has(path));
  assert.deepEqual(f.notes, []);
  await access(path);
  await writeAtomic(opened, marker);
  f.runtime.settingsChanged();
  await runtime.changes;
  await until(() => f.notes.length > 0);
  // The note is visible before the execution record and reminder cleanup finish.
  await runtime.tasks.get(requestLane(baseAgent.id, generationRequest.id));
  assert.deepEqual(f.notes, ["slow"]);
  assert.equal(runtime.timers.has(path), false);
  await assert.rejects(() => access(path), { code: "ENOENT" });
});

test("a missing or superseded open marker still invalidates a generation-bound reminder", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-marker-mismatch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const replaced of [false, true]) {
    const workspace = join(dir, replaced ? "replaced" : "missing");
    const events = join(workspace, "events");
    if (replaced) await writeAtomic(join(events, "opens", hash(baseAgent.id) + ".json"),
      { id: "new", agentId: baseAgent.id, updatedAt: Date.now() });
    const path = generationReminderPath(events, "old");
    await writeAtomic(path, { agent: { id: baseAgent.id }, event: "slowRequest", id: generationRequest.id,
      openId: "old", start: Date.now(), facts: {} });
    const f = makeRuntime(t, workspace, generationReminderRules);
    const runtime = f.runtime as unknown as ReminderTestRuntime;
    await runtime.changes;
    assert.equal(runtime.timers.has(path), false);
    await assert.rejects(() => access(path), { code: "ENOENT" });
  }
});

async function newReminderWithUnreadableMarker(t: TestContext, event: "slowRequest" | "slowTurn") {
  const dir = await mkdtemp(join(tmpdir(), "paseo-er-new-reminder-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const turnId = "original-turn";
  const config = settingsSchema.parse({ hookRules: [{
    id: "delayed", enabled: true, event, providers: ["*"],
    tests: [[{ field: "wait.minutes", op: "gte", value: 0.25 }, event === "slowTurn"
      ? { field: "turn.id", op: "equal", value: turnId }
      : { field: "request.command", op: "equal", value: "git status" }]],
    actions: [{ type: "note", text: event }],
  }] });
  const runnerSettings = t.mock.fn(async () => config);
  const f = makeRuntime(t, dir, config, { runnerSettings });
  const runtime = f.runtime as unknown as ReminderTestRuntime & {
    settings(): Promise<RecoverySettings>;
    waitingForOpen: Map<string, unknown>;
  };
  await runtime.changes;
  const opened = join(f.eventsDir, "opens", hash(baseAgent.id) + ".json");
  const marker = { id: "original", agentId: baseAgent.id, generationBoundReminders: true, updatedAt: Date.now() };
  await writeAtomic(opened, marker);
  await writeFile(opened, "{");
  const request = { ...generationRequest, name: "bash", input: { command: "git status" } };
  if (event === "slowTurn") f.snapshot.activeTurn = { turnId, startedAt: null };
  else f.snapshot.pendingPermissions = [request];
  const begin = (command = "git status") => event === "slowTurn"
    ? f.runtime.started({ agent: baseAgent, turnId })
    : f.runtime.permission({ agent: baseAgent, request: { ...request, input: { command } } });
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms);
    await Promise.all(runtime.tasks.values());
  };
  const reload = async () => { f.runtime.settingsChanged(); await runtime.changes; };
  const files = () => readdir(join(f.eventsDir, "reminders")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const failSettingsOnce = (after = 0) => {
    const settings = t.mock.method(runtime, "settings");
    settings.mock.mockImplementationOnce(async () => { throw new Error("settings temporarily unavailable"); }, after);
    return settings;
  };
  return { ...f, begin, tick, reload, files, marker, opened, config, turnId, timers: runtime.timers,
    failSettingsOnce, runnerSettings, waiting: runtime.waitingForOpen };
}

for (const event of ["slowRequest", "slowTurn"] as const) {
  for (const via of ["timer", "settings"] as const) {
    test(`a new ${event} survives an unreadable marker and recovers via ${via} with its original facts and start`, async t => {
      const f = await newReminderWithUnreadableMarker(t, event);
      await f.begin();
      await f.tick(30_000); // Still unreadable. No unbound snapshot or speculative dispatch.
      assert.deepEqual(await f.files(), []);
      assert.deepEqual(f.notes, []);
      if (via === "settings") await f.reload();
      await f.tick(25_000);
      await f.begin("changed");
      await writeAtomic(f.opened, f.marker);
      if (via === "settings") await f.reload();
      else await f.tick(5_000);
      const files = await f.files();
      assert.equal(files.length, 1);
      const stored = JSON.parse(await readFile(join(f.eventsDir, "reminders", files[0]), "utf8"));
      assert.equal(stored.openId, f.marker.id);
      assert.equal(stored.start, f.marker.updatedAt);
      await f.tick(1); // Already overdue; a restarted threshold would take another 15s.
      assert.deepEqual(f.notes, [event]);
      await f.reload();
      await f.tick(60_000);
      assert.deepEqual(f.notes, [event]);
      assert.equal(f.timers.size, 0);
      assert.deepEqual(await f.files(), []);
    });
  }

  for (const via of ["timer", "settings"] as const) {
    test(`a deferred ${event} survives a transient settings failure and retries via ${via}`, async t => {
      const f = await newReminderWithUnreadableMarker(t, event);
      await f.begin();
      await writeAtomic(f.opened, f.marker);
      // settingsChanged() reads the observer config before retrying individual reminders.
      const failAt = via === "settings" ? 1 : 0;
      const settings = f.failSettingsOnce(failAt);
      const retry = () => via === "settings" ? f.reload() : f.tick(30_000);
      if (via === "settings") await f.tick(20_000);
      await retry();
      assert.equal(settings.mock.calls.length, failAt + 1);
      assert.equal(f.waiting.size, 1);
      assert.equal(f.timers.size, 1);
      assert.deepEqual(await f.files(), []);
      assert.deepEqual(f.notes, []);

      await retry();
      assert.equal(f.waiting.size, 0);
      const files = await f.files();
      assert.equal(files.length, 1);
      const stored = JSON.parse(await readFile(join(f.eventsDir, "reminders", files[0]), "utf8"));
      assert.equal(stored.openId, f.marker.id);
      assert.equal(stored.start, f.marker.updatedAt);
      await f.tick(1);
      assert.deepEqual(f.notes, [event]);
      await f.reload();
      await f.tick(60_000);
      assert.deepEqual(f.notes, [event]);
      assert.deepEqual(await f.files(), []);
      assert.equal(f.timers.size, 0);
    });
  }

  test(`a new ${event} is canceled by its terminal event even while the marker is unreadable`, async t => {
    const f = await newReminderWithUnreadableMarker(t, event);
    await f.begin();
    assert.equal(f.timers.size, 1);
    if (event === "slowRequest") {
      await f.runtime.resolved({ agent: baseAgent, requestId: generationRequest.id, resolution: { behavior: "allow" } });
    } else {
      await f.runtime.ended({ agent: baseAgent, turnId: f.turnId, outcome: { kind: "canceled", reason: "test" } });
    }
    assert.equal(f.timers.size, 0);
    await writeAtomic(f.opened, f.marker);
    await f.reload();
    await f.tick(60_000);
    await f.tick(1);
    assert.deepEqual(f.notes, []);
    assert.deepEqual(await f.files(), []);
  });
}

test("settings failures before marker recovery and after handoff each leave one automatic retry", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowRequest");
  await f.begin();
  const settings = f.failSettingsOnce();
  await f.tick(30_000);
  assert.equal(f.waiting.size, 1);
  assert.equal(f.timers.size, 1);
  await writeAtomic(f.opened, f.marker);
  await f.tick(30_000);
  assert.equal(f.waiting.size, 0);
  assert.equal((await f.files()).length, 1);
  settings.mock.mockImplementationOnce(async () => { throw new Error("settings temporarily unavailable"); });
  await f.tick(1);
  assert.deepEqual(f.notes, []);
  assert.equal(f.timers.size, 1);
  assert.equal((await f.files()).length, 1);
  await f.tick(30_000);
  assert.deepEqual(f.notes, ["slowRequest"]);
  assert.deepEqual(await f.files(), []);
  assert.equal(f.timers.size, 0);
});

test("a failed handoff cannot subsequently adopt a different open ID with the same timestamp", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowTurn");
  await f.begin();
  await writeAtomic(f.opened, f.marker);
  f.failSettingsOnce();
  await f.tick(30_000);
  assert.equal(f.waiting.size, 1);
  await writeAtomic(f.opened, { ...f.marker, id: "different" });
  await f.tick(30_000);
  await f.tick(1);
  assert.deepEqual(f.notes, []);
  assert.deepEqual(await f.files(), []);
  assert.equal(f.waiting.size, 0);
  assert.equal(f.timers.size, 0);
});

for (const change of ["closed", "opened", "stop", "missing", "newer", "disabled", "not pending"] as const) {
  test(`a new reminder does not outlive an unreadable marker when ${change}`, async t => {
    const f = await newReminderWithUnreadableMarker(t, "slowRequest");
    await f.begin();
    assert.equal(f.timers.size, 1);
    switch (change) {
      case "closed": await f.runtime.closed(baseAgent); await f.runtime.opened(baseAgent.id); break;
      case "opened": await f.runtime.opened(baseAgent.id); break;
      case "stop": await f.runtime.stop(); break;
      case "missing": await rm(f.opened); break;
      case "newer": await writeAtomic(f.opened, { ...f.marker, id: "new", updatedAt: Date.now() + 1 }); break;
      case "disabled": f.config.hookRules = []; break;
      case "not pending": f.snapshot.pendingPermissions = []; await writeAtomic(f.opened, f.marker); break;
    }
    if (change === "closed" || change === "opened" || change === "stop") assert.equal(f.timers.size, 0);
    await f.reload();
    await f.tick(30_000);
    await f.tick(1);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.notes, []);
    assert.deepEqual(await f.files(), []);
  });
}

test("opening during an in-flight marker retry cannot bind the old request to a new generation", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowRequest");
  await f.begin();
  assert.equal(f.timers.size, 1);
  const entered = gate(), finish = gate();
  const runtime = f.runtime as unknown as { readOpenGeneration(id: string): Promise<unknown> };
  const read = runtime.readOpenGeneration.bind(f.runtime);
  runtime.readOpenGeneration = async id => {
    entered.release();
    await finish.waiting;
    return read(id);
  };
  const retry = f.tick(30_000);
  await Promise.race([entered.waiting, retry.then(() => assert.fail("retry did not read the marker"))]);
  const opening = f.runtime.opened(baseAgent.id);
  finish.release();
  await Promise.all([retry, opening]);
  await f.tick(30_000);
  await f.tick(1);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.notes, []);
  assert.deepEqual(await f.files(), []);
});

test("a deferred request does not delay the same request ID on a different agent", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowRequest");
  await f.begin();
  const other = { ...baseAgent, id: "other-agent" };
  await f.runtime.opened(other.id);
  f.snapshot.id = other.id;
  await f.runtime.permission({ agent: other, request: f.snapshot.pendingPermissions[0] });
  await f.tick(15_000);
  assert.deepEqual(f.notes, ["slowRequest"]);
  assert.equal(f.timers.size, 1, "only the unreadable agent is still waiting");
  f.snapshot.id = baseAgent.id;
  await writeAtomic(f.opened, f.marker);
  await f.reload();
  await f.tick(1);
  assert.deepEqual(f.notes, ["slowRequest", "slowRequest"]);
  assert.equal(f.timers.size, 0);
});

for (const event of ["slowRequest", "slowTurn"] as const) {
  for (const via of ["timer", "settings"] as const) {
    test(`persisted ${event} recovers via ${via} after a settings interruption during restore`, async t => {
      const f = await newReminderWithUnreadableMarker(t, event);
      await writeAtomic(f.opened, f.marker);
      await f.begin();
      const [name] = await f.files();
      const path = join(f.eventsDir, "reminders", name);
      const before = await readFile(path, "utf8");
      const settings = f.failSettingsOnce(1); // The observer config succeeds; the persisted reminder read fails.
      await f.reload();
      assert.equal(settings.mock.calls.length, 2);
      assert.equal(await readFile(path, "utf8"), before);
      assert.deepEqual(f.notes, []);

      if (via === "timer") await f.tick(30_000);
      else { await f.reload(); await f.tick(15_000); }
      await f.tick(1); // An overdue timer is armed for the next millisecond.
      assert.deepEqual(f.notes, [event]);
      await f.tick(60_000);
      assert.deepEqual(f.notes, [event]);
      assert.equal(f.timers.size, 0);
      assert.deepEqual(await f.files(), []);
    });
  }

  test(`persisted ${event} retry after a settings interruption is canceled by its terminal event`, async t => {
    const f = await newReminderWithUnreadableMarker(t, event);
    await writeAtomic(f.opened, f.marker);
    await f.begin();
    f.failSettingsOnce(1);
    await f.reload();
    assert.equal(f.timers.size, 1);
    if (event === "slowRequest") {
      await f.runtime.resolved({ agent: baseAgent, requestId: generationRequest.id, resolution: { behavior: "allow" } });
    } else {
      await f.runtime.ended({ agent: baseAgent, turnId: f.turnId, outcome: { kind: "completed" } });
    }
    assert.equal(f.timers.size, 0);
    await f.tick(30_000);
    await f.tick(1);
    assert.deepEqual(f.notes, []);
    assert.deepEqual(await f.files(), []);
  });
}

const reminderDueMs = 15_000;
const reminderRetryMs = 30_000;

test("disabled permission rules still receive only sanitized, valid foreground samples", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-permission-observation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { runtime, controller } = makeRuntime(t, dir, settingsSchema.parse({ enabled: false }));
  const observation = controller.observation;
  observation.update(baseAgent.id, "start");
  const request = {
    ...generationRequest,
    id: "private-request",
    name: "private-tool",
    description: "private-description",
    input: { command: "private-command" },
  };
  await runtime.permission({ agent: baseAgent, request });
  const foreground = observation.update(baseAgent.id, "read");
  assert.deepEqual(foreground.entries.map(row => row.decision), ["received", "disabled"]);
  await runtime.permission({ agent: { ...baseAgent, background: true }, request });
  await runtime.permission({ agent: baseAgent, request: { ...request, input: { command: ["invalid"] } } });
  const maxRequestTextLength = 65_536;
  await runtime.permission({ agent: baseAgent, request: { ...request, title: "x".repeat(maxRequestTextLength + 1) } });
  const state = observation.update(baseAgent.id, "read");
  assert.deepEqual(state.samples?.map(row => row.sample), [{
    event: "permission", provider: baseAgent.provider, workspaceId: baseAgent.workspaceId,
    hasTurn: false, requestKind: "tool",
  }]);
  assert.doesNotMatch(JSON.stringify(state), /private-/);
});

for (const event of ["slowRequest", "slowTurn"] as const) {
  test(`${event} records a single redacted sample at evaluation with the measured wait and decision`, async t => {
    const fixture = await newReminderWithUnreadableMarker(t, event);
    const observation = fixture.controller.observation;
    await writeAtomic(fixture.opened, fixture.marker);
    await fixture.begin();
    observation.update(baseAgent.id, "start");
    const overdueMs = reminderDueMs * 2;
    await fixture.tick(overdueMs);
    const state = observation.update(baseAgent.id, "read");
    assert.deepEqual(state.samples?.map(row => row.sample), [{
      event, provider: baseAgent.provider, workspaceId: baseAgent.workspaceId,
      hasTurn: event === "slowTurn", waitMinutes: overdueMs / 60_000,
      ...(event === "slowRequest" && { requestKind: "tool" }),
    }]);
    assert.equal(state.entries.filter(row => row.decision === "received").length, 1);
    const selection = state.entries.find(row => row.decision === "selected");
    assert.ok(selection);
    assert.equal(selection.correlation, state.samples?.[0].correlation);
    assert.doesNotMatch(JSON.stringify(state), /git status|bash|original-turn|same-pending-request/);
    assert.deepEqual(fixture.notes, [event]);
  });
}

for (const restart of [false, true]) {
  test(`simultaneous reminders share one observation without crossing windows (restart: ${restart})`, async t => {
    const fixture = await newReminderWithUnreadableMarker(t, "slowTurn");
    await writeAtomic(fixture.opened, fixture.marker);
    fixture.config.hookRules.push({ ...fixture.config.hookRules[0], id: "second", actions: [{ type: "note", text: "second" }] });
    await fixture.begin();
    const observation = fixture.controller.observation;
    observation.update(baseAgent.id, "start");
    await fixture.tick(reminderDueMs);
    if (restart) {
      observation.update(baseAgent.id, "stop");
      observation.update(baseAgent.id, "start");
    }
    await fixture.tick(1);
    assert.deepEqual(fixture.notes, ["slowTurn", "second"]);
    const state = observation.update(baseAgent.id, "read");
    assert.equal(state.samples?.length, restart ? 0 : 1);
    if (restart) assert.deepEqual(state.entries, []);
    else {
      assert.deepEqual(state.entries.filter(row => row.decision === "selected").map(row => row.ruleId), ["delayed", "second"]);
      assert.ok(state.entries.every(row => row.correlation === state.samples?.[0].correlation));
      assert.doesNotMatch(JSON.stringify(state), /original-turn/);
    }
  });
}

test("a nonmatching sibling does not mask the reminder already selected for the same sample", async t => {
  const fixture = await newReminderWithUnreadableMarker(t, "slowTurn");
  await writeAtomic(fixture.opened, fixture.marker);
  const [first] = fixture.config.hookRules;
  fixture.config.hookRules.push({ ...first, id: "different-provider", providers: ["other-provider"] });
  await fixture.begin();
  const observation = fixture.controller.observation;
  observation.update(baseAgent.id, "start");
  await fixture.tick(reminderDueMs);
  await fixture.tick(1);
  const state = observation.update(baseAgent.id, "read");
  assert.deepEqual(fixture.notes, ["slowTurn"]);
  assert.ok(state.entries.some(entry => entry.decision === "selected" && entry.ruleId === first.id));
  assert.ok(!state.entries.some(entry => entry.decision === "no-match"));
});

test("a due request with no matching command still supplies a slowRequest sample", async t => {
  const fixture = await newReminderWithUnreadableMarker(t, "slowRequest");
  await writeAtomic(fixture.opened, fixture.marker);
  await fixture.begin("private-command");
  const observation = fixture.controller.observation;
  observation.update(baseAgent.id, "start");
  await fixture.tick(reminderDueMs);
  const state = observation.update(baseAgent.id, "read");
  assert.equal(state.samples?.[0].sample?.event, "slowRequest");
  assert.deepEqual(state.entries.map(row => row.decision), ["received", "no-match"]);
  assert.doesNotMatch(JSON.stringify(state), /private-command/);
  assert.deepEqual(fixture.notes, []);
});

for (const phase of ["initial dispatch", "open marker retry"]) {
  test(`a temporary file read failure during ${phase} survives settings refresh`, async t => {
    const fixture = await newReminderWithUnreadableMarker(t, "slowRequest");
    await writeAtomic(fixture.opened, fixture.marker);
    await fixture.begin();
    if (phase === "open marker retry") {
      await writeFile(fixture.opened, "{");
      await fixture.reload();
      await writeAtomic(fixture.opened, fixture.marker);
    }
    const [name] = await fixture.files();
    const path = join(fixture.eventsDir, "reminders", name);
    const saved = join(fixture.eventsDir, "saved-reminder");
    await rename(path, saved);
    await mkdir(path);
    await fixture.tick(phase === "initial dispatch" ? reminderDueMs : reminderRetryMs);
    assert.deepEqual(fixture.notes, []);
    await fixture.reload();

    await rm(path, { recursive: true });
    await rename(saved, path);
    await fixture.tick(reminderRetryMs);
    // Restoring an overdue reminder schedules dispatch on the next timer tick.
    await fixture.tick(1);
    assert.deepEqual(fixture.notes, ["slowRequest"]);
    assert.deepEqual(await fixture.files(), []);
  });
}

test("refresh skips a reminder replaced by a different turn without dispatching or deleting it", async t => {
  const fixture = await newReminderWithUnreadableMarker(t, "slowTurn");
  await writeAtomic(fixture.opened, fixture.marker);
  await fixture.begin();
  const [name] = await fixture.files();
  const path = join(fixture.eventsDir, "reminders", name);
  const original = JSON.parse(await readFile(path, "utf8"));
  const replacement = { ...original, id: "another-turn" };
  await writeAtomic(path, replacement);
  await fixture.reload();
  await fixture.tick(reminderDueMs);
  assert.deepEqual(fixture.notes, []);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), replacement);
});

test("a due reminder retries a settings failure before dispatch without repeating earlier deliveries", async t => {
  const fixture = await newReminderWithUnreadableMarker(t, "slowTurn");
  await writeAtomic(fixture.opened, fixture.marker);
  const firstRule = fixture.config.hookRules[0];
  fixture.config.hookRules.push({ ...firstRule, id: "escalation", actions: [{ type: "note", text: "escalation" }] });
  await fixture.begin();
  await fixture.tick(reminderDueMs);
  assert.deepEqual(fixture.notes, ["slowTurn"]);

  fixture.runnerSettings.mock.mockImplementationOnce(async () => {
    throw new Error("settings temporarily unavailable");
  });
  await fixture.tick(1);
  assert.deepEqual(fixture.notes, ["slowTurn"]);
  await fixture.tick(reminderRetryMs);
  assert.deepEqual(fixture.notes, ["slowTurn", "escalation"]);
  assert.deepEqual(await fixture.files(), []);
});

test("a reminder with an uncertain submission never repeats the action", async t => {
  const fixture = await newReminderWithUnreadableMarker(t, "slowRequest");
  await writeAtomic(fixture.opened, fixture.marker);
  const append = fixture.handle.timeline.append;
  fixture.handle.timeline.append = async row => {
    await append(row);
    if (row.kind === "hook-note") throw new Error("acknowledgement lost");
  };
  await fixture.begin();
  await fixture.tick(reminderDueMs);
  await fixture.tick(reminderRetryMs);
  assert.deepEqual(fixture.notes, ["slowRequest"]);
  assert.deepEqual(await fixture.files(), []);
});

test("persisted retry rechecks the open ID after another settings interruption", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowRequest");
  await writeAtomic(f.opened, f.marker);
  await f.begin();
  await writeFile(f.opened, "{");
  await f.reload();
  await writeAtomic(f.opened, f.marker);
  f.failSettingsOnce();
  await f.tick(30_000);
  assert.equal(f.timers.size, 1);
  await writeAtomic(f.opened, { ...f.marker, id: "superseded" });
  await f.tick(30_000);
  await f.tick(1);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(await f.files(), []);
  assert.deepEqual(f.notes, []);
});

for (const event of ["closed", "archived"] as const) {
  test(`${event} isolates damaged reminders and cleans only verified files of the closing generation`, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-close-files-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const config = settingsSchema.parse({ hookRules: [{
      id: event, enabled: true, event, providers: ["*"], actions: [{ type: "note", text: event }],
    }] });
    const f = makeRuntime(t, dir, config);
    await (f.runtime as unknown as ReminderTestRuntime).changes;
    await f.runtime.opened(baseAgent.id);
    const openId = JSON.parse(await readFile(join(f.eventsDir, "opens", hash(baseAgent.id) + ".json"), "utf8")).id;
    const own = generationReminderPath(f.eventsDir, openId);
    const next = generationReminderPath(f.eventsDir, "next");
    const root = join(f.eventsDir, "reminders");
    const other = join(root, hash(JSON.stringify(["other", "slowRequest", generationRequest.id])) + ".json");
    const r = { agent: { id: baseAgent.id }, event: "slowRequest", id: generationRequest.id, start: Date.now(), facts: {} };
    await writeAtomic(own, { ...r, openId });
    await writeAtomic(next, { ...r, openId: "next" });
    await writeAtomic(other, { ...r, agent: { id: "other" } });
    await writeFile(join(root, "broken.json"), "{");
    await writeAtomic(join(root, "invalid.json"), { agent: r.agent });
    await writeAtomic(join(root, "wrong-path.json"), { ...r, openId });
    const errors = t.mock.method(console, "error", () => {});
    await f.runtime.closed(baseAgent, event === "archived" ? "2026-12-14" : undefined);
    assert.deepEqual(f.notes, [event]);
    await assert.rejects(access(own), { code: "ENOENT" });
    for (const file of [other, next, ...["broken", "invalid", "wrong-path"].map(n => join(root, n + ".json"))]) await access(file);
    assert.ok(errors.mock.calls.length >= 3);
  });
}

for (const failure of ["rejected", "timeout", "threw"] as const) {
  test(`timeline ${failure} cannot swallow direct turn events or leave duplicate subscriptions`, { timeout: 5000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), "paseo-turn-watch-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const config = settingsSchema.parse({ hookRules: ["started", "slowTurn", "canceled", "toolFailed"].map(event => ({
      id: event, enabled: true, event, providers: ["*"], actions: [{ type: "note", text: event }],
      ...(event === "slowTurn" && { tests: [[{ field: "wait.minutes", op: "gte", value: 0.1 }]] }),
    })) });
    const f = makeRuntime(t, dir, config);
    const state = f.runtime as unknown as ReminderTestRuntime;
    await state.changes;
    let live = 0, timelines = 0, healthy = false;
    const blocked = gate();
    f.handle.subscribe = () => { live++; return () => { live--; }; };
    f.handle.timeline.subscribe = () => {
      if (!healthy && failure === "threw") throw new Error("subscribe failed");
      timelines++;
      const ready = healthy ? Promise.resolve() : failure === "timeout" ? blocked.waiting : Promise.reject(new Error("not ready"));
      return Object.assign(() => { timelines--; }, { ready });
    };
    const turn = { agent: baseAgent, turnId: "watched" };
    f.snapshot.activeTurn = { turnId: turn.turnId, startedAt: null };
    await f.runtime.started(turn); // A blocked ready must not require advancing the clock.
    assert.deepEqual(f.notes, ["started"]);
    t.mock.timers.tick(6000);
    await Promise.all(state.tasks.values());
    assert.deepEqual(f.notes, ["started", "slowTurn"]);
    await f.runtime.ended({ ...turn, outcome: { kind: "canceled", reason: "test" } });
    assert.deepEqual(f.notes, ["started", "slowTurn", "canceled"]);
    assert.equal(state.timers.size, 0);
    t.mock.timers.tick(15_000);
    await new Promise<void>(resolve => setImmediate(resolve)); // Flush the bounded ready rejection.
    assert.deepEqual([live, timelines], [0, 0]);
    healthy = true;
    await f.runtime.started(turn);
    await f.runtime.ended({ ...turn, outcome: { kind: "canceled", reason: "test" } });
    assert.deepEqual([live, timelines], [1, 1]);
    assert.deepEqual(f.notes, ["started", "slowTurn", "canceled"]);
    await f.runtime.closed(baseAgent);
    blocked.release();
    assert.deepEqual([live, timelines], [0, 0]);
  });
}

test("global settings read retries a cold restore without another host notification", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-global-retry-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const events = join(dir, "events");
  await writeAtomic(join(events, "opens", hash(baseAgent.id) + ".json"), { agentId: baseAgent.id, id: "same" });
  const path = generationReminderPath(events, "same");
  await writeAtomic(path, { agent: { id: baseAgent.id }, event: "slowRequest", id: generationRequest.id,
    start: Date.now() - 3600000, facts: { "request.id": generationRequest.id }, openId: "same" });
  const f = makeRuntime(t, dir, generationReminderRules);
  f.snapshot.pendingPermissions = [generationRequest];
  const state = f.runtime as unknown as ReminderTestRuntime & { settings(): Promise<RecoverySettings> };
  const read = t.mock.method(state, "settings");
  const fail = async () => { throw new Error("unavailable"); };
  read.mock.mockImplementationOnce(fail, 0);
  read.mock.mockImplementationOnce(fail, 1);
  await state.changes;
  assert.equal(read.mock.calls.length, 1);
  t.mock.timers.tick(30_000);
  await state.changes;
  assert.equal(read.mock.calls.length, 2);
  await access(path);
  t.mock.timers.tick(30_000);
  await state.changes;
  t.mock.timers.tick(1);
  await Promise.all(state.tasks.values());
  assert.deepEqual(f.notes, ["slow"]);
  await assert.rejects(access(path), { code: "ENOENT" });
  read.mock.mockImplementationOnce(fail);
  f.runtime.settingsChanged();
  await state.changes;
  await f.runtime.stop();
  const count = read.mock.calls.length;
  t.mock.timers.tick(60_000);
  await state.changes;
  assert.equal(read.mock.calls.length, count);
});

for (const [event, failure] of [["slowRequest", 0], ["slowRequest", 1], ["slowTurn", 1]] as const) {
  test(`${event} settings failure #${failure} before persistence retains its start and never replays automatic permission`, async t => {
    const f = await newReminderWithUnreadableMarker(t, event);
    await f.runtime.opened(baseAgent.id); // Cached generation, not just a cold disk lookup.
    const marker = JSON.parse(await readFile(f.opened, "utf8"));
    f.config.hookRules.push(...settingsSchema.parse({ hookRules: [{
      id: "permission", event: "permission", enabled: true, providers: ["*"], workspaceIds: ["ws-1"],
      actions: [{ type: "permission", decision: "allow" }],
    }] }).hookRules);
    const responses = t.mock.method(f.handle, "respondToPermission");
    const dispatch = t.mock.method(f.runner, "dispatch");
    const settings = f.failSettingsOnce(failure);
    await f.begin();
    assert.equal(f.timers.size, 1);
    assert.deepEqual(await f.files(), []);
    assert.deepEqual(f.notes, []);
    assert.equal(dispatch.mock.calls.filter(c => c.arguments[0] === "permission").length, 0);
    assert.equal(responses.mock.calls.length, 0);
    settings.mock.mockImplementationOnce(async () => { throw new Error("still unavailable"); });
    await f.tick(30_000);
    assert.equal(f.timers.size, 1);
    assert.deepEqual(await f.files(), []);
    await f.tick(30_000);
    const [file] = await f.files();
    const pending = JSON.parse(await readFile(join(f.eventsDir, "reminders", file), "utf8"));
    assert.equal(pending.start, marker.updatedAt);
    assert.equal(pending.openId, marker.id);
    await f.tick(1);
    assert.deepEqual(f.notes, [event]);
    await f.reload();
    await f.tick(60_000);
    assert.equal(dispatch.mock.calls.filter(c => c.arguments[0] === "permission").length, 0);
    assert.equal(responses.mock.calls.length, 0);
    assert.deepEqual(f.notes, [event]);
    assert.equal(f.timers.size, 0);
  });
}

for (const change of ["resolved", "ended", "reopen", "changed", "stop"] as const) {
  test(`settings failure before persistence cannot outlive ${change}`, async t => {
    const turn = change === "ended";
    const f = await newReminderWithUnreadableMarker(t, turn ? "slowTurn" : "slowRequest");
    await writeAtomic(f.opened, f.marker);
    f.failSettingsOnce(turn ? 1 : 0);
    await f.begin();
    assert.equal(f.timers.size, 1);
    switch (change) {
      case "resolved": await f.runtime.resolved({ agent: baseAgent, requestId: generationRequest.id, resolution: { behavior: "deny" } }); break;
      case "ended": await f.runtime.ended({ agent: baseAgent, turnId: f.turnId, outcome: { kind: "completed" } }); break;
      case "reopen": await f.runtime.closed(baseAgent); await f.runtime.opened(baseAgent.id); break;
      case "changed": await writeAtomic(f.opened, { ...f.marker, id: "another" }); break;
      case "stop": await f.runtime.stop(); break;
    }
    await f.reload();
    await f.tick(60_000);
    await f.tick(1);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(f.notes, []);
    assert.deepEqual(await f.files(), []);
  });
}

for (const event of ["slowTurn", "slowRequest"] as const) {
  test(`${event} compound wait conditions use exact millisecond boundaries and honor per-rule escalation`, async t => {
    const f = await newReminderWithUnreadableMarker(t, event);
    await writeAtomic(f.opened, f.marker);
    const wait = (op: string, value: number | string) => ({ field: "wait.minutes", op, value });
    const gte = wait("gte", "5"); // Legacy strings still work.
    const rule = (id: string, ...groups: object[][]) => ({
      id, event, enabled: true, providers: ["*"], tests: groups, actions: [{ type: "note", text: id }],
    });
    f.config.hookRules = settingsSchema.parse({ hookRules: [
      rule("early", [gte]),
      rule("after", [gte, wait("gt", 10)]),
      rule("either", [gte, wait("gt", 10), wait("lte", 10)], [gte, wait("equal", 11)]),
      rule("also-equal", [gte, wait("equal", 11)]),
      rule("excluded", [wait("gte", 12), wait("not_equal", 12)]),
      rule("impossible", [gte, wait("gt", 13), wait("lt", 13)]),
    ] }).hookRules;
    await f.begin();
    await f.tick(5 * 60000);
    assert.deepEqual(f.notes, ["early"]);
    await f.reload();
    await f.tick(5 * 60000);
    assert.deepEqual(f.notes, ["early"], "strictly greater than 10 excludes exactly 10");
    await f.tick(1);
    assert.deepEqual(f.notes, ["early", "after"]);
    await f.tick(59999);
    await f.tick(1); // An exact-equality sibling gets a fresh pending check.
    assert.deepEqual(f.notes, ["early", "after", "either", "also-equal"]);
    await f.tick(59999);
    assert.equal(f.notes.length, 4);
    await f.tick(1);
    assert.deepEqual(f.notes, ["early", "after", "either", "also-equal", "excluded"]);
    await f.tick(60000);
    await f.tick(1);
    assert.equal(f.timers.size, 0);
    assert.deepEqual(await f.files(), []);
  });
}

test("compound wait rechecks pending state between two simultaneous deliveries", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowRequest");
  await writeAtomic(f.opened, f.marker);
  const first = f.config.hookRules[0];
  f.config.hookRules.push({ ...first, id: "second" });
  const append = f.handle.timeline.append;
  f.handle.timeline.append = async row => {
    await append(row);
    if (row.kind === "hook-note") f.snapshot.pendingPermissions = [];
  };
  await f.begin();
  await f.tick(15_000);
  await f.tick(1);
  assert.deepEqual(f.notes, ["slowRequest"]);
  assert.equal(f.timers.size, 0);
});

test("settings failure before persistence does not write a disabled request on resolution", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowRequest");
  await writeAtomic(f.opened, f.marker);
  f.failSettingsOnce();
  await f.begin();
  f.config.enabled = false;
  await f.runtime.resolved({ agent: baseAgent, requestId: generationRequest.id, resolution: { behavior: "deny" } });
  assert.equal(f.timers.size, 0);
  const path = join(f.eventsDir, "requests", hash(JSON.stringify([baseAgent.id, generationRequest.id])) + ".json");
  await assert.rejects(access(path), { code: "ENOENT" });
});

test("closing still dispatches when the reminder directory cannot be scanned", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-close-dir-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = makeRuntime(t, dir, settingsSchema.parse({ hookRules: [{
    id: "closing", enabled: true, event: "closed", providers: ["*"], actions: [{ type: "note", text: "closed" }],
  }] }));
  await (f.runtime as unknown as ReminderTestRuntime).changes;
  await writeAtomic(join(f.eventsDir, "reminders"), {});
  await f.runtime.closed(baseAgent);
  assert.deepEqual(f.notes, ["closed"]);
});

test("stop releases a pending timeline once and ignores late readiness", async t => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-stop-watch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const f = makeRuntime(t, dir, settingsSchema.parse({ hookRules: [{
    id: "watch", enabled: true, event: "toolFailed", providers: ["*"], actions: [{ type: "note", text: "observed" }],
  }] }));
  const state = f.runtime as unknown as ReminderTestRuntime;
  await state.changes;
  const pending = gate();
  let closed = 0;
  f.handle.timeline.subscribe = () => Object.assign(() => { closed++; }, { ready: pending.waiting });
  const refresh = t.mock.method(f.handle, "refresh");
  await f.runtime.started({ agent: baseAgent, turnId: "observed" });
  await f.runtime.stop();
  pending.release();
  t.mock.timers.tick(30_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(closed, 1);
  assert.equal(refresh.mock.calls.length, 0);
  assert.equal(state.tasks.size, 0);
});

test("settings recovery before persistence wakes a verified reminder with no automatic permission replay", async t => {
  const f = await newReminderWithUnreadableMarker(t, "slowRequest");
  await writeAtomic(f.opened, f.marker);
  const dispatch = t.mock.method(f.runner, "dispatch");
  f.failSettingsOnce();
  await f.begin();
  await f.tick(16_000);
  await f.reload();
  await f.tick(1);
  assert.deepEqual(f.notes, ["slowRequest"]);
  assert.equal(dispatch.mock.calls.filter(c => c.arguments[0] === "permission").length, 0);
  await f.tick(30_000);
  assert.equal(f.timers.size, 0);
});
