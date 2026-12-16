import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { settingsSchema } from "../shared/contracts";
import { Controller } from "../server/controller";
import { EventRuntime } from "../server/event-runtime";
import { HookRunner } from "../server/hook-runner";
import { hash, Store } from "../server/store";
import type { PaseoAgent, PaseoApi } from "../server/sdk-types";
import type { Live, Page } from "../server/types";

const timeout = AbortSignal as typeof AbortSignal & { timeout(ms: number): AbortSignal };
async function until(predicate: () => boolean) {
  const signal = timeout.timeout(2000);
  while (!predicate()) await delay(5, undefined, { signal });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const agentId = "event-observer-agent";
async function setup(t: TestContext, kind: "toolFailed" | "contextHigh", opts: {
  list?: (options?: Parameters<PaseoApi["agents"]["list"]>[0]) => ReturnType<PaseoApi["agents"]["list"]>;
  page?: (cursor?: { seq: number }) => Promise<Page>;
  refresh?: () => Promise<{ agent: PaseoAgent }>;
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), "paseo-observer-event-"));
  const eventsDir = join(dir, "events");
  const config = settingsSchema.parse({ enabled: true, rules: [], maxConcurrentCompactions: 1, hookRules: [{
    id: "watch", event: kind, enabled: true, providers: ["*"],
    ...(kind === "contextHigh" ? {
      tests: [[{ field: "context.percent", op: "gte", value: 80 }]], actions: [{ type: "command", command: "compact" }],
    } : { actions: [{ type: "note", text: "tool failed" }] }),
  }] });
  const settings = async () => config;
  const store = new Store(dir);
  const runner = new HookRunner(store, settings, () => false);
  const controller = new Controller(store, settings);
  const runtime = new EventRuntime(eventsDir, runner, controller, settings);
  const snapshot = {
    id: agentId, workspaceId: "ws", provider: "codex", cwd: "/tmp", title: "test", status: "idle", archivedAt: null,
    activeTurn: null, pendingPermissions: [], metadata: {}, lastUsage: { contextWindowUsedTokens: 90, contextWindowMaxTokens: 100 },
  } as unknown as PaseoAgent;
  const notes: string[] = [];
  let onTimeline: ((event: Live) => void) | undefined;
  let onUpdate: ((update: { kind: string; agent: PaseoAgent }) => void) | undefined;
  const api = { agents: {
    ref: () => ({
      refresh: opts.refresh ?? (async () => ({ agent: snapshot })),
      subscribe(listener: NonNullable<typeof onUpdate>) { onUpdate = listener; return () => { onUpdate = undefined; }; },
      timeline: {
        append: async (row: { kind: string; data: { text?: string } }) => {
          if (row.kind === "hook-note" && row.data.text) notes.push(row.data.text);
        },
        subscribe(listener: NonNullable<typeof onTimeline>) {
          onTimeline = listener;
          return Object.assign(() => { onTimeline = undefined; }, { ready: Promise.resolve() });
        },
        refetch: (input: { cursor?: { seq: number } }) => opts.page?.(input.cursor),
      },
    }),
    list: opts.list ?? (async () => ({ entries: [{ agent: snapshot }], pageInfo: { nextCursor: null } })),
  }} as unknown as PaseoApi;
  t.after(async () => {
    await Promise.allSettled([runtime.stop(), runner.stop(), controller.dispose()]);
    await rm(dir, { force: true, recursive: true });
  });
  return {
    runtime, runner, controller, api, snapshot, notes, crossing: join(eventsDir, "usage", hash(agentId) + ".json"),
    get listening() { return !!onTimeline; }, emit(event: object) { onTimeline?.(event as Live); },
    update() { onUpdate?.({ kind: "upsert", agent: snapshot }); },
  };
}
const initial = {
  epoch: "epoch", seq: 1, event: { type: "timeline", turnId: "turn", item: { type: "tool_call", status: "succeeded", callId: "initial", name: "test" } },
};
const restored = { event: { type: "subscription_restored" } };

test("stop cancels observer listing even when the SDK ignores its signal", { timeout: 3500 }, async t => {
  const read = deferred<Awaited<ReturnType<PaseoApi["agents"]["list"]>>>();
  let signal: AbortSignal | undefined;
  const s = await setup(t, "toolFailed", { list: options => { signal = options?.signal; return read.promise; } });
  s.runtime.connect(s.api);
  await until(() => !!signal);
  await s.runtime.stop();
  assert.equal(signal?.aborted, true);
  read.resolve({ entries: [{ agent: s.snapshot } as never], pageInfo: { nextCursor: null } } as never);
  await delay(0);
  assert.equal(s.listening, false);
});

test("stop does not await a stalled timeline backfill; late pages cannot dispatch", { timeout: 3500 }, async t => {
  const read = deferred<Page>();
  let reads = 0;
  const s = await setup(t, "toolFailed", { page: () => { reads++; return read.promise; } });
  s.runtime.connect(s.api);
  await until(() => s.listening);
  s.emit(initial); s.emit(restored);
  await until(() => reads === 1);
  await s.runtime.stop();
  read.resolve({ epoch: "epoch", endCursor: { epoch: "epoch", seq: 2 }, entries: [{
    item: { type: "tool_call", turnId: "turn", status: "failed", callId: "second", name: "test" }, turnId: "turn",
  }] } as unknown as Page);
  await delay(0);
  assert.deepEqual(s.notes, []);
});

test("capacity waiter does not journal a crossing while full and retries once from fresh state", { timeout: 3500 }, async t => {
  const s = await setup(t, "contextHigh");
  const release = s.controller.reserveThresholdCompact(1)!;
  let dispatched = 0;
  s.controller.compact = async (_session, _delivery, _signal, eligible, _timer, reservation) => {
    assert.equal(typeof reservation, "function");
    assert.equal(await eligible(), true);
    dispatched++;
  };
  let waiting = false;
  const subscribe = s.controller.onCompactCapacityReleased.bind(s.controller);
  s.controller.onCompactCapacityReleased = listener => { waiting = true; return subscribe(listener); };
  s.runtime.connect(s.api);
  await until(() => waiting);
  await assert.rejects(access(s.crossing), { code: "ENOENT" });
  assert.equal(dispatched, 0);
  release();
  await until(() => dispatched === 1);
  await access(s.crossing);
  await until(() => !s.runner.hasAgentWork(agentId));
  s.update(); await delay(10);
  assert.equal(dispatched, 1);
});

test("cancel detaches a capacity waiter and keeps the full-slot crossing unspent", { timeout: 3500 }, async t => {
  const s = await setup(t, "contextHigh");
  const release = s.controller.reserveThresholdCompact(1)!;
  let listeners = 0, dispatched = 0;
  const subscribe = s.controller.onCompactCapacityReleased.bind(s.controller);
  s.controller.onCompactCapacityReleased = callback => {
    listeners++;
    const detach = subscribe(callback);
    return () => { listeners--; detach(); };
  };
  s.controller.compact = async () => { dispatched++; };
  s.runtime.connect(s.api);
  await until(() => listeners === 1);
  s.runner.cancelAgent(agentId);
  assert.equal(listeners, 0);
  release();
  await delay(0);
  assert.equal(dispatched, 0);
  await assert.rejects(access(s.crossing), { code: "ENOENT" });
});

test("a capacity waiter uses a new usage snapshot rather than replaying the old crossing", { timeout: 3500 }, async t => {
  const s = await setup(t, "contextHigh");
  const release = s.controller.reserveThresholdCompact(1)!;
  let waiting = false;
  const subscribe = s.controller.onCompactCapacityReleased.bind(s.controller);
  s.controller.onCompactCapacityReleased = callback => { waiting = true; return subscribe(callback); };
  s.controller.compact = async () => { assert.fail("below-threshold snapshot submitted compact"); };
  s.runtime.connect(s.api);
  await until(() => waiting);
  s.snapshot.lastUsage!.contextWindowUsedTokens = 40;
  release();
  await until(() => !s.runner.hasAgentWork(agentId));
  await assert.rejects(access(s.crossing), { code: "ENOENT" });
});

test("stop releases an observer whose initial agent snapshot is stalled", { timeout: 3500 }, async t => {
  let reads = 0;
  const read = deferred<{ agent: PaseoAgent }>();
  const s = await setup(t, "toolFailed", { refresh: () => { reads++; return read.promise; } });
  s.runtime.connect(s.api);
  await until(() => s.listening && reads > 0);
  await s.runtime.stop();
  read.resolve({ agent: s.snapshot });
  await delay(0);
  assert.equal(s.listening, false);
  assert.deepEqual(s.notes, []);
});

test("timeline backfill stops at a repeated cursor instead of driving a hot loop", { timeout: 3500 }, async t => {
  const cursors: number[] = [];
  const s = await setup(t, "toolFailed", { page: async cursor => {
    if (cursor) cursors.push(cursor.seq);
    return { epoch: "epoch", hasNewer: true, endCursor: { epoch: "epoch", seq: 2 }, entries: [] } as unknown as Page;
  } });
  s.runtime.connect(s.api);
  await until(() => s.listening);
  s.emit(initial); s.emit(restored);
  await until(() => cursors.length >= 2 && !s.runner.hasAgentWork(agentId));
  assert.deepEqual(cursors, [1, 2]);
});
