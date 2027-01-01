import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PaseoApi, PaseoAgent } from "@getpaseo/client";
import type { PluginHookAgent } from "@getpaseo/plugin/server";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { EventRuntime } from "../server/event-runtime";
import { Store } from "../server/store";
import { Controller } from "../server/controller";
import { settingsSchema } from "../shared/contracts";
import { projectFields, readField, requestFieldKeys, testPredicate, type Predicate } from "../shared/event-catalog";
import { PERMISSION_FIELDS_VERSION } from "../shared/event-projection";

const agent: PluginHookAgent = { id: "a", workspaceId: "w", provider: "codex", title: "task", cwd: "/", background: false, metadata: {}, parentAgentId: null };
const options = [{ id: "once", label: "Allow once", behavior: "allow" as const }];
const request = (patch: object = {}) => ({ id: "req", kind: "tool", name: "shell", provider: "codex", actions: options, ...patch }) as AgentPermissionRequest;
const commandEquals: Predicate[][] = [[{ field: "request.command", op: "equal", value: "git status" }]];
async function dispatch(t: TestContext, input: AgentPermissionRequest, tests: Predicate[][] = commandEquals, onRefresh?: () => AgentPermissionRequest, inspect?: (dir: string) => Promise<void>, transformRefresh?: (result: { agent: PaseoAgent }) => unknown) {
  const needsPendingOption = Boolean(onRefresh || transformRefresh);
  const action = needsPendingOption ? { type: "permission", decision: "option", option: "once" } : { type: "permission", decision: "allow" };
  const settings = settingsSchema.parse({ rules: [], hookRules: [{ id: "approval", event: "permission", enabled: true, providers: ["*"], tests, actions: [action] }] });
  const dir = await mkdtemp(join(tmpdir(), "permission-projection-"));
  const controller = new Controller(new Store(dir), async () => settings);
  const runtime = new EventRuntime(join(dir, "events"), controller.hooks, controller, async () => settings);
  const responses: unknown[] = [];
  let refreshed = false;
  const handle = {
    refresh: async () => {
      refreshed = true;
      const result = { agent: { ...agent, pendingPermissions: [onRefresh?.() ?? input], status: "idle", archivedAt: null, activeTurn: null } as unknown as PaseoAgent };
      return transformRefresh ? transformRefresh(result) : result;
    },
    respondToPermission: async (value: unknown) => { responses.push(value); },
    timeline: { subscribe: () => Object.assign(() => { }, { ready: Promise.resolve() }), refetch: async () => ({ entries: [], epoch: "e", window: { maxSeq: 0 } }) }
  };
  runtime.connect({ agents: { ref: () => handle, list: async () => ({ entries: [], pageInfo: {} }) } } as unknown as PaseoApi);
  t.after(async () => { await runtime.stop(); await controller.dispose(); await rm(dir, { recursive: true, force: true }); });
  const decision = await runtime.permission({ agent, request: input });
  if (needsPendingOption) {
    assert.equal(decision, undefined);
    const deadline = Date.now() + 3000;
    while (true) {
      const [record] = await controller.hooks.history(agent.id);
      if (record && (record.state !== "pending" || record.permission?.submission === "accepted")) break;
      if (Date.now() >= deadline) assert.fail("Timed out waiting for the provider option result");
      await delay(10);
    }
    assert.ok(refreshed, "The provider option must reach pending request validation");
  } else if (decision) {
    responses.push(decision);
  }
  await inspect?.(dir);
  return responses;
}
test("first refresh must match the initial full request including unprojected input", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" }, input: { action: "safe" } });
  const changed = request({ detail: initial.detail, input: { action: "dangerous" } });
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => changed), []);
});
for (const key of ["pendingPermissions", "id", "provider", "workspaceId", "background", "status", "archivedAt", "metadata"]) {
  test("refresh Agent accessor is rejected without executing: " + key, async t => {
    let reads = 0;
    const initial = request({ detail: { type: "shell", command: "git status" } });
    assert.deepEqual(await dispatch(t, initial, commandEquals, undefined, undefined, result => {
      const value = Object.getOwnPropertyDescriptor(result.agent, key)?.value;
      Object.defineProperty(result.agent, key, { enumerable: true, get() { reads++; return value; } });
      return result;
    }), []);
    assert.equal(reads, 0);
  });
}
test("refresh envelope agent accessor is rejected without executing", async t => {
  let reads = 0;
  const initial = request({ detail: { type: "shell", command: "git status" } });
  assert.deepEqual(await dispatch(t, initial, commandEquals, undefined, undefined, result => {
    const value = result.agent;
    Object.defineProperty(result, "agent", { enumerable: true, get() { reads++; return value; } });
    return result;
  }), []);
  assert.equal(reads, 0);
});
for (const key of ["id", "kind", "actions"] as const) {
  test("initial permission accessors have no reads or persistence: " + key, async t => {
    const initial = request({ detail: { type: "shell", command: "git status" } });
    const value = initial[key];
    let reads = 0;
    Object.defineProperty(initial, key, { enumerable: true, get() { reads++; return value; } });
    assert.deepEqual(await dispatch(t, initial, commandEquals, undefined, async dir => {
      assert.deepEqual(await readdir(join(dir, "events", "requests")).catch(() => []), []);
    }), []);
    assert.equal(reads, 0);
  });
}
for (const position of ["root", "detail", "input", "actions", "option"] as const) {
  for (const stage of ["initial", "first refresh", "final refresh"] as const) {
    test(`permission rejects ${position} Proxy at ${stage} without traps`, async t => {
      const initial = request({ detail: { type: "shell", command: "git status" }, input: { extra: "first" } });
      let traps = 0;
      const wrap = <T extends object>(value: T): T => new Proxy(value, {
        get(target, key, receiver) { traps++; return Reflect.get(target, key, receiver); },
        getPrototypeOf(target) { traps++; return Reflect.getPrototypeOf(target); },
        ownKeys(target) { traps++; return Reflect.ownKeys(target); },
        getOwnPropertyDescriptor(target, key) { traps++; return Reflect.getOwnPropertyDescriptor(target, key); },
      });
      const bad = position === "root" ? wrap(initial) : request({
        detail: position === "detail" ? wrap(initial.detail!) : initial.detail,
        input: position === "input" ? wrap(initial.input!) : initial.input,
        actions: position === "actions" ? wrap(initial.actions!) : position === "option" ? [wrap(initial.actions![0])] : initial.actions,
      });
      let refreshes = 0;
      if (stage === "initial") {
        assert.deepEqual(await dispatch(t, bad), []);
      } else {
        assert.deepEqual(await dispatch(t, initial, commandEquals, () => {
          refreshes++;
          return stage === "final refresh" && refreshes === 1 ? initial : bad;
        }), []);
        assert.equal(refreshes, stage === "first refresh" ? 1 : 2);
      }
      assert.equal(traps, 0);
    });
  }
}
test("revoked Proxy requests are rejected without throwing", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" } });
  const { proxy, revoke } = Proxy.revocable(initial, {});
  revoke();
  assert.deepEqual(await dispatch(t, proxy), []);
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => proxy), []);
});
test("permission rejects absent, inherited and invalid ids before persistence", async t => {
  for (const id of [undefined, null, 42, ""]) {
    assert.deepEqual(await dispatch(t, request({ id }), [], undefined, async dir => {
      assert.deepEqual(await readdir(join(dir, "events", "requests")).catch(() => []), []);
    }), []);
  }
  const inherited = Object.assign(Object.create({ id: "req" }), { kind: "tool", detail: { type: "shell", command: "git status" } });
  assert.deepEqual(await dispatch(t, inherited), []);
});
for (const [name, patch] of Object.entries({
  oversized: { detail: { type: "shell", command: "x".repeat(65537) }, input: { command: "git status" } },
  wrongType: { detail: { type: "shell", command: 42 }, input: { command: "git status" } },
  null: { detail: { type: "shell", command: null }, input: { command: "git status" } },
  undefined: { detail: { type: "shell", command: undefined }, input: { command: "git status" } },
  invalidContainer: { detail: null, input: { command: "git status" } },
  invalidAlias: { input: { command: false, cmd: "git status" } },
})) {
  test("invalid canonical permission data cannot fall back or auto-allow: " + name, async t => {
    const input = request(patch);
    const facts = projectFields({ request: input }, requestFieldKeys);
    assert.equal(readField("permission", "request.command", facts).status, "invalid");
    assert.equal(testPredicate({ field: "request.command", op: "not_exists", value: "" }, facts, "permission"), false);
    assert.deepEqual(await dispatch(t, input), []);
  });
}
test("invalid permission data also blocks broad automatic approval rules", async t => {
  assert.deepEqual(await dispatch(t, request({ detail: { type: "shell", command: "x".repeat(65537) } }), []), []);
});
test("genuinely absent canonical fields still allow valid input fallback", async t => {
  const responses = await dispatch(t, request({ detail: { type: "unknown" }, input: { command: "git status" } }));
  assert.deepEqual(responses, [{ type: "allow" }]);
});
test("a valid canonical value cannot be replaced by a conflicting lower-priority value", async t => {
  assert.deepEqual(await dispatch(t, request({ detail: { type: "shell", command: "git diff" }, input: { command: "git status" } })), []);
});
test("an exact-limit canonical command is preserved without truncation", () => {
  const command = "x".repeat(65536);
  const facts = projectFields({ request: request({ detail: { type: "shell", command }, input: { command: "git status" } }) }, requestFieldKeys);
  assert.deepEqual(readField("permission", "request.command", facts), { status: "value", value: command });
});
test("approval revalidation rejects a fresh request whose canonical command becomes invalid", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" } });
  const changed = request({ detail: { type: "shell", command: "x".repeat(65537) }, input: { command: "git status" } });
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => changed), []);
});
test("final approval revalidation never evaluates an accessor on a refreshed request", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" } });
  const detail = { type: "shell" } as Record<string, unknown>;
  let getterReads = 0;
  Object.defineProperty(detail, "command", { enumerable: true, get() { getterReads++; return "git status"; } });
  const changed = request({ detail });
  let refreshes = 0;
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => ++refreshes === 1 ? initial : changed), []);
  assert.equal(refreshes, 2);
  assert.equal(getterReads, 0);
});
for (const key of ["id", "kind", "actions"] as const) {
  test("approval revalidation rejects a refreshed root accessor without evaluating it: " + key, async t => {
    const initial = request({ detail: { type: "shell", command: "git status" } });
    const changed = request({ detail: { type: "shell", command: "git status" } });
    const value = changed[key];
    let getterReads = 0;
    Object.defineProperty(changed, key, { enumerable: true, get() { getterReads++; return value; } });
    assert.deepEqual(await dispatch(t, initial, commandEquals, () => changed), []);
    assert.equal(getterReads, 0);
  });
}
test("approval snapshots reject accessors in unprojected input without invoking them", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" } });
  const input = {};
  let getterReads = 0;
  Object.defineProperty(input, "extra", { enumerable: true, get() { getterReads++; return "unused"; } });
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => request({ detail: initial.detail, input })), []);
  assert.equal(getterReads, 0);
});
test("approval revalidation detects changes outside the projected fields", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" }, input: { arguments: ["first"] } });
  const changed = request({ detail: initial.detail, input: { arguments: ["second"] } });
  let refreshes = 0;
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => ++refreshes === 1 ? initial : changed), []);
  assert.equal(refreshes, 2);
});
test("approval snapshots tolerate equivalent plain requests with reordered properties", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" }, input: { arguments: ["first"] } });
  const reordered = { input: { arguments: ["first"] }, detail: { command: "git status", type: "shell" }, actions: options, provider: "codex", name: "shell", kind: "tool", id: "req" } as AgentPermissionRequest;
  let refreshes = 0;
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => ++refreshes === 1 ? initial : reordered), [{ requestId: "req", response: { behavior: "allow", selectedActionId: "once" } }]);
  assert.equal(refreshes, 2);
});
test("a pending ACP shell option survives JSON omission of undefined output fields", async t => {
  const detail = { type: "shell", command: "git status", cwd: "/workspace" };
  const initial = request({ detail: { ...detail, output: undefined, exitCode: undefined } });
  const pending = request({ detail });
  assert.deepEqual(await dispatch(t, initial, commandEquals, () => pending), [
    { requestId: "req", response: { behavior: "allow", selectedActionId: "once" } },
  ]);
  assert.deepEqual(await dispatch(t, pending, commandEquals, () => initial), []);
});

test("approval snapshots reject structures that cannot be compared safely", async t => {
  const initial = request({ detail: { type: "shell", command: "git status" } });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const value of [cyclic, Array(1), new Date(0), 1n, Number.NaN]) {
    const changed = request({ detail: initial.detail, input: { extra: value } });
    let refreshes = 0;
    assert.deepEqual(await dispatch(t, initial, commandEquals, () => ++refreshes === 1 ? initial : changed), []);
    assert.equal(refreshes, 2);
  }
});
for (const [field, patch] of Object.entries({
  cwd: { detail: { type: "shell", cwd: null }, input: { cwd: "/safe" } },
  path: { detail: { type: "read", filePath: 123 }, input: { path: "/safe" } },
  url: { detail: { type: "fetch", url: "x".repeat(65537) }, input: { url: "https://safe.example" } },
})) {
  test("non-command permission fields retain invalid state: " + field, () => {
    const facts = projectFields({ request: request(patch) }, requestFieldKeys);
    assert.equal(readField("permission", "request." + field, facts).status, "invalid");
    assert.equal(testPredicate({ field: "request." + field, op: "not_exists", value: "" }, facts, "permission"), false);
  });
}
test("invalid URLs and option summaries are not treated as missing", () => {
  for (const patch of [{ input: { url: "not a URL" } }, { actions: "broken" }, { actions: [{ id: 42, label: "Allow", behavior: "allow" }] }]) {
    const facts = projectFields({ request: request(patch) }, requestFieldKeys);
    const field = "input" in patch ? "request.domain" : "request.optionIds";
    assert.equal(readField("permission", field, facts).status, "invalid");
    assert.equal(testPredicate({ field, op: "not_exists", value: "" }, facts, "permission"), false);
  }
});
test("permission accessors are invalid and never evaluated for fallback", () => {
  const detail = { type: "shell" };
  Object.defineProperty(detail, "command", { get() { assert.fail("accessor must not execute"); } });
  const facts = projectFields({ request: request({ detail, input: { command: "git status" } }) }, requestFieldKeys);
  assert.equal(readField("permission", "request.command", facts).status, "invalid");
});
test("invalid permission facts survive JSON persistence and resolved joins", () => {
  const facts = JSON.parse(JSON.stringify({
    ...projectFields({ request: request({ detail: { type: "shell", command: "x".repeat(65537) } }) }, requestFieldKeys),
    "$requestFieldsVersion": PERMISSION_FIELDS_VERSION,
  }));
  for (const event of ["permission", "resolved", "slowRequest"] as const) {
    assert.equal(readField(event, "request.command", facts).status, "invalid");
    assert.equal(testPredicate({ field: "request.command", op: "not_exists", value: "" }, facts, event), false);
  }
});
test("older lossy permission joins are unavailable even when a derived value was stored", () => {
  for (const version of [undefined, 1, 2]) {
    for (const command of [undefined, "git status"]) {
      const facts = { "request.kind": "tool", "request.command": command, "$requestFieldsVersion": version };
      assert.equal(readField("resolved", "request.command", facts).status, "unavailable");
      assert.equal(testPredicate({ field: "request.command", op: "not_exists", value: "" }, facts, "resolved"), false);
    }
  }
});
test("current permission joins distinguish valid values from genuinely absent fields", () => {
  const facts = { "request.kind": "tool", "$requestFieldsVersion": PERMISSION_FIELDS_VERSION };
  assert.deepEqual(readField("resolved", "request.command", { ...facts, "request.command": "git status" }), { status: "value", value: "git status" });
  assert.equal(readField("resolved", "request.command", facts).status, "missing");
  assert.equal(testPredicate({ field: "request.command", op: "not_exists", value: "" }, facts, "resolved"), true);
});
test("option count and encoded summary limits retain invalid state", async t => {
  const option = { id: "allow", label: "Allow", behavior: "allow" };
  for (const actions of [Array.from({ length: 257 }, () => option), [{ ...option, label: "\n".repeat(32767) }], Array(1)]) {
    const input = request({ actions });
    const facts = projectFields({ request: input }, requestFieldKeys);
    assert.equal(readField("permission", "request.optionLabels", facts).status, "invalid");
    assert.equal(testPredicate({ field: "request.optionLabels", op: "not_exists", value: "" }, facts, "permission"), false);
    assert.deepEqual(await dispatch(t, input, []), []);
  }
});
test("option accessors are invalid without evaluation", () => {
  const option = { id: "allow", behavior: "allow" };
  Object.defineProperty(option, "label", { get() { assert.fail("option accessor must not execute"); } });
  const facts = projectFields({ request: request({ actions: [option] }) }, requestFieldKeys);
  assert.equal(readField("permission", "request.optionLabels", facts).status, "invalid");
});
