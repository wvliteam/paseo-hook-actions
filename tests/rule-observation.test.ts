import test from "node:test";
import assert from "node:assert/strict";
import { RuleObservation } from "../server/rule-observation";
import type { TurnEvent } from "../server/types";

function failed(code: string, background = false) {
  return { agent: { id: "a", background, provider: "codex", workspaceId: "ws-a", title: "PRIVATE TITLE" },
    turnId: "PRIVATE TURN ID", outcome: { kind: "failed", error: { code, message: "PRIVATE ERROR" } } } as TurnEvent;
}

test("observation is opt-in, scoped, bounded and removed on stop and expiry", () => {
  let now = 1;
  const store = new RuleObservation(() => now, 10, 1, 2);
  store.turn(failed("session_turn_limit_exceeded"));
  assert.deepEqual(store.update("a", "read").entries, []);
  assert.equal(store.update("a", "start").expiresAt, 11);
  assert.equal(store.update("b", "start").state, "capacity");
  store.record("b", "failed", "started");
  store.turn(failed("session_turn_limit_exceeded"));
  store.record("a", "failed", "selected", { ruleId: "example" });
  store.record("a", "failed", "deduplicated", { ruleId: "example" });
  assert.deepEqual(store.update("a", "read").entries.map(row => row.decision), ["selected", "deduplicated"]);
  now += 5;
  assert.equal(store.update("a", "start").expiresAt, 11, "start does not silently extend the active window");
  assert.equal(store.update("a", "stop").state, "off");
  assert.deepEqual(store.update("a", "read").entries, []);
  store.update("b", "start");
  now += 10;
  assert.equal(store.update("b", "read").state, "off");
  assert.equal(store.update("a", "start").state, "active", "expired slots are reclaimed");
});

test("real samples omit request and error text, raw turn IDs and unrecognized codes", () => {
  const store = new RuleObservation();
  store.update("a", "start");
  store.turn(failed("SECRET_ERROR_CODE"));
  store.turn(failed("session_turn_limit_exceeded"));
  store.turn(failed("session_turn_limit_exceeded", true));
  const result = store.update("a", "read");
  assert.deepEqual(result.entries.map(row => row.sample?.errorCode), [undefined, "session_turn_limit_exceeded", undefined]);
  assert.equal(result.entries[0]?.sample?.hasTurn, true);
  assert.equal(result.entries[2]?.decision, "background");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|SECRET_ERROR_CODE/);
  result.entries.length = 0;
  assert.equal(store.update("a", "read").entries.length, 3, "client snapshot does not mutate registry");
});

test("selection observer cannot change the real winner and higher-priority wins stop evaluation", async () => {
  const { selectHookRule, hookRuleSchema } = await import("../shared/hook-actions");
  const mk = (id: string, workspaceIds?: string[]) => hookRuleSchema.parse({
    id, enabled: true, event: "completed", providers: ["codex"], workspaceIds, actions: [{ type: "note", text: "hello" }],
  });
  const before = mk("before", ["elsewhere"]), winner = mk("winner"), after = mk("after");
  const obs = new RuleObservation();
  obs.update("a", "start");
  const ticket = obs.begin("a", "completed");
  const notify = obs.evaluation(ticket);
  const selection = selectHookRule([before, winner, after], "completed", "codex", "here", {}, [], undefined, undefined, (rule, result) => {
    notify?.(rule, result);
    throw new Error("test observing failure");
  });
  assert.equal(selection.status, "matched");
  if (selection.status !== "matched") return;
  assert.equal(selection.rule.id, "winner");
  obs.lowerPriority(ticket, [before, winner, after], selection.rule);
  assert.deepEqual(obs.update("a", "read").entries.map(row => [row.ruleId, row.decision]), [
    [undefined, "received"], ["before", "rule-skipped"], ["after", "lower-priority"],
  ]);
});

test("asynchronous decisions never cross observation generations", () => {
  const now = () => 1;
  const obs = new RuleObservation(now);
  const event = failed("session_turn_limit_exceeded");
  obs.turn(event);
  obs.update("a", "start");
  obs.recordFor(obs.ticket(event), "selected");
  assert.deepEqual(obs.update("a", "read").entries, []);
  const seen = failed("session_turn_limit_exceeded");
  obs.turn(seen); obs.turn(seen);
  const old = obs.ticket(seen);
  obs.recordFor(old, "selected");
  const rows = obs.update("a", "read").entries;
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.correlation, rows[1]?.correlation);
  obs.update("a", "stop");
  obs.update("a", "start");
  obs.recordFor(old, "started");
  obs.recordFor(old, "terminal");
  assert.deepEqual(obs.update("a", "read").entries, []);
  const next = obs.begin("a", "started");
  obs.recordFor(next, "selected");
  assert.notEqual(next?.correlation, old?.correlation);
});

test("event groups cannot exhaust the independent sample budget or revive evicted rows", () => {
  const obs = new RuleObservation(() => 1, 100, 8, 8, 2);
  obs.update("a", "start");
  const first = failed("never-stored");
  obs.turn(first);
  for (let i = 0; i < 60; i++) {
    const ticket = obs.begin("a", "permission");
    for (let j = 0; j < 20; j++) obs.recordFor(ticket, "rule-skipped", { ruleId: "same-rule" });
  }
  const old = obs.ticket(first);
  assert.ok(old);
  const retained = obs.update("a", "read");
  assert.equal(retained.entries.some(row => row.correlation === old.correlation), false);
  assert.equal(retained.samples?.length, 1);
  assert.ok(retained.entries.length <= 8);
  obs.recordFor(old, "terminal", { result: "settled" });
  assert.equal(obs.update("a", "read").entries.find(row => row.decision === "terminal")?.correlation, undefined);
  for (let i = 0; i < 2; i++) obs.turn(failed("another-redacted-code"));
  obs.backfillLimitCode(old, [{ message: "session_turn_limit_exceeded" }], "codex");
  const after = obs.update("a", "read");
  assert.equal(after.samples?.length, 2);
  assert.equal(after.samples?.some(row => row.correlation === old.correlation), false);
  assert.equal(after.samples?.some(row => row.sample?.limitCodeEvidence?.status === "matched"), false);
});

test("window identifiers distinguish same-millisecond reopen and a daemon instance", () => {
  const a = new RuleObservation(() => 1), b = new RuleObservation(() => 1);
  const old = a.update("a", "start").windowId;
  const ticket = a.begin("a", "completed");
  assert.equal(a.update("a", "start").windowId, old);
  a.update("a", "stop");
  assert.notEqual(a.update("a", "start").windowId, old);
  assert.notEqual(b.update("a", "start").windowId, old);
  a.recordFor(ticket, "terminal");
  b.recordFor(ticket, "terminal");
  assert.deepEqual(a.update("a", "read").entries, []);
  assert.deepEqual(b.update("a", "read").entries, []);
  a.clear(); b.clear();
});

test("controller uses existing correlated failure evidence without reading another snapshot or dispatching actions", async () => {
  const { Controller } = await import("../server/controller");
  const { settingsSchema } = await import("../shared/contracts");
  const cases = [
    { body: "test: session_turn_limit_exceeded.", snapshot: null, expected: "unverified" },
    { body: "test: session_turn_limit_exceeded.", snapshot: "test: session_turn_limit_exceeded.", expected: "matched" },
    { body: "test: session_turn_limit_exceeded.", snapshot: "test: session_turn_limit_exceeded." + "a".repeat(65_537), expected: "unverified" },
    { body: "provider denied request", snapshot: "provider denied request: session_turn_limit_exceeded", expected: "matched" },
    { body: "provider denied request", snapshot: "other failure: session_turn_limit_exceeded", expected: "unverified" },
    { body: "provider denied request", snapshot: "provider denied request: network retry", expected: "not-matched" },
    { body: "provider denied request", snapshot: "provider denied request: " + "a".repeat(65_537), expected: "unverified" },
    { body: "session_turn_limit_exceeded", snapshot: "Error: session_turn_limit_exceeded", enabled: false, expected: "unverified" },
  ];
  for (const example of cases) {
    const config = settingsSchema.parse({ enabled: example.enabled, rules: [] });
    const { Store } = await import("../server/store");
    const store = new Store("/UNTOUCHED-OBSERVATION-TEST");
    store.acquire = async () => async () => {};
    let snapshots = 0;
    const controller = new Controller(store, async () => config);
    controller.observation.update("a", "start");
    const baseline = failed("");
    const event = {
      ...baseline,
      outcome: { kind: "failed", error: { message: example.body } },
    } as TurnEvent;
    const session = {
      id: "a", snapshot: async () => {
        snapshots++;
        return { id: "a", provider: "codex", workspaceId: "ws-a", status: "error", lastError: example.snapshot, pendingPermissions: [] };
      }, page: async () => { throw new Error("must not access page"); },
      send: async () => { throw new Error("must not send"); },
    } as unknown as import("../server/types").Session;
    controller.observation.turn(event);
    controller.turn(event, session);
    await controller.waitIdle();
    const result = controller.observation.update("a", "read");
    assert.equal(result.samples?.[0]?.sample?.errorCode, undefined);
    assert.equal(result.samples?.[0]?.sample?.limitCodeEvidence?.status, example.expected, example.body);
    assert.equal(snapshots, 1);
    assert.doesNotMatch(JSON.stringify(result), /provider denied request|network retry/);
    await controller.dispose();
  }
});

test("permission observation rejects unprojectable requests without accessing getters or invoking replies", async () => {
  const { Controller } = await import("../server/controller");
  const { EventRuntime } = await import("../server/event-runtime");
  const { settingsSchema } = await import("../shared/contracts");
  const { Store } = await import("../server/store");
  const read = async () => settingsSchema.parse({ enabled: false });
  const controller = new Controller(new Store("/UNTOUCHED-OBSERVATION-TEST"), read);
  const runtime = new EventRuntime("/UNTOUCHED-OBSERVATION-TEST/events", controller.hooks, controller, read);
  controller.observation.update("a", "start");
  let getterCalls = 0, trapCalls = 0;
  type PermissionEvent = Parameters<typeof runtime.permission>[0];
  const event = { agent: { id: "a" }, get request() { getterCalls++; throw new Error("must not read"); } };
  const proxy = new Proxy(event, { getOwnPropertyDescriptor() { trapCalls++; throw new Error("must not reflect"); } });
  await runtime.permission(event as unknown as PermissionEvent);
  await runtime.permission(proxy as unknown as PermissionEvent);
  await runtime.permission({ agent: { id: "a" }, request: {} } as unknown as PermissionEvent);
  const rows = controller.observation.update("a", "read").entries;
  assert.deepEqual(rows.map(row => row.reasonCode).filter(Boolean), ["permission-projection-invalid", "permission-request-invalid"]);
  assert.equal(getterCalls, 0);
  assert.equal(trapCalls, 0);
  await runtime.stop();
  await controller.dispose();
});

test("complete associated evidence is monotonic across delayed repeated backfill", () => {
  const obs = new RuleObservation();
  obs.update("a", "start");
  const event = failed("session_turn_limit_exceeded");
  obs.turn(event);
  const ticket = obs.ticket(event);
  obs.backfillLimitCode(ticket, [{ message: "session_turn_limit_exceeded" }], "codex");
  assert.equal(obs.update("a", "read").samples?.[0]?.sample?.errorCode, "session_turn_limit_exceeded");
  assert.equal(obs.update("a", "read").samples?.[0]?.sample?.limitCodeEvidence?.status, "unverified");
  obs.backfillLimitCode(ticket, [{ message: "session_turn_limit_exceeded" }, { message: "Error: session_turn_limit_exceeded" }], "codex");
  obs.backfillLimitCode(ticket, [{ message: "x" }], "codex");
  obs.backfillLimitCode(ticket, [{ message: "x" }, { message: "Error: x" }], "codex");
  assert.equal(obs.update("a", "read").samples?.[0]?.sample?.limitCodeEvidence?.status, "matched");
  obs.clear();
});
