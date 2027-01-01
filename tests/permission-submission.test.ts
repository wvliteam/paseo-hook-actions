import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PaseoApi, PaseoAgent, PaseoAgentUpdate } from "@getpaseo/client";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { Controller } from "../server/controller";
import { EventRuntime } from "../server/event-runtime";
import { HookRunner } from "../server/hook-runner";
import { Store } from "../server/store";
import { settingsSchema } from "../shared/contracts";
import type { HookAction, HookRule } from "../shared/hook-actions";

const agent: PluginHookAgent = { id: "permission-agent", workspaceId: "workspace", provider: "codex", title: "task", cwd: "/tmp", background: false, metadata: {}, parentAgentId: null };
const rule = (event: HookRule["event"], action: HookAction): HookRule => ({ id: "rule", event, enabled: true, providers: ["*"], workspaceIds: ["workspace"], actions: [action],
  ...(event === "contextHigh" && { tests: [[{ field: "context.percent", op: "gte", value: "80" }]] }) });

async function fixture(t: TestContext, input: object) {
  const dir = await mkdtemp(join(tmpdir(), "paseo-permission-submission-"));
  const config = settingsSchema.parse({ rules: [], ...input });
  let nextSettingsRead: (() => void) | undefined;
  const settings = async () => {
    const captured = structuredClone(config);
    const callback = nextSettingsRead;
    nextSettingsRead = undefined;
    callback?.();
    return captured;
  };
  const store = new Store(dir);
  const controller = new Controller(store, settings, 1);
  const runner = new HookRunner(store, settings, id => controller.busy(id));
  const runtime = new EventRuntime(join(dir, "events"), runner, controller, settings);
  const request: AgentPermissionRequest = { id: "request", kind: "tool", provider: "codex", name: "shell", actions: [{ id: "once", behavior: "allow", label: "Allow once" }] };
  const snapshot = { ...agent, pendingPermissions: [request], status: "idle", activeTurn: null, archivedAt: null, lastUsage: { contextWindowUsedTokens: 90, contextWindowMaxTokens: 100 } } as unknown as PaseoAgent;
  const responses: unknown[] = [];
  let update: ((event: PaseoAgentUpdate) => void) | undefined;
  const handle = { refresh: async () => ({ agent: snapshot }), respondToPermission: async (response: unknown) => { responses.push(response); },
    subscribe: (fn: typeof update) => { update = fn; return () => { update = undefined; }; },
    timeline: { subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
      refetch: async () => ({ entries: [], epoch: "e", window: { maxSeq: 0 } }) } };
  runtime.connect({ agents: { ref: () => handle, list: async () => ({ entries: [], pageInfo: { nextCursor: null } }) } } as unknown as PaseoApi);
  t.after(async () => { await Promise.all([runtime.stop(), runner.stop(), controller.dispose()]); await rm(dir, { recursive: true, force: true }); });
  return { config, runner, runtime, request, snapshot, responses, controller,
    onNextSettingsRead: (callback: () => void) => { nextSettingsRead = callback; },
    sample: () => update?.({ kind: "upsert", agent: snapshot } as PaseoAgentUpdate) };
}

async function waitForPermissionRecord(runner: HookRunner, ready: (record: Awaited<ReturnType<HookRunner["history"]>>[number]) => boolean) {
  for (let count = 0; count < 100; count++) {
    const [record] = await runner.history(agent.id);
    if (record && ready(record)) return record;
    await delay(10);
  }
  assert.fail("permission action timed out");
}

for (const change of ["disable and re-enable", "unrelated rule"] as const) {
  test("permission guard handles a settings notification during the final settings read: " + change, async t => {
    const f = await fixture(t, { hookRules: [rule("permission", { type: "permission", decision: "allow" })] });
    const dispatch = f.runner.dispatch.bind(f.runner);
    f.runner.dispatch = (event, target, identity, facts, perform) => dispatch(event, target, identity, facts,
      (action, delivery, config, signal, beforePermission, startSubmissionTimer) => perform(action, delivery, config, signal, async attempt => {
        await beforePermission(attempt);
        f.onNextSettingsRead(() => {
          if (change === "disable and re-enable") {
            f.config.hookRules[0].enabled = false;
            f.runtime.settingsChanged(f.config);
            f.config.hookRules[0].enabled = true;
          } else {
            f.config.hookRules.push({ ...rule("started", { type: "note", text: "unrelated" }), id: "other" });
          }
          f.runtime.settingsChanged(f.config);
        });
      }, startSubmissionTimer));
    const decision = await f.runtime.permission({ agent, request: f.request });
    const [record] = await f.runner.history(agent.id);
    assert.deepEqual(decision, change === "unrelated rule" ? { type: "allow" } : undefined);
    assert.equal(f.responses.length, 0);
    assert.equal(record.permission?.submission, change === "unrelated rule" ? "unknown" : "not_sent");
    assert.equal(record.steps[0].durationMs, undefined);
  });
}

test("a final resolution arriving during permission checks stops the automatic response", async t => {
  const f = await fixture(t, { hookRules: [rule("permission", { type: "permission", decision: "allow" })] });
  const dispatch = f.runner.dispatch.bind(f.runner);
  let resolution: Promise<void> | undefined;
  f.runner.dispatch = (event, target, identity, facts, perform) => dispatch(event, target, identity, facts,
    (action, delivery, config, signal, beforePermission, startSubmissionTimer) => perform(action, delivery, config, signal, async attempt => {
      await beforePermission(attempt);
      f.onNextSettingsRead(() => {
        resolution = f.runtime.resolved({ agent, requestId: identity, resolution: { behavior: "deny" } });
      });
    }, startSubmissionTimer));
  assert.equal(await f.runtime.permission({ agent, request: f.request }), undefined);
  await resolution;
  assert.deepEqual(f.responses, []);
  const [record] = await f.runner.history(agent.id);
  assert.equal(record.permission?.submission, "not_sent");
  assert.equal(record.permission?.final?.behavior, "deny");
  assert.equal(record.steps[0].durationMs, undefined);
  assert.equal(record.steps[0].failed, undefined);
});

test("a direct deny resolves from the hook payload without a pending request or response RPC", async t => {
  const f = await fixture(t, {
    hookRules: [rule("permission", { type: "permission", decision: "deny", reason: "Project policy" })],
  });
  f.snapshot.pendingPermissions = [];
  const event = { agent, request: f.request };
  assert.deepEqual(await f.runtime.permission(event), { type: "deny", message: "Project policy" });
  assert.deepEqual(f.responses, []);
  const [record] = await f.runner.history(agent.id);
  assert.equal(record.state, "confirmed");
  assert.equal(record.reason, "已生成权限决定");
  assert.deepEqual(record.permission, {
    decision: "deny", requestId: f.request.id, attempted: { behavior: "deny" }, submission: "unknown",
  });
  assert.equal(record.steps[0].completion, "decision_generated");
  assert.equal(record.steps[0].submission, undefined);
});

test("option passthrough releases the hook before the daemon publishes a request", async t => {
  const f = await fixture(t, {
    hookRules: [rule("permission", { type: "permission", decision: "option", option: "once" })],
  });
  f.snapshot.pendingPermissions = [];
  assert.equal(await f.runtime.permission({ agent, request: f.request }), undefined);
  assert.deepEqual(f.responses, []);
  f.snapshot.pendingPermissions = [f.request];
  await waitForPermissionRecord(f.runner, record => record.permission?.submission === "accepted");
  assert.deepEqual(f.responses, [{ requestId: f.request.id, response: { behavior: "allow", selectedActionId: "once" } }]);
});

test("an aborted blocking hook returns no decision", async t => {
  const f = await fixture(t, { hookRules: [rule("permission", { type: "permission", decision: "allow" })] });
  const abort = new AbortController();
  const dispatch = f.runner.dispatch.bind(f.runner);
  f.runner.dispatch = (event, target, identity, facts, perform) => dispatch(event, target, identity, facts,
    (action, delivery, config, signal, beforePermission, startSubmissionTimer) => perform(action, delivery, config, signal, async attempt => {
      await beforePermission(attempt);
      abort.abort();
    }, startSubmissionTimer));
  assert.equal(await f.runtime.permission({ agent, request: f.request }, abort.signal), undefined);
  assert.deepEqual(f.responses, []);
  const [record] = await f.runner.history(agent.id);
  assert.equal(record.permission?.submission, "not_sent");
});

test("compact alias waits for an idle workflow before consuming a context crossing", async t => {
  const f = await fixture(t, { hookRules: [rule("contextHigh", { type: "compact" })] });
  let busy = true;
  let calls = 0;
  f.controller.busy = () => busy;
  f.controller.compact = async () => { calls++; };
  f.snapshot.pendingPermissions = [];
  await f.runtime.watch(agent);
  f.sample();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 0);
  busy = false;
  f.sample();
  for (let i = 0; i < 100 && calls === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls, 1, "the busy sample must leave the crossing available for the idle sample");
});

for (const change of ["rule", "global", "request", "workspace", "option"] as const) {
  test("permission submission rechecks " + change + " after persisting intent", async t => {
    const f = await fixture(t, { hookRules: [rule("permission", { type: "permission", decision: "option", option: "once" })] });
    const dispatch = f.runner.dispatch.bind(f.runner);
    f.runner.dispatch = (event, target, identity, facts, perform) => dispatch(event, target, identity, facts,
      (action, delivery, config, signal, beforePermission, startSubmissionTimer) => perform(action, delivery, config, signal, async attempt => {
        await beforePermission(attempt);
        if (change === "rule") f.config.hookRules[0].enabled = false;
        if (change === "global") f.config.enabled = false;
        if (change === "request") f.snapshot.pendingPermissions = [];
        if (change === "workspace") f.snapshot.workspaceId = "other";
        if (change === "option") f.snapshot.pendingPermissions = [{ ...f.request, actions: [] }];
      }, startSubmissionTimer));
    assert.equal(await f.runtime.permission({ agent, request: f.request }), undefined);
    const record = await waitForPermissionRecord(f.runner, entry => entry.state !== "pending");
    assert.equal(f.responses.length, 0, "changed request or configuration must not submit approval");
    assert.equal(record.state, "skipped");
    assert.equal(record.permission?.submission, "not_sent");
    assert.equal(record.steps[0].durationMs, undefined);
    assert.equal(record.steps[0].failed, undefined);
  });
}

for (const shared of [false, true]) {
  test("contextHigh routes compact alias from " + (shared ? "shared" : "inline") + " actions", async t => {
    const action = { type: "compact" } as const;
    const base = rule("contextHigh", action);
    const f = await fixture(t, { hookRules: [shared ? { ...base, actions: [], actionListId: "shared" } : base],
      actionLists: shared ? [{ id: "shared", name: "shared", revision: 1, actions: [action] }] : [] });
    let calls = 0;
    f.controller.compact = async (_session, _delivery, _signal, stillMatches) => {
      assert.ok(await stillMatches());
      calls++;
    };
    const dispatch = f.runtime as unknown as { dispatch(event: "contextHigh", target: PluginHookAgent, identity: string, facts: Record<string, number>): Promise<void> };
    await dispatch.dispatch("contextHigh", agent, "crossing", { "context.percent": 90 });
    assert.equal(calls, 1);
    assert.equal((await f.runner.history(agent.id))[0].state, "confirmed");
  });
}
